"""Descarga, almacena y extrae el GTFS de Guaguas Municipales.

Flujo: descarga (con GET condicional y reintentos limitados) -> comparación SHA-256
con la última descarga -> guardado en datos/crudo/municipales -> extracción segura
a datos/gtfs/municipales -> fecha de los datos -> comprobación de festivos -> metadatos.

Uso directo: python -m pipeline.descargar_municipales
"""

from __future__ import annotations

import csv
import hashlib
import json
import re
import shutil
import time
import zipfile
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import urljoin, urlsplit

import requests

from pipeline.config import cargar_config, ruta_proyecto

NOMBRE_BASE_ZIP = "google_transit"
NOMBRE_METADATOS = "metadatos.json"
EXTENSIONES_GTFS = {".txt", ".geojson"}
# Estados HTTP que merece la pena reintentar (saturación o fallo temporal del servidor).
ESTADOS_REINTENTABLES = {429, 500, 502, 503, 504}
ESPERA_MAXIMA_S = 60
REDIRECCIONES = {301, 302, 303, 307, 308}
MAX_REDIRECCIONES = 5
# Fallos de red que se reintentan. Los 2 últimos (corte con la respuesta empezada) no son ConnectionError.
CORTES = (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError,
          requests.exceptions.ContentDecodingError)


class ErrorDescarga(Exception):
    """Error al descargar el GTFS tras agotar los reintentos."""


class ErrorZip(Exception):
    """ZIP inválido, sospechoso o demasiado grande."""


@dataclass
class Descarga:
    """Respuesta HTTP relevante: estado, cabeceras y cuerpo (None si es 304)."""

    estado: int
    cabeceras: dict[str, str]
    contenido: bytes | None


@dataclass
class ComprobacionFestivos:
    """Resultado de buscar en calendar_dates.txt fechas del año siguiente."""

    anio_siguiente: int
    hay_fechas_anio_siguiente: bool
    n_fechas_anio_siguiente: int
    primera_fecha: str | None
    ultima_fecha: str | None
    n_fechas_extra_anio_siguiente: int = 0


@dataclass
class ResultadoMunicipales:
    """Resumen de una ejecución de actualizar_municipales()."""

    sin_cambios: bool
    motivo_sin_cambios: str | None
    ruta_zip: str
    sha256: str
    fecha_datos: str | None
    fuente_fecha_datos: str
    ficheros_extraidos: list[str]
    festivos: ComprobacionFestivos
    avisos: list[str] = field(default_factory=list)


# ---------------------------------------------------------------- descarga


def _pedir(sesion: requests.Session, url: str, cabeceras: dict[str, str], timeout_s: float) -> requests.Response:
    """GET en streaming que sigue las redirecciones a mano, solo hacia HTTPS.

    Parámetros:
        sesion: sesión de requests.
        url: dirección inicial (la de config.toml: no se comprueba).
        cabeceras: las de la petición.
        timeout_s: timeout de conexión y lectura.

    Un salto a http:// es ErrorDescarga sin llegar a pedirlo: en claro, alguien en la misma red
    podría cambiar los horarios.
    """
    for _ in range(MAX_REDIRECCIONES + 1):
        r = sesion.get(url, headers=cabeceras, timeout=timeout_s, stream=True, allow_redirects=False)
        if r.status_code not in REDIRECCIONES:
            return r
        destino = urljoin(url, r.headers.get("Location", ""))
        r.close()
        if urlsplit(destino).scheme != "https":
            raise ErrorDescarga(f"Redirección sin cifrar, no se sigue: {url} -> {destino}")
        url = destino
    raise ErrorDescarga(f"Demasiadas redirecciones (más de {MAX_REDIRECCIONES}): {url}")


