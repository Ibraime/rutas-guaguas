"""Grafo peatonal de los puntos libres (pipeline/grafo_peatonal.py y raptor_ref/peatonal.py).

- Codificar y leer: mismos nodos, aristas, largos, clases, trozos de vía y paradas.
- El enganche de un punto libre (peatonal.enganchar) elige las mismas vías, a la misma
  distancia y con el mismo coste, que osm_red.enganchar_pie con una parada en ese punto.
- Dijkstra (peatonal.dijkstra) da las mismas distancias que networkx.
- Router: con grafo, los accesos y el todo andando van por calles; sin grafo, o con una
  parada que no está en él, en línea recta x factor; un camino real más largo que corte_m
  nunca se cambia por la recta.

La paridad con el JS (app/src/peatonal.js) la comprueban los casos de
tests/datos/referencia/sintetica_peatonal (test_casos_referencia.py y app/tests/referencia.test.mjs).
"""

from __future__ import annotations

import random

import networkx as nx
import pytest
from shapely.geometry import LineString

from pipeline.casos_referencia import RED_SINTETICA, _params_sinteticos, grafo_sintetico
from pipeline.config import cargar_config, ruta_proyecto
from pipeline.grafo_peatonal import codificar, etiquetar_vias
from pipeline.osm_red import enganchar_pie
from pipeline.raptor_ref import peatonal as P
from pipeline.raptor_ref.datos import cargar_red
from pipeline.raptor_ref.geo import haversine_m, segundos_andando
from pipeline.raptor_ref.planificador import itinerario_andando, lugar_de_coordenadas, lugar_de_paradas, metros_a_pie
from pipeline.trazados import proyector

A_XY, A_LATLON = proyector("EPSG:32628")
X0, Y0 = A_XY(28.10, -15.42)   # origen de los grafos inventados (metros locales sobre él)


def _grafo(vias: list[tuple]) -> nx.MultiDiGraph:
    """Red a pie inventada en EPSG:32628, con cada vía en los 2 sentidos.

    Parámetros:
        vias: (u, v, [(dx, dy) en metros desde X0, Y0], highway).
    """
    G = nx.MultiDiGraph()
    for u, v, pts, hw in vias:
        xy = [(X0 + dx, Y0 + dy) for dx, dy in pts]
        G.add_node(u, x=xy[0][0], y=xy[0][1])
        G.add_node(v, x=xy[-1][0], y=xy[-1][1])
        g = LineString(xy)
        G.add_edge(u, v, length=g.length, geometry=g, highway=hw)
        G.add_edge(v, u, length=g.length, geometry=LineString(xy[::-1]), highway=hw)
    return G


def _enganche_pc(G: nx.MultiDiGraph, dx: float, dy: float) -> list[tuple[float, bool]]:
    """(distancia a la vía, unión de coste 0) de cada vía a la que enganchar_pie une una parada
    puesta en ese punto, por distancia.

    Parámetros:
        G: red a pie (no se modifica: se usa una copia).
        dx, dy: punto, en metros desde X0, Y0.
    """
    H = G.copy()
    n = enganchar_pie(H, {"t": (X0 + dx, Y0 + dy)}, "P:", 30, 15)
    return sorted((d["geometry"].length, d["length"] == 0) for _, _, d in H.out_edges(n["t"][0], data=True))


def _enganche_movil(g: P.GrafoPie, dx: float, dy: float) -> list[tuple[float, bool]]:
    """Lo mismo con peatonal.enganchar sobre el grafo codificado.

    Parámetros:
        g: grafo leído.
        dx, dy: punto, en metros desde X0, Y0.
    """
    lat, lon = A_LATLON(X0 + dx, Y0 + dy)
    px, py = P.a_local(g, lat, lon)
    return sorted((P.proyectar(g, e, px, py)[0], c == 0) for e, _, c in P.enganchar(g, lat, lon))


