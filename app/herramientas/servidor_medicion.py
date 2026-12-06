"""Servidor local de un solo uso para app/herramientas/medir.html.

- Solo escucha en 127.0.0.1 (no se expone a la red local). Para medir en el móvil hace
  falta un proxy HTTPS delante (p. ej. `tailscale serve`).
- Solo sirve una lista EXACTA de rutas (permitidas()): cualquier otra, codificada o no, y
  los listados de carpetas dan 404.
- Recibe el resultado por POST /resultado, lo guarda en el fichero indicado y termina.
- Si no llega nada en `--espera` segundos, termina con error.

Uso: python app/herramientas/servidor_medicion.py --puerto 8766 --salida resultado.json
"""

from __future__ import annotations

import argparse
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
MAX_CUERPO = 1 << 20


def permitidas() -> set[str]:
    """Rutas exactas que se sirven: la página, los módulos de la app y los 3 ficheros de datos."""
    rutas = {"/app/herramientas/medir.html", "/datos/app/red.json", "/datos/app/red.bin.gz",
             "/datos/app/referencia/casos_reales.json"}
    return rutas | {f"/app/src/{f.name}" for f in (RAIZ / "app" / "src").glob("*.js")}


class Manejador(SimpleHTTPRequestHandler):
    """Ficheros de la lista exacta + POST /resultado."""

    salida: Path
    recibido = threading.Event()

    def do_GET(self) -> None:
        """Sirve la ruta si está en la lista exacta (se compara tal cual llega, sin decodificar)."""
        if self.path not in permitidas():
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self) -> None:
        """Igual que GET."""
        if self.path not in permitidas():
            self.send_error(404)
            return
        super().do_HEAD()

    def do_POST(self) -> None:
        """Guarda el resultado de la medición y avisa para terminar."""
        n = int(self.headers.get("Content-Length", "0"))
        if self.path != "/resultado" or not 0 < n <= MAX_CUERPO:
            self.send_error(400)
            return
        self.salida.write_bytes(self.rfile.read(n))
        self.send_response(204)
        self.end_headers()
        self.recibido.set()

    def end_headers(self) -> None:
        """Sin caché, para medir siempre los ficheros actuales."""
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args) -> None:
        """Sin registro de cada petición."""


def main() -> int:
    """Arranca el servidor y espera el resultado."""
    ap = argparse.ArgumentParser()
    ap.add_argument("--puerto", type=int, default=8766)
    ap.add_argument("--salida", type=Path, required=True)
    ap.add_argument("--espera", type=int, default=180)
    a = ap.parse_args()
    Manejador.salida = a.salida
    Manejador.extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript",
                                ".mjs": "text/javascript", ".gz": "application/gzip"}
    srv = ThreadingHTTPServer(("127.0.0.1", a.puerto), partial(Manejador, directory=str(RAIZ)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    ok = Manejador.recibido.wait(a.espera)
    srv.shutdown()
    print("resultado recibido" if ok else "sin resultado (tiempo agotado)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
