"""Tests sin red del módulo pipeline.descargar_municipales.

El GTFS de prueba está en tests/datos/gtfs_minimo. Su calendar_dates.txt empieza
con BOM a propósito, para comprobar que se lee bien.
"""

from __future__ import annotations

import threading
import zipfile
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import requests

from apoyo_http import sesion_falsa
from pipeline import descargar_municipales as dm
from pipeline.operadores import todos

GTFS_MINIMO = Path(__file__).parent / "datos" / "gtfs_minimo"
MB = 1024 * 1024


def crear_zip(ruta: Path, extra: dict[str, bytes] | None = None, fecha=(2026, 9, 14, 10, 47, 0)) -> Path:
    """Crea un ZIP con el GTFS mínimo más entradas extra (p. ej. basura de macOS).

    Parámetros:
        ruta: dónde escribir el ZIP.
        extra: {nombre_en_zip: contenido} añadido además del GTFS mínimo.
        fecha: fecha (tupla ZIP) asignada a los ficheros GTFS.
    """
    with zipfile.ZipFile(ruta, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(GTFS_MINIMO.glob("*.txt")):
            zf.writestr(zipfile.ZipInfo(f.name, date_time=fecha), f.read_bytes())
        for nombre, contenido in (extra or {}).items():
            zf.writestr(zipfile.ZipInfo(nombre, date_time=(2030, 1, 1, 0, 0, 0)), contenido)
    return ruta


# ---------------------------------------------------------------- extracción


def test_extraer_ignora_macosx_y_ocultos(tmp_path):
    """__MACOSX, ficheros ._* y extensiones ajenas no se extraen."""
    z = crear_zip(tmp_path / "g.zip", {
        "__MACOSX/._stops.txt": b"basura",
        "._agency.txt": b"basura",
        "LEEME.pdf": b"%PDF",
    })
    ficheros = dm.extraer_gtfs(z, tmp_path / "gtfs", 10 * MB)
    assert ficheros == sorted(p.name for p in GTFS_MINIMO.glob("*.txt"))
    assert not (tmp_path / "gtfs" / "__MACOSX").exists()
    assert not (tmp_path / "gtfs" / "LEEME.pdf").exists()


def test_extraer_aplana_carpeta_interna(tmp_path):
    """Un GTFS dentro de una subcarpeta del ZIP se extrae a la raíz del destino."""
    z = tmp_path / "g.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("google_transit/stops.txt", "stop_id\n1\n")
    assert dm.extraer_gtfs(z, tmp_path / "gtfs", MB) == ["stops.txt"]


def test_extraer_bloquea_zip_slip(tmp_path):
    """Una entrada con ../ se guarda solo por su nombre base, dentro del destino."""
    z = tmp_path / "g.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("../../malo.txt", "x")
    destino = tmp_path / "sub" / "gtfs"
    assert dm.extraer_gtfs(z, destino, MB) == ["malo.txt"]
    assert (destino / "malo.txt").exists()
    assert not (tmp_path / "malo.txt").exists()


def test_extraer_reemplaza_contenido_anterior(tmp_path):
    """Los ficheros de una extracción anterior que ya no vienen en el ZIP desaparecen."""
    destino = tmp_path / "gtfs"
    destino.mkdir()
    (destino / "viejo.txt").write_text("obsoleto")
    dm.extraer_gtfs(crear_zip(tmp_path / "g.zip"), destino, 10 * MB)
    assert not (destino / "viejo.txt").exists()
    assert (destino / "stops.txt").exists()


def test_extraer_respeta_limite_de_tamano(tmp_path):
    """Un contenido descomprimido mayor que el límite aborta y no deja nada a medias."""
    z = crear_zip(tmp_path / "g.zip", {"grande.txt": b"0" * 5000})
    with pytest.raises(dm.ErrorZip):
        dm.extraer_gtfs(z, tmp_path / "gtfs", 1000)
    assert not (tmp_path / "gtfs").exists()
    assert not (tmp_path / "gtfs.tmp").exists()


def test_extraer_zip_invalido(tmp_path):
    """Un fichero que no es ZIP (p. ej. una página de error HTML) da ErrorZip."""
    falso = tmp_path / "g.zip"
    falso.write_bytes(b"<html>Error 500</html>")
    with pytest.raises(dm.ErrorZip):
        dm.extraer_gtfs(falso, tmp_path / "gtfs", MB)


def test_extraer_rechaza_nombres_repetidos(tmp_path):
    """Dos stops.txt en carpetas distintas se pisarían al aplanar: se rechaza."""
    z = tmp_path / "g.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr("a/stops.txt", "x")
        zf.writestr("b/stops.txt", "y")
    with pytest.raises(dm.ErrorZip):
        dm.extraer_gtfs(z, tmp_path / "gtfs", MB)


# ---------------------------------------------------------------- hash y nombres


def test_sha256_vector_conocido(tmp_path):
    """SHA-256 de "abc" (vector de prueba estándar de FIPS 180-2), en memoria y en fichero."""
    esperado = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    assert dm.calcular_sha256(b"abc") == esperado
    f = tmp_path / "abc.bin"
    f.write_bytes(b"abc")
    assert dm.sha256_fichero(f) == esperado


def test_ultimo_zip_ordena_por_fecha_y_numero(tmp_path):
    """_10 es posterior a _2 y una fecha posterior gana a cualquier número."""
    for nombre in [
        "2026-11-24_google_transit.zip",
        "2026-11-25_google_transit.zip",
        "2026-11-25_google_transit_2.zip",
        "2026-11-25_google_transit_10.zip",
        "otro_fichero.zip",
    ]:
        (tmp_path / nombre).write_bytes(b"")
    assert dm.ultimo_zip(tmp_path).name == "2026-11-25_google_transit_10.zip"
    (tmp_path / "2026-12-01_google_transit.zip").write_bytes(b"")
    assert dm.ultimo_zip(tmp_path).name == "2026-12-01_google_transit.zip"


def test_ultimo_zip_carpeta_vacia(tmp_path):
    """Sin descargas previas devuelve None."""
    assert dm.ultimo_zip(tmp_path) is None


def test_ruta_zip_nueva_no_pisa(tmp_path):
    """Una segunda descarga distinta el mismo día recibe el sufijo _2."""
    dia = date(2026, 11, 25)
    primera = dm.ruta_zip_nueva(tmp_path, dia)
    assert primera.name == "2026-11-25_google_transit.zip"
    primera.write_bytes(b"x")
    assert dm.ruta_zip_nueva(tmp_path, dia).name == "2026-11-25_google_transit_2.zip"


# ---------------------------------------------------------------- fechas y festivos


def test_leer_fechas_calendar_dates_con_bom():
    """Lee las 4 filas del fixture aunque el fichero empiece con BOM."""
    fechas = dm.leer_fechas_calendar_dates(GTFS_MINIMO)
    assert fechas == [date(2026, 12, 8), date(2026, 12, 8), date(2026, 12, 25), date(2026, 12, 25)]


def test_leer_fechas_sin_calendar_dates(tmp_path):
    """Si no existe calendar_dates.txt, no hay fechas (y no falla)."""
    assert dm.leer_fechas_calendar_dates(tmp_path) == []


def test_detecta_festivos_que_faltan():
    """En nov-2026, un GTFS que acaba en dic-2026 no cubre 2027."""
    fechas = dm.leer_fechas_calendar_dates(GTFS_MINIMO)
    r = dm.comprobar_festivos_anio_siguiente(fechas, date(2026, 11, 25))
    assert r.anio_siguiente == 2027
    assert not r.hay_fechas_anio_siguiente
    assert r.ultima_fecha == "2026-12-25"


def test_festivos_presentes_y_extra():
    """En 2025 el año siguiente (2026) sí está; las fechas extra se cuentan aparte."""
    fechas = dm.leer_fechas_calendar_dates(GTFS_MINIMO)
    extra = [date(2026, 1, 1), date(2027, 1, 1)]
    r = dm.comprobar_festivos_anio_siguiente(fechas, date(2025, 6, 1), extra)
    assert r.hay_fechas_anio_siguiente
    assert r.n_fechas_anio_siguiente == 4
    assert r.n_fechas_extra_anio_siguiente == 1


def test_comprobar_festivos_sin_fechas():
    """Sin fechas en el GTFS no falla: avisa y deja primera/última en None."""
    r = dm.comprobar_festivos_anio_siguiente([], date(2026, 1, 1))
    assert not r.hay_fechas_anio_siguiente
    assert r.primera_fecha is None and r.ultima_fecha is None


def test_leer_festivos_extra_ignora_comentarios(tmp_path):
    """Las líneas vacías y las que empiezan por # no son fechas."""
    csv = tmp_path / "festivos_extra.csv"
    csv.write_text(
        "fecha,ambito,descripcion,operador\n"
        "# comentario\n"
        "2027-01-01,nacional,Año Nuevo,ambos\n"
        "\n"
        "2027-05-30,autonomico,Día de Canarias,ambos\n",
        encoding="utf-8",
    )
    assert dm.leer_festivos_extra(csv) == [date(2027, 1, 1), date(2027, 5, 30)]
    assert dm.leer_festivos_extra(tmp_path / "no_existe.csv") == []


def test_festivos_extra_real_es_coherente():
    """El datos/festivos_extra.csv del proyecto se lee entero y sus columnas son válidas.

    Protege contra errores al editarlo a mano (fecha mal escrita, ámbito con erratas,
    fila duplicada o sin fuente).
    """
    import csv as modulo_csv

    ruta = Path(__file__).parent.parent / "datos" / "festivos_extra.csv"
    fechas = dm.leer_festivos_extra(ruta)
    assert len(fechas) == len(set(fechas)), "hay fechas duplicadas"
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        filas = [fila for fila in modulo_csv.DictReader(f) if not fila["fecha"].startswith("#")]
    assert {fila["ambito"] for fila in filas} <= {"nacional", "autonómico", "insular"}
    assert {fila["operador"] for fila in filas} <= {"ambos", *(op.id for op in todos())}
    assert all(fila["fuente"].strip() for fila in filas)
    assert sum(1 for d in fechas if d.year == 2027) == 13


def test_fecha_de_datos_usa_last_modified(tmp_path):
    """Con Last-Modified válido se usa esa fecha, en UTC."""
    z = crear_zip(tmp_path / "g.zip")
    fecha, fuente = dm.fecha_de_datos({"Last-Modified": "Mon, 14 Sep 2026 10:47:00 GMT"}, z)
    assert (fecha, fuente) == ("2026-09-14T10:47:00+00:00", "last-modified")


def test_fecha_de_datos_sin_cabecera_usa_zip(tmp_path):
    """Sin Last-Modified (o ilegible) se usa la fecha más reciente de los ficheros GTFS,
    ignorando la de la basura de __MACOSX (que en el fixture es de 2030)."""
    z = crear_zip(tmp_path / "g.zip", {"__MACOSX/._x.txt": b""}, fecha=(2026, 9, 7, 10, 24, 0))
    assert dm.fecha_de_datos({}, z) == ("2026-09-07T10:24:00", "zip")
    assert dm.fecha_de_datos({"last-modified": "esto no es una fecha"}, z)[1] == "zip"


# ---------------------------------------------------------------- flujo completo (sin red)


class RespuestaFalsa:
    """Imita lo mínimo de requests.Response usado por descargar_url()."""

    def __init__(self, estado: int, contenido: bytes = b"", cabeceras: dict | None = None):
        """Parámetros: estado HTTP, cuerpo y cabeceras de la respuesta simulada."""
        self.status_code, self._contenido, self.headers = estado, contenido, cabeceras or {}

    def iter_content(self, chunk_size: int):
        """Devuelve el cuerpo en trozos de `chunk_size` bytes."""
        for i in range(0, len(self._contenido), chunk_size):
            yield self._contenido[i:i + chunk_size]

    def __enter__(self):
        """Permite usar la respuesta con `with`."""
        return self

    def __exit__(self, *exc):
        """No hay nada que cerrar."""
        return False


class SesionFalsa:
    """Sesión HTTP que devuelve respuestas predefinidas y guarda las cabeceras recibidas."""

    def __init__(self, respuestas: list[RespuestaFalsa]):
        """Parámetros: respuestas a devolver, en orden."""
        self.respuestas, self.cabeceras_recibidas = list(respuestas), []

    def get(self, url, headers=None, timeout=None, stream=False, allow_redirects=True):
        """Registra las cabeceras y devuelve la siguiente respuesta.

        Parámetros: los mismos que requests.Session.get (solo se usan headers).
        """
        self.cabeceras_recibidas.append(headers or {})
        return self.respuestas.pop(0)


def config_prueba(tmp_path: Path) -> dict:
    """Configuración con todas las rutas dentro de tmp_path y sin esperas.

    Parámetros:
        tmp_path: carpeta temporal de pytest.
    """
    return {
        "proyecto": {"user_agent": "test/0"},
        "rutas": {"crudo": str(tmp_path / "crudo"), "gtfs": str(tmp_path / "gtfs")},
        "municipales": {
            "url": "https://example.invalid/gtfs.zip", "timeout_s": 1, "reintentos": 2,
            "espera_reintento_s": 0, "tamano_maximo_mb": 5, "tamano_maximo_extraido_mb": 5,
        },
        "festivos": {"fichero_extra": str(tmp_path / "festivos_extra.csv")},
    }


def test_flujo_no_duplica_si_el_hash_coincide(tmp_path):
    """1ª ejecución guarda el ZIP; la 2ª con el mismo contenido no crea otro y avisa."""
    contenido = crear_zip(tmp_path / "origen.zip").read_bytes()
    cab = {"ETag": '"abc"', "Last-Modified": "Mon, 14 Sep 2026 10:47:00 GMT"}
    config = config_prueba(tmp_path)
    hoy = date(2026, 11, 25)

    r1 = dm.actualizar_municipales(config, hoy, SesionFalsa([RespuestaFalsa(200, contenido, cab)]))
    assert not r1.sin_cambios
    assert r1.fecha_datos == "2026-09-14T10:47:00+00:00"
    assert any("2027" in a for a in r1.avisos)

    sesion = SesionFalsa([RespuestaFalsa(200, contenido, cab)])
    r2 = dm.actualizar_municipales(config, date(2026, 11, 26), sesion)
    assert r2.sin_cambios and "SHA-256" in r2.motivo_sin_cambios
    assert len(list((tmp_path / "crudo" / "municipales").glob("*.zip"))) == 1
    # La 2ª petición debe ser condicional, para no descargar si el servidor sabe que no cambió.
    assert sesion.cabeceras_recibidas[0]["If-None-Match"] == '"abc"'
    assert (tmp_path / "gtfs" / "municipales_metadatos.json").exists()


def test_aviso_festivos_cubiertos_por_fichero_extra(tmp_path):
    """Si festivos_extra.csv tiene fechas del año siguiente, el aviso dice que están cubiertos."""
    contenido = crear_zip(tmp_path / "origen.zip").read_bytes()
    config = config_prueba(tmp_path)
    (tmp_path / "festivos_extra.csv").write_text(
        "fecha,ambito,descripcion,operador,fuente\n2027-01-01,nacional,Año Nuevo,ambos,test\n", encoding="utf-8"
    )
    r = dm.actualizar_municipales(config, date(2026, 11, 25), SesionFalsa([RespuestaFalsa(200, contenido)]))
    aviso = next(a for a in r.avisos if "2027" in a)
    assert "cubiertos por datos/festivos_extra.csv" in aviso
    assert "días normales" not in aviso


def test_flujo_304_reutiliza_ultimo_zip(tmp_path):
    """Si el servidor responde 304, se reutiliza el último ZIP y su Last-Modified."""
    contenido = crear_zip(tmp_path / "origen.zip").read_bytes()
    config = config_prueba(tmp_path)
    cab = {"Last-Modified": "Mon, 14 Sep 2026 10:47:00 GMT"}
    dm.actualizar_municipales(config, date(2026, 11, 25), SesionFalsa([RespuestaFalsa(200, contenido, cab)]))
    r = dm.actualizar_municipales(config, date(2026, 11, 26), SesionFalsa([RespuestaFalsa(304)]))
    assert r.sin_cambios and "304" in r.motivo_sin_cambios
    assert r.fecha_datos == "2026-09-14T10:47:00+00:00"


def test_reintenta_errores_temporales_y_no_los_4xx():
    """Un 503 se reintenta; un 404 se aborta al momento sin gastar más intentos."""
    sesion = SesionFalsa([RespuestaFalsa(503), RespuestaFalsa(200, b"ok")])
    d = dm.descargar_url("u", "ua", 1, 2, 0, MB, sesion=sesion)
    assert d.contenido == b"ok"

    sesion = SesionFalsa([RespuestaFalsa(404), RespuestaFalsa(200, b"ok")])
    with pytest.raises(dm.ErrorDescarga):
        dm.descargar_url("u", "ua", 1, 3, 0, MB, sesion=sesion)
    assert len(sesion.respuestas) == 1


def test_descarga_respeta_limite_de_tamano():
    """Un cuerpo mayor que el límite aborta aunque no haya Content-Length."""
    sesion = SesionFalsa([RespuestaFalsa(200, b"x" * 2000)])
    with pytest.raises(dm.ErrorDescarga):
        dm.descargar_url("u", "ua", 1, 1, 0, 1000, sesion=sesion)


URL = "https://example.invalid/gtfs.zip"


def test_corte_a_media_descarga_se_reintenta():
    """El servidor promete 1000 bytes, envía 3 y corta; a la 2.ª lo manda entero."""
    pedidas = []

    class Corta(BaseHTTPRequestHandler):
        """Corta la 1.ª respuesta a la mitad."""

        def do_GET(self):
            """Contesta 1000 bytes, o solo 3 la primera vez."""
            pedidas.append(self.path)
            self.send_response(200)
            self.send_header("Content-Length", "1000")
            self.end_headers()
            self.wfile.write(b"x" * (3 if len(pedidas) == 1 else 1000))

        def log_message(self, *_):
            """Sin registro en la consola."""

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Corta)
    threading.Thread(target=srv.serve_forever, args=(0.02,), daemon=True).start()
    sesion = requests.Session()
    sesion.trust_env = False
    try:
        d = dm.descargar_url(f"http://127.0.0.1:{srv.server_address[1]}/", "ua", 5, 3, 0, MB, sesion=sesion)
    finally:
        srv.shutdown()
        srv.server_close()
    assert d.contenido == b"x" * 1000 and len(pedidas) == 2


