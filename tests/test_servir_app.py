"""Publicación de la app (pipeline/servir_app.py): qué se publica, sw.js generado y servidor.

Usa el paquete sintético de tests/datos/referencia/sintetica (red.json, red.bin y red.bin.gz).
"""

from __future__ import annotations

import json
import re
import shutil
import socket
import sys
import threading
import urllib.error
import urllib.request
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from pipeline.config import RAIZ_PROYECTO
from pipeline.servir_app import CSP, Manejador, ManejadorDesarrollo, preparar

PAQUETE = Path(__file__).parent / "datos" / "referencia" / "sintetica"


def _publicar(tmp_path: Path, paquete: Path = PAQUETE) -> Path:
    """Publica la app con el paquete indicado en tmp_path/publicar.

    Parámetros:
        tmp_path: carpeta temporal.
        paquete: carpeta con red.json y red.bin.gz.
    """
    # El paquete sintético no trae recorridos: se completan con ficheros de relleno
    completo = tmp_path / "paquete"
    shutil.copytree(paquete, completo)
    for f in ("trazos.json", "trazos.bin.gz", "trazos.bin"):
        (completo / f).write_bytes(b"{}")
    return preparar({"rutas": {"app": str(completo)}, "mapa": {"carpeta": str(tmp_path / "mapa")}}, tmp_path / "publicar")


def _sw(carpeta: Path) -> tuple[str, list[str]]:
    """Versión y lista de ficheros del sw.js generado.

    Parámetros:
        carpeta: carpeta publicada.
    """
    texto = (carpeta / "sw.js").read_text(encoding="utf-8")
    version = re.search(r'^const VERSION = "([0-9a-f]{16})";$', texto, re.M).group(1)
    archivos = json.loads(re.search(r"^const ARCHIVOS = (\[.*\]);$", texto, re.M).group(1))
    return version, archivos


def test_publica_solo_lo_necesario_y_sw_con_la_lista_exacta(tmp_path):
    """La lista del Service Worker = todo lo publicado menos sw.js; red.bin.gz sí, red.bin no."""
    carpeta = _publicar(tmp_path)
    version, archivos = _sw(carpeta)
    publicados = sorted(p.relative_to(carpeta).as_posix() for p in carpeta.rglob("*") if p.is_file())
    assert sorted(archivos + ["sw.js"]) == publicados
    assert "datos/red.bin.gz" in archivos and "datos/red.json" in archivos
    for f in ("red.bin", "trazos.bin"):
        assert not (carpeta / "datos" / f).exists() and f"datos/{f}" not in archivos
    assert {"datos/trazos.bin.gz", "lib/LICENCIAS.txt", "lib/maplibre-gl.mjs", "lib/maplibre-gl-worker.mjs", "lib/maplibre-gl.css",
            "lib/pmtiles.js", "lib/basemaps.js", "lib/iconos-mapa/dark@2x.png",
            "lib/fuentes/Noto Sans Regular/0-255.pbf"} <= set(archivos)
    assert not any("leaflet" in a for a in archivos)
    assert not any("referencia" in a or a.endswith("casos.json") for a in publicados)
    assert "__VERSION__" not in (carpeta / "sw.js").read_text(encoding="utf-8")
    assert {"index.html", "manifest.webmanifest", "src/app.js", "src/worker.js", "iconos/icono-512.png"} <= set(archivos)
    # El modo de simulación (solo desarrollo) y los trayectos .gpx nunca se publican
    assert not any(a.startswith("desarrollo/") or a.endswith(".gpx") for a in publicados)


def test_sitios_se_publican_si_existen(tmp_path):
    """sitios.json.gz es opcional: si está en datos/app se publica y va en la lista del Service Worker."""
    assert "datos/sitios.json.gz" not in _sw(_publicar(tmp_path / "sin"))[1]
    con = tmp_path / "paquete_con_sitios"
    shutil.copytree(PAQUETE, con)
    (con / "sitios.json.gz").write_bytes(b"x")
    carpeta = _publicar(tmp_path / "con", con)
    assert (carpeta / "datos" / "sitios.json.gz").read_bytes() == b"x"
    assert "datos/sitios.json.gz" in _sw(carpeta)[1]


