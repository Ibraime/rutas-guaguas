"""Descarga el extracto de OpenStreetMap de Canarias (Geofabrik) para la fase 3.

- Comprueba antes el .md5 publicado: si coincide con el de la última descarga, no baja nada.
- Descarga en streaming a un fichero .part, con límite de tamaño, y verifica el MD5.
- Solo acepta respuestas (también tras redirecciones) de `host_permitido`, siempre por HTTPS:
  Geofabrik redirige "latest" al fichero con fecha con una URL http://; si es su mismo host,
  se pide por https:// (nunca se descarga nada en claro), y a otro host es un error.
- Guarda el fichero tal cual en datos/crudo/osm/AAAA-MM-DD_<nombre>.osm.pbf (no se edita),
  con su MD5 al lado.

Los datos de OSM son ODbL (© colaboradores de OpenStreetMap): la atribución se muestra en el
mapa y en la pantalla de fuentes de la app.

Uso: python -m pipeline.descargar_osm
"""

from __future__ import annotations

import hashlib
import re
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import requests

from pipeline.config import cargar_config, ruta_proyecto

BLOQUE = 1 << 20
MAX_REDIRECCIONES = 5
REDIRECCIONES = {301, 302, 303, 307, 308}


class ErrorOsm(Exception):
    """Fallo al descargar o verificar el extracto."""


@dataclass
class ResultadoOsm:
    """Resultado de actualizar_osm(): fichero vigente y si se ha descargado ahora."""

    ruta: Path
    md5: str
    descargado: bool


def _comprobar_host(url: str, permitido: str) -> None:
    """Lanza ErrorOsm si la URL no es HTTPS hacia el host permitido.

    Parámetros:
        url: URL final (tras redirecciones).
        permitido: host esperado.
    """
    u = urlparse(url)
    if u.scheme != "https" or u.hostname != permitido:
        raise ErrorOsm(f"Redirección inesperada a {url}")


def pedir(s: requests.Session, url: str, permitido: str, timeout: float, stream: bool = False) -> requests.Response:
    """GET siguiendo a mano las redirecciones, solo hacia `permitido` y siempre por HTTPS.

    Una redirección a http:// del mismo host se pide por https:// (Geofabrik manda las suyas
    así aunque sirve lo mismo por HTTPS); a otro host, o más de MAX_REDIRECCIONES, es ErrorOsm.

    Parámetros:
        s: sesión HTTP.
        url: URL inicial (HTTPS).
        permitido: único host aceptado.
        timeout: segundos de espera por petición.
        stream: descargar el cuerpo en streaming (para el .pbf).
    """
    for _ in range(MAX_REDIRECCIONES + 1):
        _comprobar_host(url, permitido)
        r = s.get(url, stream=stream, timeout=timeout, allow_redirects=False)
        if getattr(r, "status_code", 200) not in REDIRECCIONES:
            _comprobar_host(r.url, permitido)
            return r
        destino = urljoin(url, r.headers.get("Location", ""))
        r.close()
        u = urlparse(destino)
        if u.scheme == "http" and u.hostname == permitido:
            u = u._replace(scheme="https")
        url = u.geturl()
    raise ErrorOsm(f"Demasiadas redirecciones (más de {MAX_REDIRECCIONES})")


def leer_md5_publicado(texto: str) -> str:
    """Extrae el hash de un fichero .md5 ("<hash>  <nombre>").

    Parámetros:
        texto: contenido del .md5.
    """
    m = re.match(r"\s*([0-9a-fA-F]{32})\b", texto)
    if not m:
        raise ErrorOsm("El fichero .md5 no tiene el formato esperado")
    return m.group(1).lower()


def ultimo_extracto(carpeta: Path) -> tuple[Path, str] | None:
    """Extracto más reciente de la carpeta y su MD5 (del fichero .md5 de al lado).

    Parámetros:
        carpeta: datos/crudo/osm.
    """
    candidatos = sorted(carpeta.glob("*.osm.pbf"))
    for pbf in reversed(candidatos):
        lado = pbf.with_name(pbf.name + ".md5")
        if lado.exists():
            return pbf, lado.read_text(encoding="utf-8").strip()
    return None


def actualizar_osm(config: dict[str, Any], sesion: requests.Session | None = None) -> ResultadoOsm:
    """Descarga el extracto si ha cambiado y devuelve el vigente.

    Parámetros:
        config: configuración cargada.
        sesion: sesión HTTP (para tests); por defecto, una nueva.
    """
    co = config["osm"]
    carpeta = ruta_proyecto(config["rutas"]["crudo"]) / "osm"
    carpeta.mkdir(parents=True, exist_ok=True)
    s = sesion or requests.Session()
    s.headers["User-Agent"] = config["proyecto"]["user_agent"]

    r = pedir(s, co["url_md5"], co["host_permitido"], co["timeout_s"])
    r.raise_for_status()
    md5_publicado = leer_md5_publicado(r.text)
    previo = ultimo_extracto(carpeta)
    if previo and previo[1] == md5_publicado:
        return ResultadoOsm(previo[0], md5_publicado, False)

    nombre = Path(urlparse(co["url"]).path).name.replace("-latest", "")
    destino = carpeta / f"{date.today().isoformat()}_{nombre}"
    parcial = destino.with_name(destino.name + ".part")
    limite = co["tamano_maximo_mb"] * BLOQUE
    h, total = hashlib.md5(), 0  # MD5 solo para comparar con el publicado, no por seguridad
    with pedir(s, co["url"], co["host_permitido"], co["timeout_s"], stream=True) as r:
        r.raise_for_status()
        with open(parcial, "wb") as f:
            for trozo in r.iter_content(BLOQUE):
                total += len(trozo)
                if total > limite:
                    f.close()
                    parcial.unlink(missing_ok=True)
                    raise ErrorOsm(f"El extracto supera {co['tamano_maximo_mb']} MB")
                h.update(trozo)
                f.write(trozo)
    if h.hexdigest() != md5_publicado:
        parcial.unlink(missing_ok=True)
        raise ErrorOsm("El MD5 no coincide con el publicado (¿se publicó uno nuevo durante la descarga?). "
                       "Vuelve a intentarlo más tarde.")
    parcial.replace(destino)
    destino.with_name(destino.name + ".md5").write_text(md5_publicado, encoding="utf-8")
    return ResultadoOsm(destino, md5_publicado, True)


def main() -> int:
    """Descarga el extracto (si hace falta) e informa."""
    try:
        res = actualizar_osm(cargar_config())
    except (ErrorOsm, requests.RequestException) as e:
        print(f"ERROR: {e}")
        return 1
    estado = "descargado" if res.descargado else "sin cambios (mismo MD5)"
    print(f"Extracto OSM {estado}: {res.ruta} ({res.ruta.stat().st_size / BLOQUE:.1f} MB, md5 {res.md5})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