# Escenarios: vías y puntos. Las distancias quedan a 2 m o más de los radios (15 y 30 m): los
# nodos van redondeados a 1e-5 grados (~1 m) en el fichero.
ACERA = [  # primary con su acera a 6 m, unidas por calles en los extremos
    ("p0", "p1", [(0, 0), (200, 0)], "primary"),
    ("a0", "a1", [(0, 6), (200, 6)], "footway"),
    ("p0", "a0", [(0, 0), (0, 6)], "residential"),
    ("p1", "a1", [(200, 0), (200, 6)], "residential"),
]
SIN_ACERA = [  # primary sin acera, calle a 10 m y trunk a 5 m por el otro lado
    ("p0", "p1", [(0, 0), (200, 0)], "primary"),
    ("c0", "c1", [(0, 10), (200, 10)], "residential"),
    ("t0", "t1", [(0, -5), (200, -5)], "trunk"),
    ("p0", "c0", [(0, 0), (0, 10)], "residential"),
    ("p1", "c1", [(200, 0), (200, 10)], "residential"),
    ("t0", "p0", [(0, -5), (0, 0)], "residential"),
]
LEJOS = [  # calle en y=-2 y sendero en y=38, unidos en los extremos
    ("c0", "c1", [(0, -2), (200, -2)], "residential"),
    ("s0", "s1", [(0, 38), (200, 38)], "path"),
    ("c0", "s0", [(0, -2), (0, 38)], "residential"),
    ("c1", "s1", [(200, -2), (200, 38)], "residential"),
]
AISLADA = [  # calle del componente principal y una acera suelta a 10 m
    ("c0", "c1", [(0, 0), (200, 0)], "residential"),
    ("c1", "c2", [(200, 0), (200, 200)], "residential"),
    ("x0", "x1", [(50, 10), (150, 10)], "footway"),
]


@pytest.mark.parametrize("vias, punto, esperado", [
    (ACERA, (100, 2), [(4, False)]),                              # solo la acera, no la calzada
    (SIN_ACERA, (100, 2), [(2, False), (8, False)]),              # primary y calle; el trunk (7 m), nunca
    (LEJOS, (100, 20), [(22, True)]),                             # regla de 30 m: la calle (22) antes que el sendero (18)
    (LEJOS, (100, 90), [(52, True)]),                             # nada a 30 m: la más cercana
    (AISLADA, (100, 13), [(13, False)]),                          # la acera suelta (3 m) no cuenta
    (AISLADA, (100, 11.5), [(11.5, False)]),
], ids=["acera", "primary sin acera", "regla de 30 m", "la más cercana", "trozo aislado", "trozo aislado 2"])
def test_enganche_igual_que_enganchar_pie(vias, punto, esperado):
    """Mismas vías, a la misma distancia (±1 m por el redondeo) y con el mismo coste."""
    G = _grafo(vias)
    etiquetar_vias(G)
    g = P.leer(codificar(G, {}, A_LATLON, 5, 30, 15, 3000))
    pc, movil = _enganche_pc(G, *punto), _enganche_movil(g, *punto)
    assert [c for _, c in pc] == [c for _, c in movil] == [c for _, c in esperado]
    for (d1, _), (d2, _), (d, _) in zip(pc, movil, esperado):
        assert d1 == pytest.approx(d, abs=0.01) and d2 == pytest.approx(d, abs=1.0)


