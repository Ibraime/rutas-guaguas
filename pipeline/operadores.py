"""Operadores de la app: Guaguas Municipales (el principal) y los adicionales, si los hay.

Un operador adicional es una carpeta de la raíz con todo lo suyo; el resto del proyecto la usa solo
si existe y no sabe nada de ella por su nombre:

    <carpeta>/operador.toml   identidad: id, prefijos, nombre, colores, avisos y módulo de enganche
    <carpeta>/config.toml     su configuración: se suma a la del proyecto (pipeline/config.py)
    <carpeta>/codigo/         sus módulos, que se importan como pipeline.<módulo> (pipeline/__init__.py)
    <carpeta>/tests/          sus tests (pytest.ini busca en */tests)

El módulo de enganche (``modulo`` en operador.toml) puede tener estas funciones, todas opcionales:

    pasos_descarga() -> [(nombre, argumentos de python -m)]   pasos de actualizar_movil
    avisos_descarga(config) -> [texto]                        avisos de la fase 0
    construir_gtfs(config)                                    crea datos/gtfs/<id>/ (fase 2)
    informe(config)                                           lo que se muestra al acabar la fase 2
    fuente(config) -> dict                                    su entrada en la pantalla de fuentes
    vacaciones(config) -> [dict]                              periodos de vacaciones escolares
    casos_reales(caso, grupo) -> [caso]                       casos de referencia con sus líneas
"""

from __future__ import annotations

import importlib
import tomllib
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable

RAIZ_PROYECTO = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Operador:
    """Identidad de un operador.

    id: el de los datos: carpeta en datos/gtfs/, filtro de operador y red.linea_operador.
    prefijo_id: el de sus IDs en el GTFS unificado ("MUN" -> "MUN:20").
    nombre, corto: nombre completo y corto, para la pantalla.
    letra: la que lo elige al buscar una línea por su nombre ("M17").
    prefijo: lo que se antepone al nombre de sus líneas para distinguirlas ("" en el principal).
    color, color_texto: etiqueta de sus líneas si el GTFS no trae color (hexadecimal, sin "#").
    textos: avisos de la app sobre sus datos, todos opcionales:
        ejemplo: una línea suya, para el ejemplo del campo "por qué no sale";
        estimada: por qué sus horas de paso son estimadas (≈);
        recorrido: aviso bajo el mapa si sus recorridos son aproximados;
        recorridos: de dónde salen sus recorridos (pantalla de fuentes);
        vacaciones_provisionales: aviso de una fecha con horario escolar sin confirmar.
    modulo: módulo de enganche (pipeline.<modulo>), o "".
    carpeta: su carpeta (None en el principal).
    """

    id: str
    prefijo_id: str
    nombre: str
    corto: str
    letra: str
    prefijo: str = ""
    color: str = ""
    color_texto: str = ""
    textos: dict[str, str] = field(default_factory=dict, hash=False)
    modulo: str = ""
    carpeta: Path | None = None

    def para_manifiesto(self) -> dict[str, Any]:
        """Lo que necesita la app (red.json, "operadores_info")."""
        return {"nombre": self.nombre, "corto": self.corto, "letra": self.letra, "prefijo": self.prefijo,
                "color": self.color, "color_texto": self.color_texto, "principal": self.id == PRINCIPAL.id,
                "textos": self.textos}


PRINCIPAL = Operador("municipales", "MUN", "Guaguas Municipales", "Municipales", "M")


def leer_operador(ruta: Path) -> Operador:
    """Lee el operador.toml de un operador adicional.

    Parámetros:
        ruta: fichero operador.toml.
    """
    with open(ruta, "rb") as f:
        d = tomllib.load(f)
    return Operador(id=d["id"], prefijo_id=d["prefijo_id"], nombre=d["nombre"], corto=d.get("corto", d["nombre"]),
                    letra=d["prefijo"], prefijo=d["prefijo"], color=d.get("color", ""), color_texto=d.get("color_texto", ""),
                    textos=d.get("textos", {}), modulo=d.get("modulo", ""), carpeta=ruta.parent)


@lru_cache
def adicionales(raiz: Path = RAIZ_PROYECTO) -> tuple[Operador, ...]:
    """Operadores adicionales: 1 por cada carpeta de la raíz con operador.toml (vacío si no hay).

    Parámetros:
        raiz: carpeta del proyecto.
    """
    return tuple(leer_operador(f) for f in sorted(raiz.glob("*/operador.toml")))


def todos() -> tuple[Operador, ...]:
    """El operador principal y los adicionales."""
    return (PRINCIPAL, *adicionales())


def enganches(nombre: str) -> list[tuple[Operador, Callable[..., Any]]]:
    """(operador, función `nombre` de su módulo de enganche) de cada operador adicional que la tenga.

    Parámetros:
        nombre: una de las de la cabecera de este módulo.
    """
    modulos = [(o, importlib.import_module(f"pipeline.{o.modulo}")) for o in adicionales() if o.modulo]
    return [(o, getattr(m, nombre)) for o, m in modulos if hasattr(m, nombre)]
