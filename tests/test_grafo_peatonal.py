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

import copy
import random
from dataclasses import replace
from datetime import date

import networkx as nx
import pytest
from shapely.geometry import LineString

from pipeline.casos_referencia import RED_SINTETICA, _params_sinteticos, grafo_sintetico
from pipeline.config import cargar_config, ruta_proyecto
from pipeline.grafo_peatonal import codificar, etiquetar_vias, generar
from pipeline.osm_red import enganchar_pie
from pipeline.raptor_ref import peatonal as P
from pipeline.raptor_ref.datos import cargar_red
from pipeline.raptor_ref.geo import haversine_m, segundos_andando
from pipeline.raptor_ref.planificador import (
    Opciones, accesos_reales, guagua_sustituible, itinerario_andando, lugar_de_coordenadas, lugar_de_paradas, metros_a_pie,
    planificar,
)
from pipeline.raptor_ref.raptor import Itinerario, Tramo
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


class _CeldasContadas(dict):
    """Rejilla del grafo que cuenta cuántas casillas se miran."""

    miradas = 0

    def get(self, *args):
        """Mira una casilla.

        Parámetros:
            args: los de dict.get.
        """
        self.miradas += 1
        return super().get(*args)


def _al_norte(g: P.GrafoPie, m: float) -> tuple[float, float]:
    """Punto a `m` metros al norte del nodo más al norte del grafo.

    Parámetros:
        g: grafo.
        m: metros.
    """
    i = max(range(len(g.y)), key=lambda k: g.y[k])
    return (g.lat_e5[i] + m / g.ky) / 1e5, g.lon_e5[i] / 1e5


def test_punto_fuera_de_la_red_a_menos_de_corte_se_engancha(red_con_grafo):
    """Fuera de la red, pero a menos de corte_m: se une a la vía más cercana (los mismos casos, en
    app/tests/peatonal.test.mjs)."""
    g = red_con_grafo.peatonal
    lat, lon = _al_norte(g, 700)
    assert P.a_local(g, lat, lon)[1] == pytest.approx(max(g.y) + 700, abs=1)
    eng = P.enganchar(g, lat, lon)
    assert len(eng) == 1 and eng[0][2] == 0   # la unión no cuesta
    assert P.desde_punto(g, lat, lon).dist


def test_punto_a_mas_de_corte_no_se_engancha_ni_recorre_la_zona(red_con_grafo, monkeypatch):
    """A 12 km de la red (con corte de 3): ningún enganche, y sin mirar las ~90.000 casillas que hay
    entre medias (con un punto en Madrid serían millones); buscar solo hasta corte_m son unas 6.000."""
    g, celdas = red_con_grafo.peatonal, _CeldasContadas(red_con_grafo.peatonal.celdas)
    monkeypatch.setattr(g, "celdas", celdas)
    eng = P.enganchar(g, *_al_norte(g, 12000))
    assert (eng, celdas.miradas < 20000) == ([], True), f"{celdas.miradas} casillas miradas"
    # En Madrid, lo mismo: ni enganche ni distancias
    celdas.miradas = 0
    pie = P.desde_punto(g, 40.4168, -3.7038)
    assert (pie.enganche, pie.fuentes, pie.dist, celdas.miradas < 20000) == ([], [], {}, True), f"{celdas.miradas} casillas miradas"


@pytest.mark.parametrize(("metros", "enganches"), [(-1, 1), (1, 0)], ids=["1 m menos", "1 m más"])
def test_enganche_justo_en_el_corte(red_con_grafo, metros, enganches):
    """El límite es corte_m exacto en recta a la vía, no el radio de la búsqueda (que va doblándose)."""
    g = red_con_grafo.peatonal
    assert len(P.enganchar(g, *_al_norte(g, g.corte_dm / 10 + metros))) == enganches


