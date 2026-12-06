"""Tests de humo con los datos reales de Municipales.

Se saltan si no se ha ejecutado antes la fase 0 (datos/gtfs/municipales vacío).
Para saltarlos a propósito: python -m pytest -m "not datos_reales"
"""

from __future__ import annotations

import time
from datetime import date

import pytest

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.raptor_ref.planificador import (
    Opciones, Parametros, cargar_red_municipales, planificar, resolver_lugar,
)

CONFIG = cargar_config()
HAY_DATOS = (ruta_proyecto(CONFIG["rutas"]["gtfs"]) / "municipales" / "stop_times.txt").exists()
pytestmark = [
    pytest.mark.datos_reales,
    pytest.mark.skipif(not HAY_DATOS, reason="sin GTFS de Municipales: ejecuta python -m pipeline.fase0"),
]
MAX_SEGUNDOS_CONSULTA = 3.0


@pytest.fixture(scope="module")
def red():
    """Red real cargada una vez para el módulo."""
    return cargar_red_municipales(CONFIG)


def test_carga_real(red):
    """La red real tiene cientos de paradas y miles de viajes."""
    assert len(red.stop_ids) > 500
    assert len(red.viaje_ids) > 5000


def test_consulta_real_devuelve_rutas_y_es_rapida(red):
    """De la cabecera de la primera ruta a su última parada, un jueves laborable a las 08:00."""
    p = Parametros.desde_config(CONFIG)
    r = 0
    origen_id = red.stop_ids[red.parada_de_ruta(r, 0)]
    destino_id = red.stop_ids[red.parada_de_ruta(r, red.ruta_n_paradas[r] - 1)]
    o, d = resolver_lugar(red, origen_id, p), resolver_lugar(red, destino_id, p)
    t0 = time.perf_counter()
    plan = planificar(red, o, d, date(2026, 11, 26), 8 * 3600, p, Opciones())
    assert time.perf_counter() - t0 < MAX_SEGUNDOS_CONSULTA
    assert any(not it.solo_andando for it in plan.itinerarios)
    for it in plan.itinerarios:
        assert it.salida >= 8 * 3600 and it.llegada > it.salida


def test_invariantes_de_los_itinerarios(red):
    """En una consulta real con trasbordos: tramos en orden cronológico, nunca 2 tramos
    andando seguidos, trasbordos de al menos 2 min y la 1ª guagua de cada línea forzada
    es una línea que pasa por el origen."""
    p = Parametros.desde_config(CONFIG)
    o, d = resolver_lugar(red, "Teatro", p), resolver_lugar(red, "Isla Perdida", p)
    plan = planificar(red, o, d, date(2026, 11, 26), 8 * 3600, p, Opciones())
    assert any(it.trasbordos >= 1 for it in plan.itinerarios)

    lineas_origen = set()
    for s in o.paradas:
        for e in range(red.parada_rutas_ini[s[0]], red.parada_rutas_ini[s[0]] + red.parada_rutas_n[s[0]]):
            lineas_origen.add(red.ruta_linea[red.parada_rutas_ruta[e]])

    for it in plan.itinerarios:
        tipos = [t.tipo for t in it.tramos]
        assert "andar,andar" not in ",".join(tipos), f"2 tramos andando seguidos: {tipos}"
        for a, b in zip(it.tramos, it.tramos[1:]):
            assert b.salida >= a.llegada
        buses = it.guaguas
        for a, b in zip(buses, buses[1:]):
            andar = sum(t.segundos for t in it.tramos if t.tipo == "andar" and a.llegada <= t.salida < b.salida)
            assert b.salida - a.llegada - andar >= p.trasbordo_min_s
        if buses:
            assert buses[0].linea in lineas_origen


def test_regresion_las_arenas_lineas_17_32_49(red_unificada):
    """Jueves laborable 14:00, de C.C. Las Arenas a la zona de Pintor Juan Guillermo (MUN:770):
    tienen que salir las directas 17, 32 y 49 (el usuario sabe que le sirven) y alguna con la 45."""
    red = red_unificada
    p = Parametros.desde_config(CONFIG)
    o = resolver_lugar(red, "Ind. José Sánchez Peñate (C.C. Las Arenas)", p)
    d = resolver_lugar(red, "MUN:770", p)
    plan = planificar(red, o, d, date(2026, 11, 26), 14 * 3600, p, Opciones())
    combos = {tuple(red.linea_nombres[t.linea] for t in it.guaguas) for it in plan.itinerarios}
    for linea in ("17", "32", "49"):
        assert (linea,) in combos, f"falta la {linea} directa: {sorted(combos)}"
    assert any(c and c[0] == "45" for c in combos)
    for it in plan.itinerarios:  # ningún tramo andando > 20 min
        assert all(t.segundos <= p.max_tramo_s for t in it.tramos if t.tipo == "andar")