def test_el_fondo_del_mapa_se_publica_fuera_de_la_lista_del_service_worker(tmp_path):
    """El .pmtiles se publica con su huella en el nombre, pero no va en la lista (la app lo
    guarda en otra caché); mapa.json sí va, sin más campos que los necesarios."""
    mapa = tmp_path / "mapa"
    mapa.mkdir()
    (mapa / "gran_canaria.pmtiles").write_bytes(b"PMTiles de prueba")
    (mapa / "mapa.json").write_text(json.dumps({"sha256": "ab" * 32, "bytes": 17, "fecha": "2026-12-01", "origen": "x"}), encoding="utf-8")
    carpeta = _publicar(tmp_path)
    _, archivos = _sw(carpeta)
    info = json.loads((carpeta / "datos" / "mapa.json").read_text(encoding="utf-8"))
    assert info == {"sha256": "ab" * 32, "bytes": 17, "fecha": "2026-12-01", "fichero": "datos/mapa-abababababababab.pmtiles"}
    assert (carpeta / info["fichero"]).read_bytes() == b"PMTiles de prueba"
    assert "datos/mapa.json" in archivos and info["fichero"] not in archivos


def test_version_estable_y_cambia_con_los_datos(tmp_path):
    """Misma entrada -> misma versión; otros datos -> otra versión (el móvil se actualiza)."""
    v1 = _sw(_publicar(tmp_path / "a"))[0]
    v2 = _sw(_publicar(tmp_path / "b"))[0]
    assert v1 == v2
    otro = tmp_path / "otro_paquete"
    shutil.copytree(PAQUETE, otro)
    m = json.loads((otro / "red.json").read_text(encoding="utf-8"))
    m["generado"] = "2099-01-01T00:00:00+00:00"
    (otro / "red.json").write_text(json.dumps(m), encoding="utf-8")
    assert _sw(_publicar(tmp_path / "c", otro))[0] != v1


def test_carpeta_de_destino_con_otro_nombre_se_rechaza(tmp_path):
    """Protección contra borrar una carpeta equivocada: se tiene que llamar 'publicar'."""
    with pytest.raises(ValueError, match="publicar"):
        preparar({"rutas": {"app": str(PAQUETE)}}, tmp_path / "otra")


def test_las_pruebas_en_chrome_no_tocan_lo_que_se_sirve_al_movil():
    """Las herramientas solo arrancan servir_app a través de servirPrueba() (con --salida propia)."""
    herramientas = Path(__file__).parents[1] / "app" / "herramientas"
    for f in herramientas.glob("*.mjs"):
        texto = f.read_text(encoding="utf-8")
        if f.name == "cdp.mjs":
            assert texto.count('"pipeline.servir_app"') == 1 and '"--salida", carpeta' in texto
        else:
            assert '"pipeline.servir_app"' not in texto and '"datos/publicar' not in texto, f.name


@pytest.mark.parametrize("salida", ["datos/publicar", "datos/pruebas/../publicar", "datos/otra/publicar"])
def test_salida_de_pruebas_solo_dentro_de_datos_pruebas(salida, monkeypatch):
    """--salida fuera de datos/pruebas se rechaza antes de borrar nada."""
    import pipeline.servir_app as servir_app

    def _no(*_):
        raise AssertionError("no tenía que publicar")
    monkeypatch.setattr(servir_app, "preparar", _no)
    monkeypatch.setattr("sys.argv", ["servir_app", "--solo-preparar", "--salida", salida])
    with pytest.raises(SystemExit):
        servir_app.main()


def test_desarrollo_solo_con_salida_de_pruebas(monkeypatch):
    """--desarrollo sin --salida (es decir, en datos/publicar) se rechaza antes de publicar."""
    import pipeline.servir_app as servir_app

    def _no(*_):
        raise AssertionError("no tenía que publicar")
    monkeypatch.setattr(servir_app, "preparar", _no)
    monkeypatch.setattr("sys.argv", ["servir_app", "--solo-preparar", "--desarrollo"])
    with pytest.raises(SystemExit):
        servir_app.main()


