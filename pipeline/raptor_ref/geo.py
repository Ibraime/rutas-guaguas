"""Utilidades geográficas y de texto: distancias, tiempos andando y normalización de nombres."""

from __future__ import annotations

import math
import unicodedata

RADIO_TIERRA_M = 6371000.0


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Distancia ortodrómica en metros entre 2 puntos (fórmula de haversine).

    Parámetros:
        lat1, lon1: coordenadas del primer punto en grados decimales.
        lat2, lon2: coordenadas del segundo punto en grados decimales.
    """
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * RADIO_TIERRA_M * math.asin(math.sqrt(a))


def segundos_andando(distancia_m: float, velocidad_kmh: float, factor: float) -> int:
    """Tiempo andando en segundos (redondeado hacia arriba) para una distancia en línea recta.

    Parámetros:
        distancia_m: distancia en línea recta, en metros.
        velocidad_kmh: velocidad a pie.
        factor: corrección de línea recta a recorrido real (p. ej. 1,3).
    """
    return math.ceil(distancia_m * factor / (velocidad_kmh / 3.6))


def normalizar(texto: str) -> str:
    """Pasa un texto a minúsculas, sin tildes ni signos y con espacios simples.

    Sirve para buscar paradas: "Estación San Telmo" y "estacion  san telmo" coinciden.

    Parámetros:
        texto: texto original.
    """
    sin_tildes = "".join(c for c in unicodedata.normalize("NFD", texto) if unicodedata.category(c) != "Mn")
    limpio = "".join(c if c.isalnum() else " " for c in sin_tildes.lower())
    return " ".join(limpio.split())
