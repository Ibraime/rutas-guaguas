"""Lanza los tests y da el tiempo de cada parte.

Suite rápida (por defecto, para usar durante un bloque):
  - pytest sin la marca ``datos_reales`` (sin el GTFS real);
  - ``node --test app/tests/`` con ``PRUEBAS_RAPIDAS=1`` (sin el paquete real de ``datos/app``).

Suite completa (``--completa``, al cerrar un bloque): pytest entero, ``node --test`` entero y las
pruebas de Chrome (``app/herramientas/probar_todo.mjs``, en serie). Si los casos reales de
referencia son de otro paquete (``actualizar_movil`` no los regenera: unos 5 min), antes se
regeneran con ``pipeline.casos_referencia``, para comparar Python y JS con los datos actuales.

Uso (en la raíz): python -m pipeline.pruebas [--completa]
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent


def casos_al_dia(app: Path) -> bool:
    """True si los casos reales de referencia se calcularon con el paquete de `app` (o no hay paquete).

    Args:
        app: carpeta del paquete (datos/app).
    """
    manifiesto, casos = app / "red.json", app / "referencia" / "casos_reales.json"
    if not manifiesto.exists():
        return True
    if not casos.exists():
        return False
    sha = json.loads(manifiesto.read_text(encoding="utf-8"))["sha256"]
    return json.loads(casos.read_text(encoding="utf-8")).get("paquete_sha256") == sha


def pasos(completa: bool, casos_viejos: bool = False) -> list[tuple[str, list[str], dict[str, str]]]:
    """Lista de pasos de la suite: (nombre, orden, variables de entorno añadidas).

    Args:
        completa: True para la suite completa; False para la rápida.
        casos_viejos: (solo la completa) regenerar antes los casos reales de referencia.
    """
    pytest = [sys.executable, "-m", "pytest", "-q"]
    if completa:
        previos = [("casos de referencia (paquete nuevo)", [sys.executable, "-m", "pipeline.casos_referencia"], {})] if casos_viejos else []
        return [
            *previos,
            ("pytest", pytest, {}),
            ("node --test", ["node", "--test", "app/tests/"], {}),
            ("Chrome", ["node", "app/herramientas/probar_todo.mjs"], {}),
        ]
    return [
        ("pytest (sin datos_reales)", pytest + ["-m", "not datos_reales"], {}),
        ("node --test (sin paquete real)", ["node", "--test", "app/tests/"], {"PRUEBAS_RAPIDAS": "1"}),
    ]


def main() -> int:
    """Ejecuta los pasos uno detrás de otro y resume tiempos y resultado (código 1 si falla alguno)."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--completa", action="store_true", help="con datos reales y pruebas de Chrome")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")  # la consola de Windows no es UTF-8 por defecto
    resumen, fallos, t0 = [], 0, time.perf_counter()
    viejos = False
    if args.completa:
        from pipeline.config import cargar_config, ruta_proyecto

        viejos = not casos_al_dia(ruta_proyecto(cargar_config()["rutas"]["app"]))
        if viejos:
            print("Los casos reales de referencia son de otro paquete (tras actualizar_movil): se regeneran antes (unos 5 min).",
                  flush=True)
    for nombre, orden, extra in pasos(args.completa, viejos):
        print(f"== {nombre}", flush=True)
        t = time.perf_counter()
        codigo = subprocess.run(orden, cwd=RAIZ, env={**os.environ, **extra}).returncode
        segundos = time.perf_counter() - t
        fallos += codigo != 0
        resumen.append(f"{nombre}: {'OK' if codigo == 0 else f'FALLA (código {codigo})'} en {segundos:.0f} s")
    print("\n".join(["", *resumen, f"Total: {time.perf_counter() - t0:.0f} s"]))
    return 1 if fallos else 0


if __name__ == "__main__":
    sys.exit(main())