def test_generar_reutiliza_el_fichero_solo_si_vale(tmp_path, monkeypatch):
    """Con los mismos datos no se rehace; con el .bin alterado o una parada movida, sí; sin
    extracto de OSM se borra (el router no debe usar un grafo caducado)."""
    for d in ("gtfs/unificado", "crudo/osm"):
        (tmp_path / d).mkdir(parents=True)
    pbf = tmp_path / "crudo" / "osm" / "2026-12-01.osm.pbf"
    pbf.write_bytes(b"extracto")
    config = copy.deepcopy(cargar_config())
    config["rutas"].update(gtfs=str(tmp_path / "gtfs"), crudo=str(tmp_path / "crudo"))
    config["osm"]["peatonal"].update(enlaces="", caminos="")
    veces = []

    def grafo(config, pbf, paradas, enlaces, antes_de_enganchar=None):
        """Doble de grafo_con_paradas(): 1 calle de 300 m con las paradas enganchadas."""
        veces.append(sorted(paradas))
        G = _grafo([("a", "b", [(0, 0), (300, 0)], "residential")])
        antes_de_enganchar(G)
        return G, enganchar_pie(G, {s: A_XY(*ll) for s, ll in paradas.items()}, "P:", 30, 15), A_XY, A_LATLON, None

    def paradas(dx: float) -> None:
        """Escribe stops.txt con S1 y S2 (esta, a dx metros del principio de la calle)."""
        filas = [f"{s},{la:.7f},{lo:.7f}" for s, (la, lo) in (("S1", A_LATLON(X0 + 50, Y0 + 5)), ("S2", A_LATLON(X0 + dx, Y0 + 5)))]
        (tmp_path / "gtfs" / "unificado" / "stops.txt").write_text("stop_id,stop_lat,stop_lon\n" + "\n".join(filas), encoding="utf-8")

    monkeypatch.setattr("pipeline.trasbordos_peatonales.grafo_con_paradas", grafo)
    ruta = tmp_path / "gtfs" / "peatonal.bin"
    paradas(200)
    assert generar(config)["de_cache"] is False
    bueno = ruta.read_bytes()
    assert sorted(P.leer(bueno).paradas) == ["S1", "S2"]
    assert generar(config)["de_cache"] is True and len(veces) == 1
    ruta.write_bytes(bueno[:-1] + bytes([bueno[-1] ^ 1]))
    assert generar(config)["de_cache"] is False and ruta.read_bytes() == bueno
    paradas(250)
    assert generar(config)["de_cache"] is False and ruta.read_bytes() != bueno and len(veces) == 3
    pbf.unlink()
    assert generar(config) is None and not ruta.exists() and not ruta.with_suffix(".json").exists()


# ------------------------------------------------ guaguas sustituibles con destino en un punto
# Los mismos casos, en app/tests/sustituible.test.mjs. De A a un punto entre C y D: la L1 deja en C a
# las 8:10 y la L2 va de C a D (el punto queda algo más cerca de D).

PUNTO_CD = (28.1001, -15.3745)
T_C = 8 * 3600 + 600


def _red_grafo(sin_nodo: tuple[str, ...] = (), conocidos: dict | None = None):
    """Red sintética nueva con su grafo peatonal.

    Parámetros:
        sin_nodo: paradas que no están en el grafo (su acceso va en línea recta).
        conocidos: caminos conocidos entre paradas, (de, a) -> segundos.
    """
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3, radio_acceso_m=2000,
                     trasbordos_osm=conocidos or {})
    red.peatonal = P.leer(grafo_sintetico(red))
    red.peatonal_nodo = P.nodos_de_paradas(red.peatonal, red.stop_ids)
    for s in sin_nodo:
        red.peatonal_nodo[red.stop_ids.index(s)] = -1
    return red


def _sustituible(red, llega_d: int, punto=PUNTO_CD, destino=None, max_tramo: int = 1200, **params) -> str | None:
    """guagua_sustituible() de la ruta A -L1-> C -L2-> D y andando hasta el punto.

    Parámetros:
        red: de _red_grafo().
        llega_d: hora a la que la L2 llega a D (s).
        punto: destino (lat, lon).
        destino: lugar de destino en vez del punto (la ruta acaba en D, sin andar).
        max_tramo: máximo andando del usuario (s).
        params: campos de Parametros que cambian (sust_*).
    """
    p = replace(_params_sinteticos(), **params)
    A, C, D = (red.stop_ids.index(s) for s in "ACD")
    tramos = [Tramo("guagua", A, C, 8 * 3600, T_C, linea=0, viaje=0), Tramo("guagua", C, D, T_C, llega_d, linea=1, viaje=1)]
    if destino is None:
        destino = lugar_de_coordenadas(red, *punto, "punto", p)
        tramos.append(Tramo("andar", D, -1, llega_d, llega_d + dict(destino.lejos)[D]))
    return guagua_sustituible(red, lugar_de_paradas(red, [A], "A"), destino, Itinerario(tramos), p, max_tramo)


def _andando(red, punto=PUNTO_CD) -> tuple[int, int]:
    """Segundos andando desde C y desde D hasta el punto.

    Parámetros:
        red: de _red_grafo().
        punto: (lat, lon).
    """
    lejos = dict(lugar_de_coordenadas(red, *punto, "punto", _params_sinteticos()).lejos)
    return lejos[red.stop_ids.index("C")], lejos[red.stop_ids.index("D")]