def test_codificar_y_leer():
    """Nodos y aristas del componente principal, largos en dm, clases, trozos de una misma vía
    y paradas en su nodo."""
    G = _grafo(ACERA + [("x0", "x1", [(50, 50), (60, 50)], "footway")])   # + un trozo aislado
    etiquetar_vias(G)
    paradas = enganchar_pie(G, {"S1": (X0 + 100, Y0 + 9), "S2": (X0 + 150, Y0 - 3)}, "P:", 30, 15)
    g = P.leer(codificar(G, paradas, A_LATLON, 5, 30, 15, 3000))
    principal = max(nx.weakly_connected_components(G), key=len)
    assert len(g.x) == len(principal) and "x0" not in principal
    assert len(g.a) == sum(1 for u, _ in G.edges() if u in principal) // 2   # no dirigidas
    assert (g.radio_m, g.radio_varias_m, g.corte_dm) == (30, 15, 30000)
    assert sum(g.largo) == pytest.approx(sum(d["length"] * 10 for u, _, d in G.edges(data=True) if u in principal) / 2, abs=len(g.a))
    assert set(g.paradas) == {"S1", "S2"}
    for sid, (nodo, _) in paradas.items():   # el nodo de la parada, en su sitio (±1 m)
        lat, lon = A_LATLON(G.nodes[nodo]["x"], G.nodes[nodo]["y"])
        i = g.paradas[sid]
        assert haversine_m(lat, lon, g.lat_e5[i] / 1e5, g.lon_e5[i] / 1e5) < 1.0
    # La acera, cortada por las 2 paradas, es una sola vía: sus 3 trozos comparten grupo
    acera = [e for e in range(len(g.a)) if g.clase[e] & P.ACERA]
    assert len(acera) == 3 and len({g.grupo[e] for e in acera}) == 1
    assert all(g.clase[e] & P.CANDIDATA for e in acera)
    primary = [e for e in range(len(g.a)) if g.clase[e] & P.SIN_ENGANCHE]
    # primary: preferencia 0 (como una calle, osm_red.clase_pie), sin enganche si hay acera, no NUNCA
    assert primary and all(g.clase[e] & P.PREFERENCIA == 0 and not g.clase[e] & P.NUNCA for e in primary)
    # Las uniones de las paradas no son candidatas para enganchar un punto libre
    assert sum(1 for e in range(len(g.a)) if not g.clase[e] & P.CANDIDATA) >= 2


def _dijkstra_nx(g: P.GrafoPie) -> nx.Graph:
    """El grafo leído en networkx (la arista más corta entre cada par de nodos).

    Parámetros:
        g: grafo leído.
    """
    H = nx.Graph()
    H.add_nodes_from(range(len(g.x)))
    for e in range(len(g.a)):
        if not H.has_edge(g.a[e], g.b[e]) or H.edges[g.a[e], g.b[e]]["w"] > g.largo[e]:
            H.add_edge(g.a[e], g.b[e], w=g.largo[e])
    return H


def _comparar_dijkstra(g: P.GrafoPie, origenes: list[int], corte_dm: int) -> None:
    """peatonal.dijkstra y networkx dan las mismas distancias desde cada origen.

    Parámetros:
        g: grafo leído.
        origenes: nodos de salida.
        corte_dm: distancia máxima.
    """
    H = _dijkstra_nx(g)
    for s in origenes:
        assert P.dijkstra(g, [(s, 0)], corte_dm) == nx.single_source_dijkstra_path_length(H, s, cutoff=corte_dm, weight="w")


def test_dijkstra_igual_que_networkx_sintetico():
    """En el grafo de la red sintética, desde todos sus nodos y con 2 cortes."""
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    g = P.leer(grafo_sintetico(red))
    _comparar_dijkstra(g, list(range(len(g.x))), g.corte_dm)
    _comparar_dijkstra(g, list(range(0, len(g.x), 7)), 5000)


@pytest.mark.datos_reales
def test_dijkstra_igual_que_networkx_real():
    """En el grafo real (datos/gtfs/peatonal.bin), desde 50 nodos al azar hasta corte_m."""
    ruta = ruta_proyecto(cargar_config()["rutas"]["gtfs"]) / "peatonal.bin"
    if not ruta.exists():
        pytest.skip("sin grafo peatonal: ejecuta python -m pipeline.grafo_peatonal")
    g = P.leer(ruta.read_bytes())
    _comparar_dijkstra(g, random.Random(7).sample(range(len(g.x)), 50), g.corte_dm)


@pytest.fixture(scope="module")
def red_con_grafo():
    """Red sintética con su grafo peatonal inventado (el de los casos sintetica_peatonal)."""
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    red.peatonal = P.leer(grafo_sintetico(red))
    red.peatonal_nodo = P.nodos_de_paradas(red.peatonal, red.stop_ids)
    return red


