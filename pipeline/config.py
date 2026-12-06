"""Carga de config.toml y resolución de rutas del proyecto."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

RAIZ_PROYECTO = Path(__file__).resolve().parent.parent
RUTA_CONFIG_POR_DEFECTO = RAIZ_PROYECTO / "config.toml"


def cargar_config(ruta: Path | None = None) -> dict[str, Any]:
    """Lee el fichero de configuración TOML y lo devuelve como diccionario.

    Parámetros:
        ruta: fichero TOML a leer. Si es None, usa config.toml de la raíz del proyecto.
    """
    ruta = ruta or RUTA_CONFIG_POR_DEFECTO
    with open(ruta, "rb") as f:
        return tomllib.load(f)


def ruta_proyecto(relativa: str | Path) -> Path:
    """Convierte una ruta de la configuración en absoluta respecto a la raíz del proyecto.

    Parámetros:
        relativa: ruta relativa (o absoluta, que se devuelve tal cual).
    """
    p = Path(relativa)
    return p if p.is_absolute() else RAIZ_PROYECTO / p