def test_ultima_guagua_a_un_punto_se_sustituye_por_el_grafo():
    """La L2 sobra: desde C se llega andando antes y con menos de 3 min más de andar."""
    red = _red_grafo()
    de_c, de_d = _andando(red)
    assert 0 < de_c - de_d <= 180
    assert _sustituible(red, T_C + 600).startswith("la L2 sobra: en su lugar se llega andando 8 min, ")
    # En una consulta completa: la L1 y andar sale, y la L1 + L2 queda como sustituible
    p, o = _params_sinteticos(), lugar_de_paradas(red, [red.stop_ids.index("A")], "A")
    plan = planificar(red, o, lugar_de_coordenadas(red, *PUNTO_CD, "punto", p), date(2026, 11, 24), 8 * 3600 - 300, p, Opciones())
    lineas = [[red.linea_nombres[t.linea] for t in it.guaguas] for it in plan.itinerarios]
    assert ["L1"] in lineas and ["L1", "L2"] not in lineas
    assert "sustituible" in {d.motivo for d in plan.descartadas if len(d.itinerario.guaguas) == 2}


def test_ultima_guagua_a_un_punto_no_se_sustituye_fuera_de_los_limites():
    """Cada límite, en su último segundo: llegar 2 min más tarde, 3 min más de andar y el máximo andando
    (el de la regla y el del usuario)."""
    red = _red_grafo()
    lejos = (28.1001, -15.3740)   # más cerca de D: desde C se anda más
    de_c, de_d = _andando(red, lejos)
    justo = T_C + de_c - de_d - 120   # la L2 llega 2 min antes que andando
    assert justo >= T_C
    assert _sustituible(red, justo, lejos) and _sustituible(red, justo - 1, lejos) is None
    assert _sustituible(red, T_C + 600, lejos, sust_extra_s=de_c - de_d)
    assert _sustituible(red, T_C + 600, lejos, sust_extra_s=de_c - de_d - 1) is None
    assert _sustituible(red, T_C + 600, (28.1001, -15.3710)) is None   # con los 3 min de verdad: junto a D
    assert _sustituible(red, T_C + 600, lejos, max_tramo=de_c) and _sustituible(red, T_C + 600, lejos, max_tramo=de_c - 1) is None
    assert _sustituible(red, T_C + 600, lejos, sust_max_s=de_c - 1) is None


def test_ultima_guagua_a_un_punto_la_linea_recta_no_cuenta():
    """Con C fuera del grafo, su acceso es la recta x factor: no sirve para descartar. Tampoco pasando
    por la parada de bajada, aunque haya un camino conocido de C a D: el router no ofrece esa ruta."""
    red = _red_grafo(sin_nodo=("C",))
    destino = lugar_de_coordenadas(red, *PUNTO_CD, "punto", _params_sinteticos())
    C, D = red.stop_ids.index("C"), red.stop_ids.index("D")
    assert C in dict(destino.lejos) and C not in accesos_reales(red, destino) and D in accesos_reales(red, destino)
    assert _sustituible(red, T_C + 600) is None
    red = _red_grafo(sin_nodo=("C",), conocidos={("C", "D"): 170, ("D", "C"): 170})
    assert _sustituible(red, T_C + 600) is None
    # Sin grafo peatonal, todo es recta
    red.peatonal = None
    assert _sustituible(red, T_C + 600) is None


def test_ultima_guagua_a_una_parada_igual_que_antes():
    """Con destino en una parada solo cuentan los caminos conocidos entre paradas, no el grafo."""
    red = _red_grafo()
    d = lugar_de_paradas(red, [red.stop_ids.index("D")], "D")
    assert accesos_reales(red, d) == {} and _sustituible(red, T_C + 3000, destino=d) is None
    red = _red_grafo(conocidos={("C", "D"): 170, ("D", "C"): 170})
    d = lugar_de_paradas(red, [red.stop_ids.index("D")], "D")
    assert _sustituible(red, T_C + 600, destino=d) == "la L2 sobra: en su lugar se llega andando 3 min, 7 min antes y 3 min más de andar"


def test_primera_guagua_desde_un_punto_no_se_evalua():
    """Con el origen en un punto, su primera guagua no se sustituye aunque el camino por el grafo sea corto."""
    red, p = _red_grafo(), _params_sinteticos()
    o = lugar_de_coordenadas(red, 28.1001, -15.3805, "junto a C", p)
    A, C, D = (red.stop_ids.index(s) for s in "ACD")
    it = Itinerario([Tramo("guagua", A, C, 8 * 3600, T_C, linea=0, viaje=0), Tramo("guagua", C, D, T_C, T_C + 600, linea=1, viaje=1)])
    assert C in accesos_reales(red, o)
    assert guagua_sustituible(red, o, lugar_de_paradas(red, [D], "D"), it, p, 1200) is None