def test_redireccion_https_se_sigue():
    """Un salto a otra dirección con HTTPS se sigue y se descarga."""
    otra = "https://example.invalid/2026/gtfs.zip"
    sesion, red = sesion_falsa({URL: (302, {"Location": otra}, b""), otra: (200, {}, b"zip")})
    assert dm.descargar_url(URL, "ua", 1, 1, 0, MB, sesion=sesion).contenido == b"zip"
    assert red.pedidas == [URL, otra]


def test_corte_repetido_es_un_error_de_descarga():
    """Si se corta siempre, tras los intentos es ErrorDescarga (fase0 lo cuenta), no la traza de requests."""

    class Cortada(RespuestaFalsa):
        """Respuesta que falla al leer el cuerpo."""

        def iter_content(self, chunk_size):
            """Falla siempre."""
            raise requests.exceptions.ContentDecodingError("gzip roto")

    sesion = SesionFalsa([Cortada(200), Cortada(200), RespuestaFalsa(200, b"ok")])
    with pytest.raises(dm.ErrorDescarga, match="2 intentos"):
        dm.descargar_url("u", "ua", 1, 2, 0, MB, sesion=sesion)
    assert len(sesion.respuestas) == 1


def test_redireccion_a_otro_sitio_y_relativa():
    """Se sigue a otro sitio con HTTPS (el .jar del validador está en otro dominio) y con Location relativa."""
    otro = "https://objetos.example.invalid/v.jar"
    sesion, red = sesion_falsa({URL: (302, {"Location": "/b"}, b""), "https://example.invalid/b": (307, {"Location": otro}, b""),
                                otro: (200, {}, b"jar")})
    assert dm.descargar_url(URL, "ua", 1, 1, 0, MB, sesion=sesion).contenido == b"jar"
    assert red.pedidas == [URL, "https://example.invalid/b", otro]


def test_redireccion_en_bucle_se_corta():
    """Una URL que redirige a sí misma acaba en ErrorDescarga tras 6 peticiones, sin reintentos."""
    sesion, red = sesion_falsa({URL: (302, {"Location": URL}, b"")})
    with pytest.raises(dm.ErrorDescarga, match="redirecciones"):
        dm.descargar_url(URL, "ua", 1, 3, 0, MB, sesion=sesion)
    assert len(red.pedidas) == 6


def test_redireccion_a_http_se_rechaza_sin_pedirla():
    """Un salto a http:// es un error, y la petición sin cifrar no llega a salir."""
    clara = "http://example.invalid/gtfs.zip"
    sesion, red = sesion_falsa({URL: (302, {"Location": clara}, b""), clara: (200, {}, b"zip")})
    with pytest.raises(dm.ErrorDescarga):
        dm.descargar_url(URL, "ua", 1, 1, 0, MB, sesion=sesion)
    assert red.pedidas == [URL]
