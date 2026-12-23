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
    Opciones, Parametros, cargar_red_municipales, lugar_de_coordenadas, lugar_de_paradas, planificar, resolver_lugar,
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


@pytest.mark.parametrize("hora", ["10:10", "10:40", "11:10"])
def test_regresion_plan_b_con_trasbordo(red_unificada, hora):
    """Miércoles 20/01/2027, de la Biblioteca Universitaria a San Telmo: además de la 25 directa salen
    siempre la 26 y la 48 con la 91 o la 9. 2 fallos: con más de 80 parejas no se generaban (la búsqueda
    por la 26 daba 26 + 25) y, generadas, se quitaban por absurdas."""
    red = red_unificada
    p = Parametros.desde_config(CONFIG)
    o, d = resolver_lugar(red, "MUN:688", p), resolver_lugar(red, "MUN:496", p)
    plan = planificar(red, o, d, date(2027, 1, 20), int(hora[:2]) * 3600 + int(hora[3:]) * 60, p, Opciones())
    combos = [tuple(red.linea_nombres[t.linea] for t in it.guaguas) for it in plan.itinerarios]
    assert plan.modo == "por separado"
    assert combos[0] == ("25",) and ("26", "25") not in combos and ("48", "25") not in combos
    assert {("26", "91"), ("48", "91"), ("48", "9")} <= set(combos), sorted(set(combos))


@pytest.mark.parametrize("parada, norte, este", [("MUN:731", 0, 0.0004), ("MUN:688", -0.0004, 0)])
def test_regresion_plan_b_desde_un_punto(red_unificada, parada, norte, este):
    """Miércoles 20/01/2027 a las 10:40, desde un punto junto a la parada de Ingenierías y junto a la de la
    Biblioteca Universitaria (no desde la parada) a San Telmo: salen la 26 y la 48 con la 91 y con la 7,
    cada línea desde una sola parada. El plan B solo se buscaba desde la parada más cercana al punto."""
    red = red_unificada
    p = Parametros.desde_config(CONFIG)
    s = red.stop_ids.index(parada)
    o = lugar_de_coordenadas(red, red.stop_lat[s] + norte, red.stop_lon[s] + este, "punto junto a la parada", p)
    d = resolver_lugar(red, "MUN:496", p)
    plan = planificar(red, o, d, date(2027, 1, 20), 10 * 3600 + 40 * 60, p, Opciones())
    paradas: dict[str, set[int]] = {}
    combos = set()
    for it in plan.itinerarios:
        g = it.guaguas
        combos.add(tuple(red.linea_nombres[t.linea] for t in g))
        if len(g) >= 2 and red.linea_nombres[g[0].linea] in ("26", "48"):
            paradas.setdefault(red.linea_nombres[g[0].linea], set()).add(g[0].desde)
    assert {("26", "91"), ("26", "7"), ("48", "91"), ("48", "7")} <= combos, sorted(combos)
    assert ("25",) == tuple(red.linea_nombres[t.linea] for t in plan.itinerarios[0].guaguas)
    assert all(len(v) == 1 for v in paradas.values()), paradas
    assert all(t.segundos <= p.max_tramo_s for it in plan.itinerarios for t in it.tramos if t.tipo == "andar")


def test_regresion_12_y_13_al_mercado_de_vegueta(red_unificada):
    """Miércoles 20/01/2027, del Hospital Insular al Mercado de Vegueta: la 12 directa sale en todos los
    minutos en que sale la 13, aunque la 13 salga más tarde y llegue antes (se perdía por dominada)."""
    red = red_unificada
    p = Parametros.desde_config(CONFIG)
    o, d = resolver_lugar(red, "MUN:96", p), resolver_lugar(red, "MUN:993", p)
    for minuto in (6, 24, 42, 48):
        plan = planificar(red, o, d, date(2027, 1, 20), 11 * 3600 + minuto * 60, p, Opciones())
        directas = {red.linea_nombres[it.guaguas[0].linea] for it in plan.itinerarios if len(it.guaguas) == 1}
        assert {"12", "13"} <= directas, f"11:{minuto:02d}: {sorted(directas)}"


def test_regresion_directas_1_20_49_y_la_44(red_unificada):
    """Miércoles 20/01/2027 a las 11:10, del Parque Santa Catalina al Castillo de La Luz: tienen que salir
    las directas 1, 20 y 49, aunque otras lleguen antes, y alguna que empiece por la 44, que no va directa."""
    red = red_unificada
    p = Parametros.desde_config(CONFIG)
    o, d = resolver_lugar(red, "MUN:996", p), resolver_lugar(red, "MUN:31", p)
    plan = planificar(red, o, d, date(2027, 1, 20), 11 * 3600 + 10 * 60, p, Opciones())
    combos = {tuple(red.linea_nombres[t.linea] for t in it.guaguas) for it in plan.itinerarios}
    assert plan.modo == "por separado"
    for linea in ("1", "20", "49"):
        assert (linea,) in combos, f"falta la {linea} directa: {sorted(combos)}"
    assert any(c[:1] == ("44",) for c in combos)
    for it in plan.itinerarios:  # ningún tramo andando > 20 min
        assert all(t.segundos <= p.max_tramo_s for t in it.tramos if t.tipo == "andar")


def test_ambos_no_llega_mas_tarde_que_un_solo_operador(red_unificada):
    """Añadir un operador nunca empeora la mejor llegada (fallo conocido B11, con datos reales). Pares
    repartidos por toda la lista de paradas, siempre los mismos: un fallo se puede repetir."""
    p, comparados = Parametros.desde_config(CONFIG), 0
    for operador, datos in red_unificada.operadores.items():
        ss = [s for s, sid in enumerate(red_unificada.stop_ids) if sid.startswith(f"{datos.prefijo_id}:")]
        for i in range(2):   # 2 pares por operador, a unos 18 s cada uno: el JS, que da lo mismo, prueba 24
            o, d = (lugar_de_paradas(red_unificada, [ss[k % len(ss)]], "") for k in (i * 131, i * 379 + 57))
            solo, ambos = (min((it.llegada for it in planificar(red_unificada, o, d, date(2027, 1, 13), (7 + 2 * i) * 3600, p,
                                                                Opciones(operador=op)).itinerarios), default=None)
                           for op in (operador, "ambos"))
            if solo is None:
                continue
            comparados += 1
            assert ambos is not None and ambos <= solo, (operador, [red_unificada.stop_ids[x.paradas_propias[0]] for x in (o, d)], 7 + 2 * i)
    assert comparados >= len(red_unificada.operadores)
