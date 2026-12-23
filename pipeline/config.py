"""Carga de config.toml y resolución de rutas del proyecto."""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

from pipeline.operadores import adicionales

RAIZ_PROYECTO = Path(__file__).resolve().parent.parent
RUTA_CONFIG_POR_DEFECTO = RAIZ_PROYECTO / "config.toml"


def sumar_config(base: dict[str, Any], otra: dict[str, Any]) -> dict[str, Any]:
    """Suma `otra` a `base` (in situ), sección por sección; en una clave repetida manda `otra`.

    Parámetros:
        base: configuración a completar.
        otra: configuración que se añade.
    """
    for clave, valor in otra.items():
        if isinstance(valor, dict) and isinstance(base.get(clave), dict):
            sumar_config(base[clave], valor)
        else:
            base[clave] = valor
    return base


def cargar_config(ruta: Path | None = None) -> dict[str, Any]:
    """Lee el fichero de configuración TOML y lo devuelve como diccionario.

    Parámetros:
        ruta: fichero TOML a leer. Si es None, usa config.toml de la raíz del proyecto y le suma
            el config.toml de cada operador adicional (pipeline/operadores.py).
    """
    with open(ruta or RUTA_CONFIG_POR_DEFECTO, "rb") as f:
        config = tomllib.load(f)
    if ruta is None:
        for op in adicionales():
            if (op.carpeta / "config.toml").exists():
                with open(op.carpeta / "config.toml", "rb") as f:
                    sumar_config(config, tomllib.load(f))
    return config


def ruta_proyecto(relativa: str | Path) -> Path:
    """Convierte una ruta de la configuración en absoluta respecto a la raíz del proyecto.

    Parámetros:
        relativa: ruta relativa (o absoluta, que se devuelve tal cual).
    """
    p = Path(relativa)
    return p if p.is_absolute() else RAIZ_PROYECTO / p