def test_servidor_de_desarrollo_sirve_solo_la_simulacion(tmp_path):
    """Con --desarrollo: /desarrollo/simulacion.js y los .gpx de app/tests/datos; nada más de fuera.
    Sin --desarrollo, 404."""
    carpeta = _publicar(tmp_path)
    servidores = {}
    for nombre, clase in (("dev", ManejadorDesarrollo), ("normal", Manejador)):
        srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(clase, directory=str(carpeta)))
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        servidores[nombre] = srv
    base = {k: f"http://127.0.0.1:{s.server_address[1]}" for k, s in servidores.items()}
    try:
        with urllib.request.urlopen(base["dev"] + "/desarrollo/simulacion.js") as r:
            assert r.headers["Content-Type"].startswith("text/javascript")
            assert r.headers["Content-Security-Policy"] == CSP
        # Los trayectos son datos personales: en la copia pública no hay ninguno
        gpx = [f"/desarrollo/gpx/{f.name}" for f in (RAIZ_PROYECTO / "app" / "tests" / "datos").glob("*.gpx")]
        for ruta in gpx:
            with urllib.request.urlopen(base["dev"] + ruta) as r:
                assert r.status == 200
        malas = [("dev", "/desarrollo/gpx/../../../config.toml"), ("dev", "/desarrollo/gpx/..%2F..%2Fconfig.toml"),
                 ("dev", "/desarrollo/gpx/noexiste.gpx"), ("dev", "/desarrollo/otro.js"),
                 ("normal", "/desarrollo/simulacion.js"), *(("normal", ruta) for ruta in gpx)]
        for k, ruta in malas:
            with pytest.raises(urllib.error.HTTPError) as e:
                urllib.request.urlopen(base[k] + ruta)
            assert e.value.code == 404, (k, ruta)
    finally:
        for s in servidores.values():
            s.shutdown()
            s.server_close()


def test_servidor_cabeceras_y_sin_listados(tmp_path):
    """CSP y demás cabeceras en todas las respuestas; sin listados ni salir de la carpeta."""
    carpeta = _publicar(tmp_path)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Manejador, directory=str(carpeta)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        with urllib.request.urlopen(base + "/") as r:
            assert r.headers["Content-Security-Policy"] == CSP
            assert r.headers["X-Content-Type-Options"] == "nosniff"
            assert r.headers["Referrer-Policy"] == "no-referrer"
        # Con "nosniff", un módulo o un worker con otro tipo no se ejecutaría
        for f in ("/src/app.js", "/lib/maplibre-gl.mjs", "/lib/maplibre-gl-worker.mjs"):
            with urllib.request.urlopen(base + f) as r:
                assert r.headers["Content-Type"].startswith("text/javascript"), f
        with urllib.request.urlopen(base + "/lib/fuentes/Noto%20Sans%20Regular/0-255.pbf") as r:
            assert r.status == 200
        for ruta in ("/datos/", "/src/", "/datos/red.bin", "/../config.toml", "/%2e%2e/config.toml"):
            with pytest.raises(urllib.error.HTTPError) as e:
                urllib.request.urlopen(base + ruta)
            assert e.value.code == 404, ruta
    finally:
        srv.shutdown()
        srv.server_close()