def descargar_url(
    url: str,
    user_agent: str,
    timeout_s: float,
    reintentos: int,
    espera_s: float,
    tamano_maximo_bytes: int,
    cabeceras_extra: dict[str, str] | None = None,
    sesion: requests.Session | None = None,
) -> Descarga:
    """Descarga una URL con reintentos limitados y espera exponencial.

    Solo reintenta errores de red (también un corte a media descarga) y estados temporales (429,
    5xx); un 4xx o una redirección a HTTP sin cifrar es definitivo.

    Parámetros:
        url: dirección a descargar.
        user_agent: cabecera User-Agent que identifica el proyecto.
        timeout_s: timeout de conexión y lectura, en segundos.
        reintentos: número total de intentos (mínimo 1).
        espera_s: espera antes del 2º intento; se duplica en cada reintento.
        tamano_maximo_bytes: aborta si el cuerpo supera este tamaño.
        cabeceras_extra: cabeceras adicionales (p. ej. If-None-Match).
        sesion: sesión de requests a reutilizar (útil en tests).
    """
    sesion = sesion or requests.Session()
    cabeceras = {"User-Agent": user_agent, **(cabeceras_extra or {})}
    ultimo_error = "sin intentos"

    for intento in range(1, max(1, reintentos) + 1):
        try:
            with _pedir(sesion, url, cabeceras, timeout_s) as r:
                if r.status_code == 304:
                    return Descarga(304, dict(r.headers), None)
                if r.status_code in ESTADOS_REINTENTABLES:
                    ultimo_error = f"HTTP {r.status_code}"
                    espera = _espera_retry_after(r.headers.get("Retry-After"), espera_s * 2 ** (intento - 1))
                elif r.status_code != 200:
                    raise ErrorDescarga(f"HTTP {r.status_code} en {url} (no se reintenta)")
                else:
                    return Descarga(200, dict(r.headers), _leer_con_limite(r, tamano_maximo_bytes))
        except CORTES as e:
            ultimo_error = f"{type(e).__name__}: {e}"
            espera = espera_s * 2 ** (intento - 1)

        if intento < reintentos:
            time.sleep(min(espera, ESPERA_MAXIMA_S))

    raise ErrorDescarga(f"Fallo tras {reintentos} intentos ({ultimo_error})")


def _espera_retry_after(valor: str | None, por_defecto: float) -> float:
    """Devuelve la espera indicada por Retry-After (en segundos) o el valor por defecto.

    Parámetros:
        valor: contenido de la cabecera Retry-After (solo se admite el formato numérico).
        por_defecto: espera a usar si la cabecera falta o no es numérica.
    """
    if valor and valor.strip().isdigit():
        return max(por_defecto, float(valor))
    return por_defecto


def _leer_con_limite(respuesta: requests.Response, limite: int) -> bytes:
    """Lee el cuerpo en bloques y aborta si supera el límite.

    No basta con Content-Length: puede faltar o mentir, así que se cuenta lo leído.

    Parámetros:
        respuesta: respuesta de requests abierta con stream=True.
        limite: tamaño máximo permitido en bytes.
    """
    trozos, total = [], 0
    for trozo in respuesta.iter_content(chunk_size=64 * 1024):
        total += len(trozo)
        if total > limite:
            raise ErrorDescarga(f"La descarga supera el límite de {limite} bytes")
        trozos.append(trozo)
    return b"".join(trozos)


# ---------------------------------------------------------------- almacenamiento


def calcular_sha256(datos: bytes) -> str:
    """Devuelve el hash SHA-256 en hexadecimal.

    Parámetros:
        datos: contenido a resumir.
    """
    return hashlib.sha256(datos).hexdigest()


def sha256_fichero(ruta: Path) -> str:
    """Calcula el SHA-256 de un fichero leyéndolo por bloques.

    Parámetros:
        ruta: fichero a resumir.
    """
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for bloque in iter(lambda: f.read(1024 * 1024), b""):
            h.update(bloque)
    return h.hexdigest()


_PATRON_ZIP = re.compile(rf"^(\d{{4}}-\d{{2}}-\d{{2}})_{NOMBRE_BASE_ZIP}(?:_(\d+))?\.zip$")


def _clave_orden_zip(ruta: Path) -> tuple[str, int]:
    """Clave para ordenar los ZIP guardados por fecha y número de descarga del día.

    Se ordena por (fecha, n) en vez de por nombre porque "_10" iría antes que "_2".

    Parámetros:
        ruta: fichero con nombre AAAA-MM-DD_google_transit[_N].zip.
    """
    m = _PATRON_ZIP.match(ruta.name)
    if not m:
        return ("", 0)
    return (m.group(1), int(m.group(2) or 1))


def ultimo_zip(dir_crudo: Path) -> Path | None:
    """Devuelve el ZIP guardado más reciente o None si no hay ninguno.

    Parámetros:
        dir_crudo: carpeta datos/crudo/municipales.
    """
    candidatos = [p for p in dir_crudo.glob(f"*_{NOMBRE_BASE_ZIP}*.zip") if _PATRON_ZIP.match(p.name)]
    return max(candidatos, key=_clave_orden_zip) if candidatos else None


