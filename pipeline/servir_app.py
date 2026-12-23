"""Prepara y sirve la app en local, para publicarla con `tailscale serve` (nunca funnel).

1. preparar(): copia en datos/publicar/ SOLO lo que la app necesita:
       index.html, estilos.css, manifest.webmanifest, iconos/*.png, src/*.js  (de app/)
       lib/**                             (MapLibre GL, pmtiles, estilo, letra e iconos, con licencias)
       datos/red.* y datos/trazos.*       (solo .json y .bin.gz, de datos/app/; nunca los .bin
                                           ni los casos de referencia)
       datos/peatonal.bin.gz              (si existe: grafo peatonal de los puntos libres)
       datos/sitios.json.gz               (si existe: sitios del buscador y del mapa, de OSM)
       datos/mapa.json + el fondo del mapa (si se ha extraído). El .pmtiles NO va en la lista
              del Service Worker: la app lo guarda en una caché aparte (src/fondo.js)
       sw.js  generado desde la plantilla app/sw.js con la lista exacta de esos ficheros y
              una versión = hash de su contenido (si cambia algo, el móvil la actualiza)
2. servir(): servidor estático en 127.0.0.1 (no se expone a la red local; Tailscale hace
   de proxy desde https://<equipo>.<tailnet>.ts.net) con cabeceras de seguridad:
       Content-Security-Policy estricta (igual que la de index.html + frame-ancestors)
       X-Content-Type-Options: nosniff, Referrer-Policy: no-referrer, Permissions-Policy
       Cache-Control: no-cache (fase 4 sin Service Worker: siempre la última versión)
   Sin listados de directorio. Solo contesta si la cabecera Host es la de este equipo (127.0.0.1,
   localhost o su nombre de Tailscale, que `tailscale serve` reenvía tal cual): así una web de fuera
   que resuelva su dominio a 127.0.0.1 (DNS rebinding) no puede leer lo que se sirve.

Uso: python -m pipeline.servir_app [--puerto 8770] [--solo-preparar] [--salida datos/pruebas/X/publicar]
         [--desarrollo]

--desarrollo (solo con --salida, para pruebas en el PC): sirve además /desarrollo/simulacion.js
(de app/desarrollo/) y /desarrollo/gpx/<fichero>.gpx (de app/tests/datos/) sin copiarlos a la
carpeta publicada: el modo de simulación del GPS (?simular=<fichero>.gpx). Nunca en el uso normal.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from pipeline.config import RAIZ_PROYECTO, cargar_config, ruta_proyecto

CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
       "worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; "
       "frame-ancestors 'none'")
# Nombres con los que se llega al servidor, con o sin puerto. Un nombre de ts.net no sirve para DNS
# rebinding: sus direcciones las pone Tailscale, no quien tiene el equipo
HOST_PROPIO = re.compile(r"(127\.0\.0\.1|localhost|([a-z0-9-]+\.)+ts\.net)(:\d{1,5})?", re.IGNORECASE)
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
CABECERAS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    # Solo la geolocalización, y solo para la propia app (posición en el mapa y como origen)
    "Permissions-Policy": "geolocation=(self), camera=(), microphone=(), payment=()",
    "Cache-Control": "no-cache",
}
TIPOS = {".js": "text/javascript", ".mjs": "text/javascript", ".pbf": "application/x-protobuf", ".css": "text/css", ".html": "text/html; charset=utf-8",
         ".json": "application/json", ".gz": "application/octet-stream", ".pmtiles": "application/octet-stream",
         ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json", ".gpx": "application/gpx+xml"}


def version_de(carpeta: Path, archivos: list[str]) -> str:
    """Hash (16 cifras hex) de las rutas y el contenido de los ficheros publicados.

    Parámetros:
        carpeta: datos/publicar.
        archivos: rutas relativas, en orden.
    """
    h = hashlib.sha256()
    for a in archivos:
        h.update(a.encode("utf-8") + b"\0" + (carpeta / a).read_bytes() + b"\0")
    return h.hexdigest()[:16]


def preparar(config: dict, destino: Path | None = None) -> Path:
    """Copia la app y los datos a datos/publicar/ (borrando lo anterior), genera sw.js y
    devuelve la carpeta.

    Parámetros:
        config: configuración cargada.
        destino: carpeta de salida (para pruebas); se tiene que llamar "publicar".
    """
    app = RAIZ_PROYECTO / "app"
    datos_app = ruta_proyecto(config["rutas"]["app"])
    if destino is None:
        destino = ruta_proyecto(config["rutas"].get("publicar", "datos/publicar"))
        # Protección: por defecto solo se borra una carpeta "publicar" dentro del proyecto
        if RAIZ_PROYECTO not in destino.resolve().parents:
            raise ValueError(f"Carpeta de publicación fuera del proyecto: {destino}")
    if destino.name != "publicar":
        raise ValueError(f"La carpeta de publicación se tiene que llamar 'publicar': {destino}")
    if destino.exists():
        shutil.rmtree(destino)
    for sub in ("src", "datos", "iconos", "lib"):
        (destino / sub).mkdir(parents=True)
    archivos = []
    for f in ("index.html", "estilos.css", "manifest.webmanifest"):
        shutil.copy2(app / f, destino / f)
        archivos.append(f)
    for f in sorted((app / "iconos").glob("*.png")):
        shutil.copy2(f, destino / "iconos" / f.name)
        archivos.append(f"iconos/{f.name}")
    for f in sorted((app / "src").glob("*.js")):
        shutil.copy2(f, destino / "src" / f.name)
        archivos.append(f"src/{f.name}")
    for f in sorted(p for p in (app / "lib").rglob("*") if p.is_file()):  # con subcarpetas (letra e iconos)
        rel = f.relative_to(app).as_posix()
        (destino / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, destino / rel)
        archivos.append(rel)
    for f in ("red.json", "red.bin.gz", "trazos.json", "trazos.bin.gz"):  # nunca los .bin sin comprimir
        if not (datos_app / f).exists():
            raise FileNotFoundError(f"Falta {datos_app / f}: ejecuta python -m pipeline.exportar_app")
        shutil.copy2(datos_app / f, destino / "datos" / f)
        archivos.append(f"datos/{f}")
    if (datos_app / "peatonal.bin.gz").exists():  # opcional: sin él, los puntos libres van en línea recta
        shutil.copy2(datos_app / "peatonal.bin.gz", destino / "datos" / "peatonal.bin.gz")
        archivos.append("datos/peatonal.bin.gz")
    if (datos_app / "sitios.json.gz").exists():  # opcional: sin él, la app va sin sitios
        shutil.copy2(datos_app / "sitios.json.gz", destino / "datos" / "sitios.json.gz")
        archivos.append("datos/sitios.json.gz")
    mapa = ruta_proyecto(config.get("mapa", {}).get("carpeta", "datos/mapa"))
    if (mapa / "mapa.json").exists():
        info = json.loads((mapa / "mapa.json").read_text(encoding="utf-8"))
        fichero = f"datos/mapa-{info['sha256'][:16]}.pmtiles"  # el nombre cambia con el contenido
        shutil.copy2(mapa / "gran_canaria.pmtiles", destino / fichero)
        publico = {k: info[k] for k in ("sha256", "bytes", "fecha")} | {"fichero": fichero}
        (destino / "datos" / "mapa.json").write_text(json.dumps(publico), encoding="utf-8")
        archivos.append("datos/mapa.json")
    plantilla = (app / "sw.js").read_text(encoding="utf-8")
    sw = (plantilla.replace("__VERSION__", version_de(destino, archivos))
          .replace("__ARCHIVOS__", json.dumps(archivos, ensure_ascii=False)))
    (destino / "sw.js").write_text(sw, encoding="utf-8")
    return destino


class Manejador(SimpleHTTPRequestHandler):
    """Ficheros estáticos con cabeceras de seguridad y sin listados de directorio."""

    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, **TIPOS}

    def parse_request(self) -> bool:
        """Lee la petición y la rechaza con un 403 si su Host no es de este equipo.

        Devuelve False si ya se ha contestado con un error.
        """
        if not super().parse_request():
            return False
        if not HOST_PROPIO.fullmatch(self.headers.get("Host", "").strip()):
            self.send_error(403)
            return False
        return True

    def end_headers(self) -> None:
        """Añade las cabeceras de seguridad a todas las respuestas."""
        for k, v in CABECERAS.items():
            self.send_header(k, v)
        super().end_headers()

    def send_head(self):
        """Sirve sw.js siempre entero (nunca 304).

        La respuesta 304 compara fechas con precisión de 1 s: un sw.js cambiado en el mismo
        segundo (o con fecha anterior, si se retrasa el reloj del PC) parecería igual y el
        móvil se quedaría en la versión vieja.
        """
        if self.path.split("?")[0] == "/sw.js":
            del self.headers["If-Modified-Since"]
        return super().send_head()

    def list_directory(self, path):
        """Nada de listados: 404."""
        self.send_error(404)
        return None

    def log_message(self, formato: str, *args) -> None:
        """Registro breve (sin IPs: todas las peticiones llegan por el proxy de Tailscale) y sin
        caracteres de control, que en la terminal son órdenes. Con una petición que no se ha podido
        leer, `command` y `path` no existen."""
        ruta = (getattr(self, "path", None) or "").split("?")[0]
        linea = f"{getattr(self, 'command', None) or '-'} {ruta} -> {args[1] if len(args) > 1 else ''}"
        sys.stderr.write(CONTROL.sub(lambda c: f"\\x{ord(c[0]):02x}", linea) + "\n")


class ManejadorDesarrollo(Manejador):
    """Como Manejador, y además /desarrollo/simulacion.js y /desarrollo/gpx/<fichero>.gpx,
    leídos del repositorio (solo pruebas en el PC, con --desarrollo)."""

    def translate_path(self, path: str) -> str:
        """Ruta del fichero pedido: lo de /desarrollo/ sale de app/desarrollo y app/tests/datos.

        Parámetros:
            path: ruta de la petición.
        """
        limpia = path.split("?", 1)[0].split("#", 1)[0]
        if limpia == "/desarrollo/simulacion.js":
            return str(RAIZ_PROYECTO / "app" / "desarrollo" / "simulacion.js")
        if limpia.startswith("/desarrollo/gpx/"):
            nombre = limpia.removeprefix("/desarrollo/gpx/")
            # Solo un nombre de fichero .gpx de app/tests/datos (nada de subcarpetas ni "..")
            if nombre.endswith(".gpx") and "/" not in nombre and "\\" not in nombre and ".." not in nombre:
                return str(RAIZ_PROYECTO / "app" / "tests" / "datos" / nombre)
            return str(RAIZ_PROYECTO / "no-existe")
        return super().translate_path(path)


def servir(carpeta: Path, puerto: int, segundos: int | None = None, desarrollo: bool = False) -> None:
    """Sirve la carpeta en 127.0.0.1 hasta Ctrl+C (o durante `segundos`, para pruebas).

    Parámetros:
        carpeta: datos/publicar.
        puerto: puerto local.
        segundos: si se indica, se para solo pasado ese tiempo.
        desarrollo: si se sirve también el modo de simulación (solo pruebas).
    """
    clase = ManejadorDesarrollo if desarrollo else Manejador
    srv = ThreadingHTTPServer(("127.0.0.1", puerto), partial(clase, directory=str(carpeta)))
    if segundos:
        threading.Timer(segundos, srv.shutdown).start()
    print(f"Sirviendo {carpeta} en http://127.0.0.1:{puerto}/ (Ctrl+C para parar)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


def main() -> int:
    """Prepara la carpeta y la sirve."""
    ap = argparse.ArgumentParser()
    ap.add_argument("--puerto", type=int, default=8770)
    ap.add_argument("--solo-preparar", action="store_true")
    ap.add_argument("--salida", default=None, help="otra carpeta de salida (pruebas): datos/pruebas/.../publicar")
    ap.add_argument("--segundos", type=int, default=None, help="parar solo pasado este tiempo (pruebas)")
    ap.add_argument("--desarrollo", action="store_true", help="sirve también el modo de simulación del GPS (solo con --salida)")
    a = ap.parse_args()
    if a.desarrollo and not a.salida:
        ap.error("--desarrollo solo vale con --salida (pruebas), nunca en datos/publicar")
    destino = ruta_proyecto(a.salida) if a.salida else None
    # Solo dentro de datos/pruebas: preparar() borra la carpeta antes de escribir
    if destino and (RAIZ_PROYECTO / "datos" / "pruebas").resolve() not in destino.resolve().parents:
        ap.error("--salida tiene que estar dentro de datos/pruebas")
    carpeta = preparar(cargar_config(), destino)
    print(f"Preparado {carpeta}")
    if not a.solo_preparar:
        servir(carpeta, a.puerto, a.segundos, a.desarrollo)
    return 0


if __name__ == "__main__":
    sys.exit(main())
