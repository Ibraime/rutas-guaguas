"""Actualiza los datos de la app del móvil de una vez: descarga, regenera, compila e instala.

Pasos, en orden (se para en el primero que falle: el móvil se queda con los datos que tenía):
  1. Municipales: GTFS nuevo y validación (``pipeline.fase0``).
  2. Descargas de los operadores adicionales, si los hay (``pipeline/operadores.py``).
  3. OSM de Canarias, solo si cambió (``pipeline.descargar_osm``).
  4. GTFS unificado, trasbordos y grafo peatonal (``pipeline.fase2``).
  5. Sitios del buscador y del mapa (``pipeline.exportar_sitios``).
  6. Fondo del mapa (``pipeline.extraer_mapa``; con ``--sin-mapa``, se queda el que hay).
  7. Paquete de la app (``pipeline.exportar_app``). Los casos de referencia (comparar Python y
     JS, unos 5 min) no le hacen falta al móvil: los regenera ``pipeline.pruebas --completa``.
  8. App nativa: compilar e instalar por USB (``pipeline.app_android``).

No toca ``datos/publicar/`` (lo que sirve el puerto 8770): la versión web se actualiza al volver
a lanzar ``servir_app``. Con doble clic: ``actualizar_movil.bat`` en la raíz.

Uso (en la raíz): python -m pipeline.actualizar_movil [--sin-mapa] [--sin-instalar]
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
import time
from pathlib import Path

from pipeline import operadores

RAIZ = Path(__file__).resolve().parent.parent


def pasos(sin_mapa: bool, sin_instalar: bool) -> list[tuple[str, list[str]]]:
    """Pasos de la actualización: (nombre, argumentos de ``python -m``).

    Args:
        sin_mapa: no vuelve a extraer el fondo del mapa (unos 15 MB).
        sin_instalar: compila la app sin instalarla.
    """
    lista = [
        ("Municipales (GTFS y validación)", ["pipeline.fase0"]),
        *(paso for _, pasos_descarga in operadores.enganches("pasos_descarga") for paso in pasos_descarga()),
        ("OSM de Canarias", ["pipeline.descargar_osm"]),
        ("GTFS unificado, trasbordos y grafo peatonal", ["pipeline.fase2"]),
        ("Sitios del buscador y del mapa", ["pipeline.exportar_sitios"]),
    ]
    if not sin_mapa:
        lista.append(("Fondo del mapa", ["pipeline.extraer_mapa"]))
    lista.append(("Paquete de la app", ["pipeline.exportar_app"]))
    lista.append(("App nativa (compilar" + ("" if sin_instalar else " e instalar") + ")",
                  ["pipeline.app_android"] + (["--sin-instalar"] if sin_instalar else [])))
    return lista


def movil_conectado() -> bool | None:
    """True si adb ve un móvil autorizado; False si no; None si no se encuentra adb."""
    from pipeline.app_android import _sdk

    adb = _sdk() / "platform-tools" / "adb.exe"
    if not adb.exists():
        return None
    salida = subprocess.run([str(adb), "devices"], capture_output=True, text=True).stdout
    return any(l.strip().endswith("\tdevice") for l in salida.splitlines()[1:])


def main() -> int:
    """Ejecuta los pasos uno detrás de otro y resume tiempos y resultado (código 1 si falla alguno)."""
    sys.stdout.reconfigure(encoding="utf-8")  # la consola de Windows no es UTF-8 por defecto
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sin-mapa", action="store_true", help="no volver a extraer el fondo del mapa")
    ap.add_argument("--sin-instalar", action="store_true", help="compilar sin instalar en el móvil")
    args = ap.parse_args()
    if not args.sin_instalar:
        conectado = movil_conectado()
        if conectado is False:
            print("AVISO: no hay ningún móvil conectado por USB (con la depuración USB activada y "
                  "este PC autorizado). Se actualiza todo igual y al final solo se compila la app.\n", flush=True)
        elif conectado is None:
            print("AVISO: no se encuentra adb (Android SDK). Al final solo se compila la app.\n", flush=True)
    resumen, t0 = [], time.perf_counter()
    lista = pasos(args.sin_mapa, args.sin_instalar)
    # Los pasos heredan la consola en UTF-8 (tildes en las salidas de cada uno)
    entorno = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    for i, (nombre, modulo) in enumerate(lista, 1):
        print(f"\n== {i}/{len(lista)}. {nombre}", flush=True)
        t = time.perf_counter()
        codigo = subprocess.run([sys.executable, "-m", *modulo], cwd=RAIZ, env=entorno).returncode
        segundos = time.perf_counter() - t
        resumen.append(f"{i}. {nombre}: {'OK' if codigo == 0 else f'FALLA (código {codigo})'} en {segundos:.0f} s")
        if codigo != 0:
            print("\n".join(["", *resumen, "",
                             "Parado aquí: el móvil se queda con los datos que tenía. Revisa el error de arriba."]))
            return 1
    print("\n".join(["", *resumen, f"Total: {(time.perf_counter() - t0) / 60:.1f} min",
                     "Hecho. La versión web se actualiza al volver a lanzar servir_app."]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