def ruta_zip_nueva(dir_crudo: Path, dia: date) -> Path:
    """Devuelve una ruta libre AAAA-MM-DD_google_transit.zip (o _2, _3… si ya existe).

    Parámetros:
        dir_crudo: carpeta donde se guardan los ZIP.
        dia: fecha de la descarga.
    """
    base = dir_crudo / f"{dia.isoformat()}_{NOMBRE_BASE_ZIP}.zip"
    if not base.exists():
        return base
    n = 2
    while (dir_crudo / f"{dia.isoformat()}_{NOMBRE_BASE_ZIP}_{n}.zip").exists():
        n += 1
    return dir_crudo / f"{dia.isoformat()}_{NOMBRE_BASE_ZIP}_{n}.zip"


# ---------------------------------------------------------------- extracción


def _miembros_gtfs(zf: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    """Filtra las entradas del ZIP que son ficheros GTFS válidos.

    Descarta carpetas, __MACOSX, ficheros ocultos de macOS (._*) y extensiones ajenas.

    Parámetros:
        zf: ZIP abierto.
    """
    miembros = []
    for info in zf.infolist():
        if info.is_dir():
            continue
        partes = PurePosixPath(info.filename.replace("\\", "/")).parts
        if not partes or partes[0] == "__MACOSX" or partes[-1].startswith("."):
            continue
        if PurePosixPath(partes[-1]).suffix.lower() not in EXTENSIONES_GTFS:
            continue
        miembros.append(info)
    return miembros


def extraer_gtfs(ruta_zip: Path, destino: Path, tamano_maximo_bytes: int) -> list[str]:
    """Extrae los ficheros GTFS del ZIP a `destino`, sustituyendo su contenido anterior.

    Seguridad: solo se usa el nombre base de cada entrada (evita "zip slip", rutas
    como ../../x), se limita el tamaño descomprimido (evita ZIP bombs) y se extrae
    primero a una carpeta temporal para no dejar un GTFS a medias si algo falla.

    Parámetros:
        ruta_zip: ZIP a extraer.
        destino: carpeta final (p. ej. datos/gtfs/municipales).
        tamano_maximo_bytes: suma máxima permitida de los ficheros descomprimidos.
    """
    try:
        zf = zipfile.ZipFile(ruta_zip)
    except zipfile.BadZipFile as e:
        raise ErrorZip(f"{ruta_zip.name} no es un ZIP válido: {e}") from e

    with zf:
        miembros = _miembros_gtfs(zf)
        if not miembros:
            raise ErrorZip(f"{ruta_zip.name} no contiene ficheros GTFS")
        nombres = [PurePosixPath(m.filename.replace("\\", "/")).name for m in miembros]
        repetidos = {n for n in nombres if nombres.count(n) > 1}
        if repetidos:
            raise ErrorZip(f"Nombres de fichero repetidos en el ZIP: {sorted(repetidos)}")
        if sum(m.file_size for m in miembros) > tamano_maximo_bytes:
            raise ErrorZip("El contenido descomprimido declarado supera el límite")

        temporal = destino.with_name(destino.name + ".tmp")
        if temporal.exists():
            shutil.rmtree(temporal)
        temporal.mkdir(parents=True)
        total = 0
        try:
            for info, nombre in zip(miembros, nombres):
                # file_size viene de la cabecera del ZIP y puede ser falso: se cuenta lo escrito.
                with zf.open(info) as origen, open(temporal / nombre, "wb") as salida:
                    for bloque in iter(lambda: origen.read(1024 * 1024), b""):
                        total += len(bloque)
                        if total > tamano_maximo_bytes:
                            raise ErrorZip("El contenido descomprimido real supera el límite")
                        salida.write(bloque)
        except BaseException:
            shutil.rmtree(temporal, ignore_errors=True)
            raise

    if destino.exists():
        shutil.rmtree(destino)
    temporal.rename(destino)
    return sorted(nombres)


# ---------------------------------------------------------------- fechas


def fecha_de_datos(cabeceras: dict[str, str], ruta_zip: Path) -> tuple[str | None, str]:
    """Determina la "fecha de los datos" del GTFS.

    Prioridad: cabecera Last-Modified (UTC) y, si falta o no se puede leer, la fecha
    más reciente de los ficheros GTFS dentro del ZIP (hora local sin zona, tal cual
    la guarda el formato ZIP).

    Parámetros:
        cabeceras: cabeceras HTTP de la respuesta (insensible a mayúsculas no garantizado).
        ruta_zip: ZIP descargado.
    """
    valor = next((v for k, v in cabeceras.items() if k.lower() == "last-modified"), None)
    if valor:
        try:
            fecha = parsedate_to_datetime(valor).astimezone(timezone.utc)
            return fecha.isoformat(timespec="seconds"), "last-modified"
        except (TypeError, ValueError):
            pass

    with zipfile.ZipFile(ruta_zip) as zf:
        fechas = [datetime(*m.date_time) for m in _miembros_gtfs(zf)]
    if not fechas:
        return None, "desconocida"
    return max(fechas).isoformat(timespec="seconds"), "zip"


def leer_fechas_calendar_dates(dir_gtfs: Path) -> list[date]:
    """Lee todas las fechas de calendar_dates.txt (lista vacía si no existe).

    Parámetros:
        dir_gtfs: carpeta con el GTFS extraído.
    """
    ruta = dir_gtfs / "calendar_dates.txt"
    if not ruta.exists():
        return []
    # utf-8-sig: muchos GTFS empiezan con BOM y rompería el nombre de la primera columna.
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        fechas = []
        for fila in csv.DictReader(f):
            valor = (fila.get("date") or "").strip()
            if valor:
                fechas.append(datetime.strptime(valor, "%Y%m%d").date())
    return fechas


def leer_festivos_extra(ruta_csv: Path) -> list[date]:
    """Lee las fechas del fichero editable de festivos extra (columna `fecha`, AAAA-MM-DD).

    Ignora filas vacías o que empiecen por '#'. Si el fichero no existe, devuelve [].

    Parámetros:
        ruta_csv: ruta a datos/festivos_extra.csv.
    """
    if not ruta_csv.exists():
        return []
    fechas = []
    with open(ruta_csv, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        for fila in csv.DictReader(lineas):
            valor = (fila.get("fecha") or "").strip()
            if valor:
                fechas.append(date.fromisoformat(valor))
    return fechas


def comprobar_festivos_anio_siguiente(
    fechas_gtfs: list[date], hoy: date, fechas_extra: list[date] | None = None
) -> ComprobacionFestivos:
    """Comprueba si calendar_dates.txt cubre el año siguiente al actual.

    Si no hay ninguna fecha de ese año, los festivos de enero (1 y 6) se calcularían
    como laborables. También cuenta las fechas del año siguiente en festivos_extra.csv.

    Parámetros:
        fechas_gtfs: fechas leídas de calendar_dates.txt.
        hoy: fecha de referencia (normalmente date.today()).
        fechas_extra: fechas de festivos_extra.csv.
    """
    siguiente = hoy.year + 1
    del_siguiente = [d for d in fechas_gtfs if d.year == siguiente]
    extra_siguiente = [d for d in (fechas_extra or []) if d.year == siguiente]
    return ComprobacionFestivos(
        anio_siguiente=siguiente,
        hay_fechas_anio_siguiente=bool(del_siguiente),
        n_fechas_anio_siguiente=len(del_siguiente),
        primera_fecha=min(fechas_gtfs).isoformat() if fechas_gtfs else None,
        ultima_fecha=max(fechas_gtfs).isoformat() if fechas_gtfs else None,
        n_fechas_extra_anio_siguiente=len(extra_siguiente),
    )


# ---------------------------------------------------------------- orquestación


def _leer_json(ruta: Path) -> dict[str, Any]:
    """Lee un JSON o devuelve {} si no existe o está corrupto.

    Parámetros:
        ruta: fichero JSON.
    """
    try:
        return json.loads(ruta.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _cabeceras_condicionales(meta: dict[str, Any], zip_previo: Path | None) -> dict[str, str]:
    """Construye If-None-Match / If-Modified-Since si hay una descarga previa íntegra.

    Solo se envían si el ZIP previo existe y su hash coincide con los metadatos;
    si no, un 304 nos dejaría sin datos.

    Parámetros:
        meta: metadatos de la ejecución anterior.
        zip_previo: último ZIP guardado (o None).
    """
    if not zip_previo or meta.get("sha256") != sha256_fichero(zip_previo):
        return {}
    cab = {}
    if meta.get("etag"):
        cab["If-None-Match"] = meta["etag"]
    if meta.get("last_modified"):
        cab["If-Modified-Since"] = meta["last_modified"]
    return cab


def actualizar_municipales(
    config: dict[str, Any], hoy: date | None = None, sesion: requests.Session | None = None
) -> ResultadoMunicipales:
    """Ejecuta el flujo completo de descarga y comprobación del GTFS de Municipales.

    Parámetros:
        config: configuración cargada de config.toml.
        hoy: fecha de referencia (por defecto, hoy); se usa en el nombre del ZIP y en
            la comprobación de festivos.
        sesion: sesión HTTP a reutilizar.
    """
    hoy = hoy or date.today()
    cfg = config["municipales"]
    dir_crudo = ruta_proyecto(config["rutas"]["crudo"]) / "municipales"
    dir_gtfs = ruta_proyecto(config["rutas"]["gtfs"]) / "municipales"
    ruta_meta = ruta_proyecto(config["rutas"]["gtfs"]) / f"municipales_{NOMBRE_METADATOS}"
    dir_crudo.mkdir(parents=True, exist_ok=True)

    meta_previa = _leer_json(ruta_meta)
    zip_previo = ultimo_zip(dir_crudo)
    descarga = descargar_url(
        cfg["url"],
        config["proyecto"]["user_agent"],
        cfg["timeout_s"],
        cfg["reintentos"],
        cfg["espera_reintento_s"],
        int(cfg["tamano_maximo_mb"] * 1024 * 1024),
        cabeceras_extra=_cabeceras_condicionales(meta_previa, zip_previo),
        sesion=sesion,
    )

    motivo = None
    if descarga.estado == 304:
        assert zip_previo is not None  # garantizado por _cabeceras_condicionales
        ruta_zip, sha, motivo = zip_previo, meta_previa["sha256"], "el servidor respondió 304 Not Modified"
    else:
        sha = calcular_sha256(descarga.contenido)
        if zip_previo and sha256_fichero(zip_previo) == sha:
            ruta_zip, motivo = zip_previo, "contenido idéntico (SHA-256) a la última descarga"
        else:
            ruta_zip = ruta_zip_nueva(dir_crudo, hoy)
            ruta_zip.write_bytes(descarga.contenido)

    ficheros = extraer_gtfs(ruta_zip, dir_gtfs, int(cfg["tamano_maximo_extraido_mb"] * 1024 * 1024))

    # En un 304 el servidor puede no repetir Last-Modified: se reutiliza el guardado.
    cabeceras = dict(descarga.cabeceras)
    if descarga.estado == 304 and meta_previa.get("last_modified"):
        cabeceras.setdefault("Last-Modified", meta_previa["last_modified"])
    fecha, fuente = fecha_de_datos(cabeceras, ruta_zip)

    festivos = comprobar_festivos_anio_siguiente(
        leer_fechas_calendar_dates(dir_gtfs),
        hoy,
        leer_festivos_extra(ruta_proyecto(config["festivos"]["fichero_extra"])),
    )

    avisos = []
    if not festivos.hay_fechas_anio_siguiente and festivos.n_fechas_extra_anio_siguiente > 0:
        avisos.append(
            f"calendar_dates.txt no tiene ninguna fecha de {festivos.anio_siguiente} "
            f"(última: {festivos.ultima_fecha}), pero están cubiertos por datos/festivos_extra.csv "
            f"({festivos.n_fechas_extra_anio_siguiente} festivos de ese año)."
        )
    elif not festivos.hay_fechas_anio_siguiente:
        avisos.append(
            f"calendar_dates.txt no tiene ninguna fecha de {festivos.anio_siguiente} "
            f"(última: {festivos.ultima_fecha}). Los festivos de {festivos.anio_siguiente} "
            f"se calcularían como días normales hasta que se actualice el GTFS "
            f"o se añadan a datos/festivos_extra.csv "
            f"(ahora tiene {festivos.n_fechas_extra_anio_siguiente} de ese año)."
        )
    if "feed_info.txt" not in ficheros:
        avisos.append("El GTFS no incluye feed_info.txt (sin versión ni vigencia oficial del feed).")

    ruta_meta.write_text(
        json.dumps(
            {
                "fuente": "Guaguas Municipales",
                "atribucion": "Origen de los datos: Ayuntamiento de Las Palmas de Gran Canaria",
                "url": cfg["url"],
                "comprobado_en": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "zip": ruta_zip.name,
                "sha256": sha,
                "sin_cambios": motivo is not None,
                "fecha_datos": fecha,
                "fuente_fecha_datos": fuente,
                "etag": next((v for k, v in cabeceras.items() if k.lower() == "etag"), None),
                "last_modified": next((v for k, v in cabeceras.items() if k.lower() == "last-modified"), None),
                "ficheros": ficheros,
                "festivos": asdict(festivos),
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    return ResultadoMunicipales(
        sin_cambios=motivo is not None,
        motivo_sin_cambios=motivo,
        ruta_zip=str(ruta_zip),
        sha256=sha,
        fecha_datos=fecha,
        fuente_fecha_datos=fuente,
        ficheros_extraidos=ficheros,
        festivos=festivos,
        avisos=avisos,
    )


if __name__ == "__main__":
    resultado = actualizar_municipales(cargar_config())
    print(json.dumps(asdict(resultado), ensure_ascii=False, indent=2))
