"""Genera datos/gtfs/unificado/ a partir de los GTFS de los operadores (aquí, solo Guaguas Municipales).

Todos los IDs llevan prefijo de operador ("MUN:" o "GLB:") para que no choquen: por
ejemplo, la parada "16" existe en los 2. Los transbordos a pie entre operadores los
calcula el router (mismo radio de 500 m para todas las paradas), así que no se
escribe transfers.txt.

Uso: python -m pipeline.unificar
"""

from __future__ import annotations

import csv
import sys
from datetime import date
from pathlib import Path
from typing import Any

from pipeline.config import cargar_config, ruta_proyecto

# Columnas que contienen IDs (y deben llevar prefijo) en cada fichero
COLUMNAS_ID = {
    "agency.txt": ["agency_id"],
    "stops.txt": ["stop_id", "parent_station"],
    "routes.txt": ["route_id", "agency_id"],
    "trips.txt": ["route_id", "service_id", "trip_id", "shape_id", "block_id"],
    "stop_times.txt": ["trip_id", "stop_id"],
    "calendar.txt": ["service_id"],
    "calendar_dates.txt": ["service_id"],
    "shapes.txt": ["shape_id"],
}
# Operadores que se unen, con su prefijo de IDs. Uno que no tenga carpeta se salta (leer() da vacío)
FUENTES = [("municipales", "MUN")]


def leer(ruta: Path) -> tuple[list[str], list[dict[str, str]]]:
    """Lee un CSV GTFS (cabecera y filas); vacío si no existe.

    Parámetros:
        ruta: fichero .txt.
    """
    if not ruta.exists():
        return [], []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        r = csv.DictReader(f)
        return [c.strip() for c in (r.fieldnames or [])], [{k.strip(): v for k, v in fila.items() if k} for fila in r]


def prefijar(filas: list[dict[str, str]], columnas: list[str], prefijo: str) -> None:
    """Antepone "PREFIJO:" a los valores no vacíos de las columnas de ID (in situ).

    Parámetros:
        filas: filas a modificar.
        columnas: columnas con IDs.
        prefijo: "MUN" o "GLB".
    """
    for fila in filas:
        for c in columnas:
            if fila.get(c):
                fila[c] = f"{prefijo}:{fila[c]}"


def unificar(config: dict[str, Any], fuentes: list[tuple[str, str]] | None = None) -> dict[str, int]:
    """Genera el GTFS unificado y devuelve el número de filas por fichero.

    Parámetros:
        config: configuración cargada.
        fuentes: [(carpeta, prefijo)] de los operadores a unir; por defecto, FUENTES.
    """
    base = ruta_proyecto(config["rutas"]["gtfs"])
    salida = base / "unificado"
    salida.mkdir(parents=True, exist_ok=True)
    for viejo in salida.glob("*.txt"):
        viejo.unlink()  # que no quede ningún fichero de una unificación anterior

    conteo = {}
    for nombre, cols_id in COLUMNAS_ID.items():
        columnas: list[str] = []
        todas: list[dict[str, str]] = []
        for carpeta, prefijo in fuentes or FUENTES:
            cab, filas = leer(base / carpeta / nombre)
            prefijar(filas, cols_id, prefijo)
            for c in cab:
                if c not in columnas:
                    columnas.append(c)
            todas.extend(filas)
        if not todas:
            continue
        with open(salida / nombre, "w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=columnas, restval="")
            w.writeheader()
            w.writerows(todas)
        conteo[nombre] = len(todas)

    with open(salida / "feed_info.txt", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["feed_publisher_name", "feed_publisher_url", "feed_lang", "feed_version"])
        w.writerow(["rutas_guaguas: Guaguas Municipales", "https://www.guaguas.com",
                    "es", f"unificado {date.today().isoformat()}"])
    return conteo


def main() -> int:
    """Genera el GTFS unificado y muestra el número de filas por fichero."""
    for nombre, n in unificar(cargar_config()).items():
        print(f"{nombre:<20} {n:>8} filas")
    return 0


if __name__ == "__main__":
    sys.exit(main())
