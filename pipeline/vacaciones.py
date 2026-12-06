"""Periodos de vacaciones escolares (datos/vacaciones_escolares.csv).

Un periodo con fecha_fin vacía está pendiente de publicación (p. ej. el verano antes
de que salga el calendario del curso siguiente): se aplica provisionalmente hasta el
día MM-DD de config.toml ([global] fin_provisional_vacaciones) del mismo año, y la
fase 0 avisa.
"""

from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import date
from pathlib import Path


@dataclass
class Periodo:
    """Periodo de vacaciones (ambas fechas incluidas)."""

    inicio: date
    fin: date
    descripcion: str
    provisional: bool = False


def leer_vacaciones(ruta: Path, fin_provisional: str = "08-31") -> list[Periodo]:
    """Lee los periodos de vacaciones escolares.

    Parámetros:
        ruta: CSV con columnas fecha_inicio, fecha_fin (puede ir vacía), descripcion, fuente.
        fin_provisional: "MM-DD" que se usa como fin de los periodos sin fecha_fin.
    """
    if not ruta.exists():
        return []
    periodos = []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        for fila in csv.DictReader(lineas):
            ini = date.fromisoformat(fila["fecha_inicio"].strip())
            texto_fin = (fila.get("fecha_fin") or "").strip()
            if texto_fin:
                periodos.append(Periodo(ini, date.fromisoformat(texto_fin), fila.get("descripcion", "")))
            else:
                fin = date.fromisoformat(f"{ini.year}-{fin_provisional}")
                if fin < ini:
                    raise ValueError(f"fin_provisional_vacaciones ({fin_provisional}) anterior al inicio {ini}")
                periodos.append(Periodo(ini, fin, fila.get("descripcion", ""), provisional=True))
    return periodos


def comprobar_vacaciones(ruta: Path, hoy: date, fin_provisional: str = "08-31") -> list[str]:
    """Avisos sobre el calendario escolar: periodos pendientes o ninguno futuro.

    Parámetros:
        ruta: CSV de vacaciones.
        hoy: fecha de referencia.
        fin_provisional: "MM-DD" para periodos sin fecha_fin.
    """
    periodos = leer_vacaciones(ruta, fin_provisional)
    avisos = []
    if not periodos:
        avisos.append(f"{ruta.name} está vacío: en las líneas de Global con horario escolar se usa siempre "
                      "el horario lectivo.")
        return avisos
    for p in periodos:
        if p.provisional and p.fin >= hoy:
            avisos.append(f"Vacaciones escolares '{p.descripcion}' desde {p.inicio} SIN fecha de fin: se aplican "
                          f"provisionalmente hasta {p.fin}. Añade la fecha cuando se publique el calendario escolar.")
    if max(p.fin for p in periodos) < hoy:
        avisos.append(f"{ruta.name} no tiene vacaciones escolares a partir de hoy: falta el calendario del curso "
                      "siguiente.")
    return avisos