def test_accesos_por_el_grafo_y_recta_si_la_parada_no_esta(red_con_grafo):
    """Con grafo, el acceso a cada parada es el camino por calles (nunca menos que la recta sin
    factor); una parada que no está en el grafo, en línea recta x factor."""
    red, p = red_con_grafo, _params_sinteticos()
    lat, lon = 28.1001, -15.3995
    con = dict(lugar_de_coordenadas(red, lat, lon, "x", p).paradas)
    pie = P.desde_punto(red.peatonal, lat, lon)
    assert con
    for s, seg in con.items():
        assert seg == segundos_andando(pie.dist[red.peatonal_nodo[s]] / 10, p.velocidad_kmh, 1.0)
        assert seg >= segundos_andando(haversine_m(lat, lon, red.stop_lat[s], red.stop_lon[s]), p.velocidad_kmh, 1.0) - 1
    s = min(con)
    nodo, red.peatonal_nodo[s] = red.peatonal_nodo[s], -1
    try:
        sin = dict(lugar_de_coordenadas(red, lat, lon, "x", p).paradas)
    finally:
        red.peatonal_nodo[s] = nodo
    recta = segundos_andando(haversine_m(lat, lon, red.stop_lat[s], red.stop_lon[s]), p.velocidad_kmh, p.factor)
    assert sin[s] == recta and {k: v for k, v in sin.items() if k != s} == {k: v for k, v in con.items() if k != s}


def test_todo_andando_por_el_grafo_recta_y_sin_cambiar_por_la_recta(red_con_grafo):
    """Todo andando: entre 2 puntos, por el grafo; entre 2 grupos de paradas o sin grafo, en
    recta x factor; si el camino real pasa de corte_m (con la recta por debajo), no hay."""
    red, p = red_con_grafo, _params_sinteticos()
    o = lugar_de_coordenadas(red, 28.1001, -15.3995, "o", p)
    d = lugar_de_coordenadas(red, 28.1101, -15.3895, "d", p)
    dm = metros_a_pie(red, o, d)
    assert dm == P.entre_puntos(red.peatonal, o.pie, d.pie) and dm < P.INF
    it = itinerario_andando(red, o, d, 8 * 3600, p)
    assert it.tramos[0].llegada - it.tramos[0].salida == segundos_andando(dm / 10, p.velocidad_kmh, 1.0)
    recta = segundos_andando(haversine_m(o.lat, o.lon, d.lat, d.lon), p.velocidad_kmh, p.factor)
    # Entre 2 grupos de paradas: recta (el grafo no se usa)
    A, D = red.stop_ids.index("A"), red.stop_ids.index("D")
    assert metros_a_pie(red, lugar_de_paradas(red, [A], "A"), lugar_de_paradas(red, [D], "D")) is None
    # Sin grafo: recta
    g, red.peatonal = red.peatonal, None
    try:
        o2, d2 = lugar_de_coordenadas(red, o.lat, o.lon, "o", p), lugar_de_coordenadas(red, d.lat, d.lon, "d", p)
        it = itinerario_andando(red, o2, d2, 8 * 3600, p)
        assert metros_a_pie(red, o2, d2) is None and it.tramos[0].llegada - it.tramos[0].salida == recta
    finally:
        red.peatonal = g
    # Corte por debajo del camino real y por encima de la recta: sin todo andando
    recta_dm = haversine_m(o.lat, o.lon, d.lat, d.lon) * 10
    assert recta_dm < 15000 < dm
    corte, g.corte_dm = g.corte_dm, 15000
    try:
        o3, d3 = lugar_de_coordenadas(red, o.lat, o.lon, "o", p), lugar_de_coordenadas(red, d.lat, d.lon, "d", p)
        assert metros_a_pie(red, o3, d3) == P.INF and itinerario_andando(red, o3, d3, 8 * 3600, p) is None
    finally:
        g.corte_dm = corte