def test_sw_nunca_responde_304(tmp_path):
    """Un sw.js con la misma fecha (al segundo) se sirve entero; el resto sí puede dar 304."""
    carpeta = _publicar(tmp_path)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(Manejador, directory=str(carpeta)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        for ruta, esperado in (("/sw.js", 200), ("/index.html", 304)):
            with urllib.request.urlopen(base + ruta) as r:
                fecha = r.headers["Last-Modified"]
            req = urllib.request.Request(base + ruta, headers={"If-Modified-Since": fecha})
            try:
                with urllib.request.urlopen(req) as r:
                    estado = r.status
            except urllib.error.HTTPError as e:
                estado = e.code
            assert estado == esperado, ruta
    finally:
        srv.shutdown()
        srv.server_close()


def test_servidor_de_medicion_solo_sirve_la_lista_exacta(tmp_path):
    """Ni rutas codificadas ("%2e%2e"), ni listados, ni otros ficheros del proyecto."""
    import importlib.util

    ruta = Path(__file__).parents[1] / "app" / "herramientas" / "servidor_medicion.py"
    spec = importlib.util.spec_from_file_location("servidor_medicion", ruta)
    sm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sm)
    sm.Manejador.salida = tmp_path / "resultado.json"
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(sm.Manejador, directory=str(sm.RAIZ)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        for buena in ("/app/herramientas/medir.html", "/app/src/worker.js"):
            with urllib.request.urlopen(base + buena) as r:
                assert r.status == 200
        for mala in ("/config.toml", "/app/%2e%2e/config.toml", "/app/../config.toml", "/app/", "/app/src/",
                     "/datos/app/referencia/", "/datos/app/red.bin", "/app/src/worker.js/../../../config.toml"):
            with pytest.raises(urllib.error.HTTPError) as e:
                urllib.request.urlopen(base + mala)
            assert e.value.code == 404, mala
    finally:
        srv.shutdown()
        srv.server_close()


def _peticion_cruda(carpeta: Path, datos: bytes) -> tuple[str, list[str]]:
    """Manda unos bytes al servidor, tal cual, y devuelve la 1.ª línea de la respuesta y las
    excepciones que han saltado al atenderlos.

    Parámetros:
        carpeta: carpeta que se sirve.
        datos: petición completa.
    """
    errores: list[str] = []

    class Servidor(ThreadingHTTPServer):
        """Apunta las excepciones en vez de escribirlas en la consola."""

        def handle_error(self, request, client_address):
            """Apunta la excepción en curso.

            Parámetros:
                request, client_address: los de socketserver.
            """
            errores.append(repr(sys.exc_info()[1]))

    srv = Servidor(("127.0.0.1", 0), partial(Manejador, directory=str(carpeta)))
    threading.Thread(target=srv.serve_forever, args=(0.02,), daemon=True).start()
    try:
        with socket.create_connection(srv.server_address, timeout=10) as s:
            s.sendall(datos)
            respuesta = b""
            while trozo := s.recv(65536):
                respuesta += trozo
    finally:
        srv.shutdown()
        srv.server_close()   # espera a los hilos que atienden
    return respuesta.split(b"\r\n")[0].decode("latin-1"), errores


@pytest.fixture
def web(tmp_path) -> Path:
    """Carpeta mínima para servir: solo index.html."""
    (tmp_path / "index.html").write_text("hola", encoding="utf-8")
    return tmp_path


@pytest.mark.parametrize("datos, estado", [
    (b"BASURA\r\n\r\n", "400"),
    (b"GET /" + b"a" * 65532, "414"),   # 65537 bytes sin fin de línea: justo lo que lee el servidor
], ids=["mal formada", "URL demasiado larga"])
def test_peticion_invalida_recibe_su_error(web, datos, estado):
    """Una petición que no se entiende recibe su 400 o 414 y no provoca ninguna excepción."""
    linea, errores = _peticion_cruda(web, datos)
    assert errores == [] and linea.split(" ")[1] == estado


def test_host_propio_se_acepta(web, capfd):
    """127.0.0.1 y localhost, con su puerto: se sirve, y en el registro queda la petición."""
    for host in ("127.0.0.1:8770", "localhost:8770"):
        linea, errores = _peticion_cruda(web, f"GET /index.html?x=1 HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
        assert errores == [] and linea.split(" ")[1] == "200", host
    assert capfd.readouterr().err.splitlines() == ["GET /index.html -> 200"] * 2


@pytest.mark.parametrize("host", ["equipo.cola-gato.ts.net", "equipo.cola-gato.ts.net:8444", "Equipo.Cola-Gato.TS.NET", "LOCALHOST", "127.0.0.1"])
def test_host_de_tailscale_se_acepta(web, capfd, host):
    """`tailscale serve` reenvía el Host con el que se ha pedido: el nombre del equipo en su red, con el puerto si no es el 443."""
    for metodo in ("GET", "HEAD"):
        linea, errores = _peticion_cruda(web, f"{metodo} / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
        assert errores == [] and linea.split(" ")[1] == "200"


@pytest.mark.parametrize("host", ["atacante.example", "ts.net", "ts.net.atacante.example", "equipo.ts.net.atacante.example:8770",
                                  "atacantets.net", "127.0.0.1.atacante.example", "127.0.0.1@atacante.example", "localhost:x", ""])
def test_host_ajeno_se_rechaza(web, capfd, host):
    """Una web de fuera que resuelve su dominio a 127.0.0.1 no puede leer lo que se sirve."""
    linea, errores = _peticion_cruda(web, f"GET /index.html HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n".encode())
    assert errores == [] and linea.split(" ")[1] == "403"


def test_sin_host_se_rechaza(web, capfd):
    """Los navegadores siempre mandan Host: sin él, tampoco se sirve."""
    linea, errores = _peticion_cruda(web, b"GET /index.html HTTP/1.0\r\n\r\n")
    assert errores == [] and linea.split(" ")[1] == "403"


def test_registro_sin_caracteres_de_control(web, capfd):
    """Una secuencia de escape en la URL no llega a la terminal."""
    linea, _ = _peticion_cruda(web, b"GET /\x1b]0;HOLA\x07x HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
    assert linea.split(" ")[1] == "404"
    registro = capfd.readouterr().err
    assert "HOLA" in registro and not any(c in registro for c in "\x1b\x07")
