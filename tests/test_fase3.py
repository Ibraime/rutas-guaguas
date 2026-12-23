"""Tests de la fase 3: redes OSM, trazados por carretera, distancia por shape y trasbordos a pie.

Sin red: el extracto OSM es un .osm sintético (tests/datos/osm/mini.osm) y la descarga se
prueba con una sesión HTTP falsa.
"""

from __future__ import annotations

import csv
import hashlib
import math
from pathlib import Path

import networkx as nx
import pytest
from shapely.geometry import LineString

from pipeline.osm_red import (
    anadir_enlaces, camino, clase_pie, conectar_pasos, enganchar_pie, es_via_guagua, leer_pasos, es_via_pie, insertar_pie, insertar_puntos, normalizar_geometrias, sentido_guagua,
)
from pipeline.raptor_ref.geo import haversine_m
from pipeline.trazados import (
    Tramo, codificar_polilinea, decodificar_polilinea, distancias_en_shape, evaluar_tramo, longitud_m,
)

DATOS_OSM = Path(__file__).parent / "datos" / "osm"
RED_DIR = Path(__file__).parent / "datos" / "red_sintetica"


# ------------------------------------------------------------------ filtros


@pytest.mark.parametrize("tags, esperado", [
    ({"highway": "residential"}, True),
    ({"highway": "motorway"}, True),
    ({"highway": "busway"}, True),
    ({"highway": "footway"}, False),
    ({"highway": "track"}, False),
    ({"highway": "pedestrian"}, False),
    ({"highway": "pedestrian", "bus": "yes"}, True),
    ({"highway": "service", "service": "parking_aisle"}, False),
    ({"highway": "service"}, True),
    ({"highway": "residential", "access": "private"}, False),
    ({"highway": "residential", "access": "no", "bus": "designated"}, True),
    ({"highway": "residential", "motor_vehicle": "no", "psv": "yes"}, True),
    ({"highway": "residential", "area": "yes"}, False),
])
def test_es_via_guagua(tags, esperado):
    """Solo vías por las que puede circular una guagua."""
    assert es_via_guagua(tags) is esperado


@pytest.mark.parametrize("tags, esperado", [
    ({"highway": "residential", "oneway": "yes"}, "yes"),
    ({"highway": "residential", "oneway": "-1"}, "-1"),
    ({"highway": "residential"}, "no"),
    ({"highway": "residential", "oneway": "yes", "oneway:bus": "no"}, "no"),
    ({"highway": "residential", "oneway": "yes", "busway:left": "opposite_lane"}, "no"),
    ({"highway": "primary", "junction": "roundabout"}, "yes"),
    ({"highway": "motorway"}, "yes"),
    ({"highway": "motorway", "oneway": "no"}, "no"),
])
def test_sentido_guagua(tags, esperado):
    """Sentido único con las excepciones para guaguas y los implícitos de OSM."""
    assert sentido_guagua(tags) == esperado


@pytest.mark.parametrize("tags, esperado", [
    ({"highway": "footway"}, True),
    ({"highway": "steps"}, True),
    ({"highway": "residential"}, True),
    ({"highway": "motorway"}, False),
    ({"highway": "trunk"}, False),
    ({"highway": "trunk", "sidewalk": "both"}, True),
    ({"highway": "trunk", "sidewalk": "separate"}, False),
    ({"highway": "cycleway"}, False),
    ({"highway": "cycleway", "foot": "designated"}, True),
    ({"highway": "footway", "foot": "no"}, False),
    ({"highway": "service", "access": "private"}, False),
    ({"highway": "service", "access": "private", "foot": "yes"}, True),
])
def test_es_via_pie(tags, esperado):
    """Vías transitables a pie."""
    assert es_via_pie(tags) is esperado


# ------------------------------------------------------------------ polilíneas


def test_polilinea_ejemplo_de_google():
    """El ejemplo de la documentación del formato (precisión 5)."""
    puntos = [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]
    assert codificar_polilinea(puntos, 5) == "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
    assert decodificar_polilinea("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5) == puntos


def test_polilinea_ida_y_vuelta_precision_6():
    """Codificar y decodificar conserva los puntos a 1e-6."""
    puntos = [(28.123456, -15.432101), (28.123401, -15.4321), (27.9, -15.7)]
    assert decodificar_polilinea(codificar_polilinea(puntos)) == puntos


# ------------------------------------------------------------------ Municipales: distancia por shape


def _shape_en_l():
    """Shape en L: 1 km hacia el este y 1 km hacia el norte (aprox.), con puntos cada ~100 m."""
    este = [(28.1, -15.4 + i * 0.001) for i in range(11)]
    norte = [(28.1 + i * 0.0009, -15.39) for i in range(1, 11)]
    return este + norte


def test_distancias_en_shape_mide_por_el_recorrido():
    """2 paradas en los extremos de la L: la distancia es la suma de los 2 brazos, no la diagonal."""
    shape = _shape_en_l()
    pos = distancias_en_shape(shape, [shape[0], shape[-1]], 60)
    assert pos[0] == pytest.approx(0, abs=1)
    assert pos[1] == pytest.approx(longitud_m(shape), rel=0.01)
    assert pos[1] > 1.3 * haversine_m(*shape[0], *shape[-1])


def test_distancias_en_shape_ida_y_vuelta_por_la_misma_calle():
    """Bucle: sale de A, llega a B y vuelve a A. La 3ª parada (en A) va al final, no al principio."""
    ida = [(28.1, -15.4 + i * 0.001) for i in range(11)]
    shape = ida + ida[-2::-1]
    pos = distancias_en_shape(shape, [ida[0], ida[-1], ida[0]], 60)
    largo = longitud_m(ida)
    assert pos == [pytest.approx(0, abs=1), pytest.approx(largo, rel=0.01), pytest.approx(2 * largo, rel=0.01)]


def test_distancias_en_shape_parada_lejos_es_none():
    """Una parada a más de max_dist del shape no se proyecta (y no hace avanzar)."""
    shape = _shape_en_l()
    pos = distancias_en_shape(shape, [shape[0], (28.2, -15.6), shape[10]], 60)
    assert pos[1] is None
    assert pos[2] == pytest.approx(longitud_m(shape[:11]), rel=0.01)


# ------------------------------------------------------------------ grafo: cortes y caminos


def _grafo_cuadrado() -> nx.MultiDiGraph:
    """Cuadrado de 100 m en metros: 0-1 y 1-2 de doble sentido; 2->3 sentido único; 3-0 doble.

        3 ---- 2
        |      ^ (solo hacia arriba)
        0 ---- 1
    """
    G = nx.MultiDiGraph()
    for n, (x, y) in {0: (0, 0), 1: (100, 0), 2: (100, 100), 3: (0, 100)}.items():
        G.add_node(n, x=x, y=y)
    for a, b, doble in ((0, 1, True), (1, 2, False), (2, 3, True), (3, 0, True)):
        G.add_edge(a, b, length=100.0)
        if doble:
            G.add_edge(b, a, length=100.0)
    normalizar_geometrias(G)
    return G


def test_insertar_puntos_corta_las_dos_aristas_gemelas():
    """Un punto en una calle de doble sentido crea un nodo que sirve en los 2 sentidos."""
    G = _grafo_cuadrado()
    nodos = insertar_puntos(G, {"A": (30, 5)}, "P:")
    n, dist = nodos["A"]
    assert dist == pytest.approx(5)
    assert G.has_edge(0, n) and G.has_edge(n, 1) and G.has_edge(1, n) and G.has_edge(n, 0)
    assert not G.has_edge(0, 1) and not G.has_edge(1, 0)
    assert G[0][n][0]["length"] == pytest.approx(30) and G[n][1][0]["length"] == pytest.approx(70)
    assert list(G[n][0][0]["geometry"].coords) == [(30, 0), (0, 0)]


def test_varios_puntos_en_la_misma_arista_se_encadenan():
    """2 puntos en la misma arista quedan en orden y la longitud total se conserva."""
    G = _grafo_cuadrado()
    nodos = insertar_puntos(G, {"B": (80, 0), "A": (20, 0)}, "P:")
    a, b = nodos["A"][0], nodos["B"][0]
    largo, coords = camino(G, a, b)
    assert largo == pytest.approx(60)
    assert coords[0] == (20, 0) and coords[-1] == (80, 0)
    assert nx.shortest_path_length(G, 0, 1, weight="length") == pytest.approx(100)


def test_geometria_al_reves_se_endereza():
    """Una arista con la geometría dibujada de v a u se da la vuelta: el camino que la usa no salta
    al otro extremo y vuelve."""
    G = nx.MultiDiGraph()
    for n, x in ((0, 0), (1, 100), (2, 200)):
        G.add_node(n, x=x, y=0)
    G.add_edge(0, 1, length=110.0, geometry=LineString([(100, 0), (60, 20), (0, 0)]))
    G.add_edge(1, 2, length=100.0)
    normalizar_geometrias(G)
    assert camino(G, 0, 2) == (210.0, [(0, 0), (60, 20), (100, 0), (200, 0)])


def test_camino_respeta_sentido_unico():
    """De 2 a 1 no se puede bajar por la calle de sentido único: hay que dar la vuelta (300 m)."""
    G = _grafo_cuadrado()
    nodos = insertar_puntos(G, {"S": (100, 90), "T": (100, 10)}, "P:")
    assert camino(G, nodos["T"][0], nodos["S"][0])[0] == pytest.approx(80)
    largo, coords = camino(G, nodos["S"][0], nodos["T"][0])
    assert largo == pytest.approx(10 + 100 + 100 + 100 + 10)
    assert coords[0] == (100, 90) and coords[-1] == (100, 10)


def _grafo_pie(vias: list[tuple[int, int, list[tuple[float, float]], object]]) -> nx.MultiDiGraph:
    """Red a pie sintética en metros: cada vía (u, v, geometría, highway) en los 2 sentidos.

    Parámetros:
        vias: (nodo u, nodo v, puntos de u a v, highway).
    """
    G = nx.MultiDiGraph()
    for u, v, pts, hw in vias:
        G.add_node(u, x=pts[0][0], y=pts[0][1])
        G.add_node(v, x=pts[-1][0], y=pts[-1][1])
        g = LineString(pts)
        G.add_edge(u, v, length=g.length, geometry=g, highway=hw)
        G.add_edge(v, u, length=g.length, geometry=LineString(pts[::-1]), highway=hw)
    return G


def test_clase_pie_calles_antes_que_track_y_red_principal():
    assert clase_pie("residential") == clase_pie("footway") == clase_pie("secondary") == 0
    assert clase_pie("track") == clase_pie("path") == 1
    assert clase_pie("trunk") == clase_pie("motorway_link") == 2
    # Arista que junta varias vías: cuenta la peor (no se sabe en qué trozo cae la parada)
    assert clase_pie(["path", "footway"]) == 1
    assert clase_pie(["residential", "trunk"]) == 2
    assert clase_pie(None) == 0


def test_enganche_106011_acera_antes_que_track_sin_salida():
    """Caso 106011 -> 118162 (40 m en recta, 849 m de camino): la parada estaba a 0,4 m de un
    track que solo se une a la red por su otro extremo, y a 1,8 m de la acera."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (60, 0)], "footway"),
        (1, 3, [(60, 0), (300, 2.8)], "footway"),
        (3, 4, [(300, 2.8), (5, 2.8), (5, 200)], ["track", "path"]),   # sin salida por 4
    ])
    parada, gemela = (10, 2.4), (40, -1.0)
    # Antes (la arista más cercana): ida y vuelta por el track
    H = G.copy()
    viejo = insertar_puntos(H, {"a": parada, "b": gemela}, "P:")
    assert camino(H, viejo["a"][0], viejo["b"][0])[0] > 500
    # Ahora: la acera (clase 0) gana al track (clase 1) aunque esté más lejos
    nuevo = insertar_pie(G, {"a": parada, "b": gemela}, "P:", 30)
    assert nuevo["a"][1] == pytest.approx(2.4)
    assert camino(G, nuevo["a"][0], nuevo["b"][0])[0] == pytest.approx(30)


def test_enganche_305121_calle_antes_que_sendero():
    """Caso 305121 -> 305122 (7 m en recta, 1121 m de camino): 305122 estaba a 0,3 m de una
    arista que junta sendero y acera y que se une a la calle muy lejos; la calle, a 3,2 m."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (100, 0)], "unclassified"),
        (2, 3, [(60, 3.5), (20, 3.5), (20, 500)], ["path", "footway"]),  # sin salida por 2
        (3, 0, [(20, 500), (0, 500), (0, 0)], "footway"),
    ])
    H = G.copy()
    viejo = insertar_puntos(H, {"a": (40, 3.2), "b": (40, -4)}, "P:")
    assert camino(H, viejo["a"][0], viejo["b"][0])[0] > 1000
    nuevo = insertar_pie(G, {"a": (40, 3.2), "b": (40, -4)}, "P:", 30)
    assert camino(G, nuevo["a"][0], nuevo["b"][0])[0] == pytest.approx(0, abs=0.01)


def test_enganche_solo_al_componente_principal_y_fuera_del_radio_la_mas_cercana():
    G = _grafo_pie([
        (0, 1, [(0, 0), (100, 0)], "residential"),
        (1, 2, [(100, 0), (100, 100)], "residential"),
        (5, 6, [(0, 10), (100, 10)], "footway"),     # trozo aislado, más cerca de la parada
        (7, 8, [(0, 25), (100, 25)], "trunk"),       # red principal: solo si no hay otra
    ])
    G.add_edge(8, 2, length=1.0, geometry=LineString([(100, 25), (100, 100)]), highway="trunk")
    G.add_edge(2, 8, length=1.0, geometry=LineString([(100, 100), (100, 25)]), highway="trunk")
    n = insertar_pie(G, {"a": (50, 9), "b": (50, 40)}, "P:", 30)
    assert n["a"][1] == pytest.approx(9)       # la calle, no el trozo aislado a 1 m
    # A 15 m de la autovía y a 40 m de la calle: en el radio solo está la autovía
    assert n["b"][1] == pytest.approx(15)


def test_sin_camino_devuelve_none():
    """Nodos sin conexión: None."""
    G = _grafo_cuadrado()
    G.add_node(9, x=500, y=500)
    assert camino(G, 0, 9) is None


# ------------------------------------------------------------------ regla de las 3 veces


def test_evaluar_tramo_regla_de_3_veces_y_sin_camino():
    """> 3 x línea recta o sin camino: línea recta y marcado; parada lejos: solo marcado."""
    ok = Tramo("1", "2", 1000, 1200, [(28.1, -15.4), (28.11, -15.4)])
    evaluar_tramo(ok, 3.0, 80)
    assert not ok.usa_recta and ok.motivo == "" and ok.distancia_tiempo(1.2) == 1200

    largo = Tramo("1", "2", 1000, 3100, [(28.1, -15.4), (28.11, -15.4)])
    evaluar_tramo(largo, 3.0, 80)
    assert largo.usa_recta and "3.1 x" in largo.motivo
    assert largo.distancia_tiempo(1.2) == pytest.approx(1200)
    assert largo.geometria((1, 2), (3, 4)) == [(1, 2), (3, 4)]

    nada = Tramo("1", "2", 1000, None, [])
    evaluar_tramo(nada, 3.0, 80)
    assert nada.usa_recta and nada.motivo == "sin camino por carretera"

    lejos = Tramo("1", "2", 1000, 1100, [(28.1, -15.4)], dist_via_desde_m=120)
    evaluar_tramo(lejos, 3.0, 80)
    assert not lejos.usa_recta and "a 120 m de una vía" in lejos.motivo

    anden = Tramo("1", "2", 0, 0.5, [(28.1, -15.4), (28.1, -15.4)])
    evaluar_tramo(anden, 3.0, 80)
    assert not anden.usa_recta  # paradas en el mismo punto: sin cociente infinito


# ------------------------------------------------------------------ extracción y osmnx (sin red)


@pytest.fixture(scope="module")
def redes_mini(tmp_path_factory):
    """Extrae las 2 redes del .osm sintético y las carga con osmnx."""
    from pipeline.osm_red import cargar_grafo, extraer_redes

    d = tmp_path_factory.mktemp("osm")
    r = extraer_redes(DATOS_OSM / "mini.osm", [28.09, -15.41, 28.11, -15.39], d / "g.osm", d / "p.osm")
    return r, cargar_grafo(d / "g.osm", False, "EPSG:32628"), cargar_grafo(d / "p.osm", True, "EPSG:32628")


def test_extraer_redes_filtra_por_red(redes_mini):
    """Guaguas: sin la peatonal ni el pasillo de aparcamiento (5 vías). A pie: las 7."""
    r, _, _ = redes_mini
    assert r.vias_guagua == 5   # 101, 102, 103, 104 y 107 (parcialmente fuera del recorte)
    assert r.vias_pie == 7


def test_caminos_en_la_red_mini(redes_mini):
    """Por carretera hay que rodear (sentido único y sin la peatonal); a pie se cruza por ella."""
    from pipeline.trazados import proyector

    _, G, P = redes_mini
    a_xy, _ = proyector("EPSG:32628")
    puntos = {"S2": a_xy(28.09995, -15.3990), "S5": a_xy(28.10105, -15.3990)}
    ng = insertar_puntos(G, dict(puntos), "P:")
    npie = insertar_puntos(P, dict(puntos), "P:")
    recta = haversine_m(28.09995, -15.3990, 28.10105, -15.3990)
    por_carretera = camino(G, ng["S2"][0], ng["S5"][0])[0]
    a_pie = camino(P, npie["S2"][0], npie["S5"][0])[0]
    assert a_pie == pytest.approx(111, abs=3)
    assert por_carretera == pytest.approx(98 + 111 + 98, rel=0.05)  # rodeo por el este o el oeste
    assert por_carretera > 2.5 * recta
    # Bajar por el este (3 <- 4) está prohibido: de arriba a la derecha a abajo a la derecha se rodea
    esq = insertar_puntos(G, {"arriba": a_xy(28.10105, -15.3982), "abajo": a_xy(28.09995, -15.3982)}, "Q:")
    assert camino(G, esq["arriba"][0], esq["abajo"][0])[0] > 3 * 100


# ------------------------------------------------------------------ router y CSV de trasbordos


def test_router_usa_segundos_de_osm():
    """Con trasbordos_osm, el par P-Q usa esos segundos; el resto, línea recta x factor."""
    from pipeline.raptor_ref.datos import cargar_red

    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, trasbordos_osm={("P", "Q"): 999})

    def seg(a, b):
        i, j = red.stop_ids.index(a), red.stop_ids.index(b)
        for e in range(red.transb_ini[i], red.transb_ini[i] + red.transb_n[i]):
            if red.transb_destino[e] == j:
                return red.transb_seg[e]
    assert seg("P", "Q") == 999
    assert seg("Q", "P") == 306 and seg("M1", "M3") == 204
    # Par sintético con camino real de más de corte_m (None): sin trasbordo a pie, nunca la recta
    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, trasbordos_osm={("P", "Q"): None})
    assert seg("P", "Q") is None and seg("Q", "P") == 306


def test_leer_trasbordos_y_pares_cercanos(tmp_path):
    """El CSV se lee como (desde, hasta) -> segundos; los pares cercanos son no ordenados."""
    from pipeline.trasbordos_peatonales import COLUMNAS, leer_trasbordos, pares_cercanos

    ruta = tmp_path / "t.csv"
    with open(ruta, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNAS)
        w.writeheader()
        w.writerow({"desde": "MUN:1", "hasta": "OTR:2", "recta_m": "100", "metros": "150", "segundos": "120",
                    "fuente": "osm", "polilinea": codificar_polilinea([(28.1, -15.4), (28.101, -15.4)])})
        w.writerow({"desde": "MUN:3", "hasta": "OTR:4", "recta_m": "30", "metros": "39", "segundos": "32",
                    "fuente": "virtual", "polilinea": codificar_polilinea([(28.1, -15.4), (28.1003, -15.4)])})
        w.writerow({"desde": "MUN:5", "hasta": "OTR:6", "recta_m": "30", "metros": "39", "segundos": "32",
                    "fuente": "recta", "polilinea": ""})
        w.writerow({"desde": "MUN:7", "hasta": "OTR:8", "recta_m": "640", "metros": "", "segundos": "",
                    "fuente": "lejos", "polilinea": ""})
    # La recta, no; lejos (camino real de más de 3 km), con None: sin trasbordo
    assert leer_trasbordos(ruta) == {("MUN:1", "OTR:2"): 120, ("MUN:3", "OTR:4"): 32, ("MUN:7", "OTR:8"): None}
    assert leer_trasbordos(tmp_path / "no_existe.csv") == {}
    paradas = {"A": (28.1, -15.4), "B": (28.1, -15.397), "C": (28.2, -15.4)}
    pares = pares_cercanos(paradas, 500)
    assert [(a, b) for a, b, _ in pares] == [("A", "B")]
    assert pares[0][2] == pytest.approx(294, abs=2)


# ------------------------------------------------------------------ descarga (sesión falsa)


class _Respuesta:
    """Respuesta HTTP mínima para los tests."""

    def __init__(self, url: str, contenido: bytes, estado: int = 200, location: str | None = None):
        """Parámetros: url final, contenido, código HTTP y cabecera Location (redirecciones)."""
        self.url, self.content, self.text = url, contenido, contenido.decode("latin-1")
        self.status_code, self.headers = estado, ({"Location": location} if location else {})

    def close(self):
        """Nada que cerrar."""

    def raise_for_status(self):
        """Nunca falla."""

    def iter_content(self, n):
        """Devuelve el contenido en trozos de n bytes.

        Parámetros:
            n: tamaño de trozo.
        """
        return (self.content[i:i + n] for i in range(0, len(self.content), n))

    def __enter__(self):
        """Contexto."""
        return self

    def __exit__(self, *a):
        """Contexto."""


class _Sesion:
    """Sesión falsa: devuelve el .md5 y el fichero indicados y cuenta las descargas."""

    def __init__(self, md5: str, datos: bytes, redirige_a: str | None = None,
                 saltos: dict[str, tuple[int, str]] | None = None):
        """Parámetros: md5 publicado, datos del fichero, URL final opcional (redirección que la
        sesión sigue sola) y saltos {url: (código, Location)} que devuelve como redirección."""
        self.headers, self.md5, self.datos, self.redirige_a, self.descargas = {}, md5, datos, redirige_a, 0
        self.saltos, self.pedidas = saltos or {}, []

    def get(self, url, **kw):
        """Simula GET.

        Parámetros:
            url: URL pedida.
            kw: ignorados.
        """
        self.pedidas.append(url)
        if url in self.saltos:
            codigo, destino = self.saltos[url]
            return _Respuesta(url, b"", codigo, destino)
        final = self.redirige_a or url
        if url.endswith(".md5"):
            return _Respuesta(final, f"{self.md5}  fichero.osm.pbf\n".encode())
        self.descargas += 1
        return _Respuesta(final, self.datos)


def _config_osm(tmp_path):
    """Configuración mínima para descargar_osm con carpetas temporales.

    Parámetros:
        tmp_path: carpeta temporal.
    """
    return {"proyecto": {"user_agent": "test"}, "rutas": {"crudo": str(tmp_path)},
            "osm": {"url": "https://download.geofabrik.de/x/canary-islands-latest.osm.pbf",
                    "url_md5": "https://download.geofabrik.de/x/canary-islands-latest.osm.pbf.md5",
                    "host_permitido": "download.geofabrik.de", "timeout_s": 5, "tamano_maximo_mb": 1}}


def test_descargar_osm_verifica_md5_y_no_repite(tmp_path):
    """Descarga y verifica; con el mismo MD5 publicado, no vuelve a descargar."""
    from pipeline.descargar_osm import actualizar_osm

    datos = b"pbf de prueba"
    md5 = hashlib.md5(datos).hexdigest()
    s = _Sesion(md5, datos)
    r = actualizar_osm(_config_osm(tmp_path), s)
    assert r.descargado and r.ruta.read_bytes() == datos and r.ruta.name.endswith("_canary-islands.osm.pbf")
    r2 = actualizar_osm(_config_osm(tmp_path), s)
    assert not r2.descargado and s.descargas == 1


def test_descargar_osm_rechaza_md5_distinto_y_redireccion_ajena(tmp_path):
    """MD5 que no coincide: error y sin fichero. Redirección a otro host: error."""
    from pipeline.descargar_osm import ErrorOsm, actualizar_osm

    with pytest.raises(ErrorOsm, match="MD5"):
        actualizar_osm(_config_osm(tmp_path), _Sesion("0" * 32, b"otra cosa"))
    assert not list((tmp_path / "osm").glob("*.pbf*"))
    with pytest.raises(ErrorOsm, match="Redirección"):
        actualizar_osm(_config_osm(tmp_path), _Sesion("0" * 32, b"x", redirige_a="https://malo.example/x"))


def test_descargar_osm_redireccion_http_del_mismo_host_va_por_https(tmp_path):
    """Como Geofabrik: "latest" redirige (307) a http:// del fichero con fecha; se pide por https://."""
    from pipeline.descargar_osm import actualizar_osm

    datos = b"pbf con fecha"
    co = _config_osm(tmp_path)["osm"]
    con_fecha = "download.geofabrik.de/x/canary-islands-261204.osm.pbf"
    s = _Sesion(hashlib.md5(datos).hexdigest(), datos, saltos={co["url"]: (307, f"http://{con_fecha}")})
    r = actualizar_osm(_config_osm(tmp_path), s)
    assert r.descargado and r.ruta.read_bytes() == datos
    assert s.pedidas[-1] == f"https://{con_fecha}"
    assert not any(u.startswith("http:") for u in s.pedidas)


def test_descargar_osm_rechaza_http_ajeno_y_bucles(tmp_path):
    """Redirección a http:// de otro host o en bucle: error, sin pedir nada fuera."""
    from pipeline.descargar_osm import ErrorOsm, actualizar_osm

    co = _config_osm(tmp_path)["osm"]
    s = _Sesion("0" * 32, b"x", saltos={co["url_md5"]: (301, "http://malo.example/x.md5")})
    with pytest.raises(ErrorOsm, match="Redirección"):
        actualizar_osm(_config_osm(tmp_path), s)
    assert s.pedidas == [co["url_md5"]]
    with pytest.raises(ErrorOsm, match="Demasiadas"):
        actualizar_osm(_config_osm(tmp_path), _Sesion("0" * 32, b"x", saltos={co["url_md5"]: (302, co["url_md5"])}))


# ------------------------------------------------------------------ tramos aceptados a mano


def test_tramo_aceptado_se_usa_por_carretera_y_no_aceptado_se_marca(tmp_path):
    """Con factor 5: el tramo de la lista (6 x) va por carretera sin marcar; otro igual que no
    está en la lista sigue en línea recta y marcado. Se prueba desde config.toml (lista de
    pares) hasta ResultadoTramos.marcados, que es lo que pinta revisar_emparejamientos.html.
    No carga ningún grafo: la caché ya tiene los 2 caminos."""
    from pipeline.trazados import calcular_tramos, clave_par, firma_osm, guardar_cache

    pbf = tmp_path / "x.osm.pbf"
    pbf.write_bytes(b"falso")
    pbf.with_name(pbf.name + ".md5").write_text("0" * 32, encoding="utf-8")
    paradas = {"1": (28.10, -15.40), "2": (28.10, -15.39), "3": (28.20, -15.40), "4": (28.20, -15.39)}
    recta = haversine_m(*paradas["1"], *paradas["2"])  # ~981 m; 3-4 casi igual
    camino_largo = {"va": [5.0], "vb": [5.0], "c": {"0,0": {
        "m": round(6 * recta, 1), "p": codificar_polilinea([paradas["1"], (28.13, -15.395), paradas["2"]])}}}
    config = {"osm": {"carpeta_trabajo": str(tmp_path / "osm"), "trazados": {
        "factor_maximo": 5.0, "desvio_minimo_m": 500, "dist_parada_via_aviso_m": 80, "simplificar_m": 3,
        "candidatas_max": 1, "radio_candidatas_m": 80, "tramos_aceptados": [["1", "2"]]}}}
    (tmp_path / "osm").mkdir()
    guardar_cache(tmp_path / "osm" / "cache_tramos_guagua.json",
                  firma_osm(pbf, "simplificar=3|candidatas=1|radio=80", "guagua"), {
                      clave_par("1", "2", paradas["1"], paradas["2"]): camino_largo,
                      clave_par("3", "4", paradas["3"], paradas["4"]): camino_largo,
                  })
    rt = calcular_tramos([["1", "2"], ["3", "4"]], paradas, config, pbf)
    assert rt.nuevos == 0
    aceptado, otro = rt.tramos[("1", "2", 0, 0)], rt.tramos[("3", "4", 0, 0)]
    assert not aceptado.usa_recta and aceptado.motivo == ""
    assert aceptado.distancia_tiempo(1.2) == pytest.approx(6 * recta, rel=0.001)
    assert len(aceptado.geometria(paradas["1"], paradas["2"])) == 3
    assert otro.usa_recta and "x la línea recta" in otro.motivo
    assert [(t.desde, t.hasta) for t in rt.marcados] == [("3", "4")]


def test_tramo_aceptado_solo_en_su_sentido_y_sin_camino_sigue_marcado():
    """La lista va por sentido (1->2 no acepta 2->1) y un aceptado sin camino sigue marcado."""
    from pipeline.trazados import leer_aceptados

    aceptados = leer_aceptados({"tramos_aceptados": [["1", "2"]]})
    vuelta = Tramo("2", "1", 1000, 6000, [(28.1, -15.4), (28.11, -15.4)])
    evaluar_tramo(vuelta, 5.0, 80, aceptados)
    assert vuelta.usa_recta and vuelta.motivo
    sin_camino = Tramo("1", "2", 1000, None, [])
    evaluar_tramo(sin_camino, 5.0, 80, aceptados)
    assert sin_camino.usa_recta and "pero no hay camino" in sin_camino.motivo
    with pytest.raises(ValueError, match="no es un par"):
        leer_aceptados({"tramos_aceptados": [["1"]]})


# ------------------------------------------------------------------ fase 3, mejoras de tramos


@pytest.mark.parametrize("tags, esperado", [
    ({"highway": "residential", "access": "no", "bus": "yes"}, True),
    ({"highway": "service", "access": "private", "psv": "designated"}, True),
    ({"highway": "service", "access": "bus"}, True),
    ({"highway": "busway", "access": "no", "bus": "designated"}, True),
    ({"highway": "track", "bus": "yes"}, True),
    ({"highway": "residential", "bus": "no"}, False),
    ({"highway": "residential", "psv": "no"}, False),
    ({"highway": "residential", "psv": "no", "bus": "yes"}, True),
])
def test_es_via_guagua_permisos_de_guaguas(tags, esperado):
    """Permiso expreso para guaguas sobre el acceso general, y prohibición expresa."""
    assert es_via_guagua(tags) is esperado


@pytest.fixture(scope="module")
def red_bus(tmp_path_factory):
    """Red de guaguas del .osm sintético de permisos (mini_bus.osm), proyectada."""
    from pipeline.osm_red import cargar_grafo, extraer_redes

    d = tmp_path_factory.mktemp("osm_bus")
    r = extraer_redes(DATOS_OSM / "mini_bus.osm", [28.09, -15.41, 28.11, -15.39], d / "g.osm", d / "p.osm")
    return r, cargar_grafo(d / "g.osm", False, "EPSG:32628")


def test_red_bus_excluye_vias_sin_permiso(red_bus):
    """Entran 201 (contrasentido), 202 (access=no + bus=yes), 203 y 206; no 204 (access=no) ni 205 (bus=no)."""
    r, _ = red_bus
    assert r.vias_guagua == 4


def test_contrasentido_de_guaguas(red_bus):
    """201 es de sentido único 1 -> 2, pero con oneway:bus=no la guagua va de 2 a 1 directa."""
    from pipeline.trazados import proyector

    _, G = red_bus
    a_xy, _ = proyector("EPSG:32628")
    n = insertar_puntos(G, {"oeste": a_xy(28.1000, -15.3998), "este": a_xy(28.1000, -15.3992)}, "P:")
    recta = haversine_m(28.1, -15.3998, 28.1, -15.3992)
    assert camino(G, n["este"][0], n["oeste"][0])[0] == pytest.approx(recta, rel=0.02)
    assert camino(G, n["oeste"][0], n["este"][0])[0] == pytest.approx(recta, rel=0.02)


def test_via_con_bus_yes_y_access_no(red_bus):
    """De 201 a 202 se pasa por la calle cerrada salvo guaguas, sin rodeo."""
    from pipeline.trazados import proyector

    _, G = red_bus
    a_xy, _ = proyector("EPSG:32628")
    n = insertar_puntos(G, {"a": a_xy(28.1000, -15.3995), "b": a_xy(28.1000, -15.3985)}, "P:")
    recta = haversine_m(28.1, -15.3995, 28.1, -15.3985)
    assert camino(G, n["a"][0], n["b"][0])[0] == pytest.approx(recta, rel=0.02)


def test_elegir_candidatas_es_coherente_en_el_patron():
    """Elegir por separado daría a la parada b la candidata 1 en a->b y la 0 en b->c; la
    programación dinámica elige una sola para b (la que da el total más corto)."""
    from pipeline.trazados import elegir_candidatas

    largo = {("a", "b"): {(0, 0): 100, (0, 1): 10, (1, 0): 100, (1, 1): 100},
             ("b", "c"): {(0, 0): 10, (0, 1): 500, (1, 0): 500, (1, 1): 500}}
    dist_via = {"a": [5, 20], "b": [5, 20], "c": [5, 20]}
    n = {"a": 2, "b": 2, "c": 2}
    assert elegir_candidatas(["a", "b", "c"], n, largo, dist_via) == [0, 0, 0]  # 110 m frente a 510
    # Sin camino en una combinación: se evita aunque las otras sean más largas
    largo2 = {("a", "b"): {(0, 0): None, (0, 1): 900, (1, 0): None, (1, 1): None}}
    assert elegir_candidatas(["a", "b"], n, largo2, dist_via) == [0, 1]


def _config_tramos(tmp_path, candidatas: int) -> dict:
    """Configuración mínima de calcular_tramos para el .osm sintético de candidatas.

    Parámetros:
        tmp_path: carpeta temporal (trabajo y caché).
        candidatas: candidatas_max.
    """
    return {"osm": {"carpeta_trabajo": str(tmp_path / f"osm{candidatas}"), "bbox": [28.09, -15.41, 28.11, -15.38],
                    "crs_metrico": "EPSG:32628",
                    "trazados": {"factor_maximo": 3.0, "desvio_minimo_m": 0, "dist_parada_via_aviso_m": 80,
                                 "simplificar_m": 3, "candidatas_max": candidatas, "radio_candidatas_m": 80,
                                 "tramos_aceptados": []}}}


def test_eleccion_entre_candidatas_evita_la_via_mas_cercana_en_contrasentido(tmp_path):
    """Paradas a 9 m de una autovía que va hacia el oeste y a 36 m de una calle: el patrón va
    hacia el este. Solo con la más cercana hay que dar la vuelta (y se marca); con 3
    candidatas se elige la calle, igual para la parada intermedia en los 2 tramos."""
    from pipeline.trazados import calcular_tramos

    paradas = {"A": (28.10032, -15.3980), "B": (28.10032, -15.3940), "C": (28.10032, -15.3920)}
    patron = [["A", "B", "C"]]
    pbf = DATOS_OSM / "mini_candidatas.osm"

    solo_cercana = calcular_tramos(patron, paradas, _config_tramos(tmp_path, 1), pbf)
    ab = solo_cercana.tramos[solo_cercana.por_patron[0][0]]
    assert ab.carretera_m > 3 * ab.recta_m and ab.usa_recta and ab.motivo

    rt = calcular_tramos(patron, paradas, _config_tramos(tmp_path, 3), pbf)
    k_ab, k_bc = rt.por_patron[0]
    ab, bc = rt.tramos[k_ab], rt.tramos[k_bc]
    assert k_ab[3] == k_bc[2] != 0           # B: la misma candidata (la calle) en los 2 tramos
    assert ab.carretera_m == pytest.approx(ab.recta_m, rel=0.02)
    assert bc.carretera_m == pytest.approx(bc.recta_m, rel=0.02)
    assert ab.dist_via_desde_m == pytest.approx(36, abs=3)
    assert rt.marcados == []


def test_desvio_minimo():
    """La regla del factor solo marca si la carretera supera la recta en más de desvio_minimo_m."""
    corto = Tramo("1", "2", 52, 312, [(28.1, -15.4), (28.1005, -15.4)])   # 6 x, pero solo 260 m más
    evaluar_tramo(corto, 5.0, 80, desvio_minimo_m=500)
    assert not corto.usa_recta and corto.motivo == ""
    largo = Tramo("1", "2", 200, 1200, [(28.1, -15.4), (28.11, -15.4)])   # 6 x y 1000 m más
    evaluar_tramo(largo, 5.0, 80, desvio_minimo_m=500)
    assert largo.usa_recta and "x la línea recta" in largo.motivo
    justo = Tramo("1", "2", 100, 600, [(28.1, -15.4), (28.11, -15.4)])    # 6 x y exactamente 500 m: no
    evaluar_tramo(justo, 5.0, 80, desvio_minimo_m=500)
    assert not justo.usa_recta


def test_rodeo_y_cruce_virtual():
    """Rodeo: casi enfrente y camino largo. Cruce virtual si la recta solo cruza calles pequeñas o
    las 2 paradas están en la misma estación; no si cruza una vía grande o una barrera."""
    from shapely.geometry import LineString, Polygon

    from pipeline.trasbordos_peatonales import decidir_cruce, es_rodeo

    assert es_rodeo(40, 400) and not es_rodeo(40, 150) and not es_rodeo(120, 900) and not es_rodeo(90, 350)
    a, b = (0.0, -15.0), (0.0, 15.0)                      # una a cada lado de la calle y = 0
    calle = lambda tipo: (LineString([(-100, 0), (100, 0)]), f"highway={tipo}")  # noqa: E731
    assert decidir_cruce(a, b, [calle("residential")], []) == ("virtual", "highway=residential")
    assert decidir_cruce(a, b, [calle("primary")], []) == ("excluido", "highway=primary")
    valla = (LineString([(-100, 5), (100, 5)]), "barrier=fence")
    assert decidir_cruce(a, b, [calle("tertiary"), valla], [])[0] == "excluido"
    # Una calle que solo toca el extremo (la parada pintada encima) no cuenta como cruzada
    assert decidir_cruce((0.0, 0.0), (0.0, 30.0), [calle("primary")], []) == ("sin_via", "")
    # Andenes de una estación: virtual aunque no crucen calle; con la estación lejos, no
    estacion = Polygon([(-50, -50), (50, -50), (50, 50), (-50, 50)])
    assert decidir_cruce(a, b, [], [estacion]) == ("virtual", "dentro de una estación")
    assert decidir_cruce((200.0, 0.0), (200.0, 30.0), [], [estacion]) == ("sin_via", "")


def test_enganche_a_varias_aristas_con_su_coste():
    """MUN:387 (Acceso Manuel de Falla): escalera a 8,4 m y calle a 10,8 m. Con las 2 enganchadas,
    cada una con su distancia, se baja por la escalera sin dar la vuelta por la calle."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (200, 0)], "residential"),                    # calle, a 10,8 m de la parada
        (1, 2, [(200, 0), (200, 100), (50, 100)], "residential"),      # la vuelta por la calle
        (3, 2, [(50, 19.2), (50, 100)], ["path", "steps", "footway"]),  # escalera, a 8,4 m
    ])
    n = enganchar_pie(G, {"a": (50, 10.8), "b": (50, 100)}, "P:", 30, 15)
    assert n["a"][1] == pytest.approx(8.4)
    largo = camino(G, n["a"][0], n["b"][0])[0]
    assert largo == pytest.approx(8.4 + 80.8, abs=0.01)   # conexión + escalera; por la calle serían > 300 m


def test_enganche_varias_sin_calzada_grande_y_respaldo():
    """Nunca a la calzada de una primary (sí a su acera); sin candidatas a 15 m, la regla de antes."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (100, 0)], "primary"),
        (2, 3, [(0, 6), (100, 6)], "footway"),        # acera de la primary
        (3, 1, [(100, 6), (100, 0)], "footway"),
        (4, 5, [(0, 60), (100, 60)], "residential"),
        (5, 1, [(100, 60), (100, 0)], "residential"),
    ])
    n = enganchar_pie(G, {"a": (50, 2), "b": (50, 40)}, "P:", 30, 15)
    vecinos = {v for _, v in G.out_edges(n["a"][0])}
    assert len(vecinos) == 1 and n["a"][1] == pytest.approx(4)   # solo la acera, a 4 m
    # "b" está a 20 m de la calle y a 34 de la acera: ninguna a 15 m, regla de insertar_pie (coste 0)
    (_, cand, d), = G.out_edges(n["b"][0], data=True)
    assert n["b"][1] == pytest.approx(20) and d["length"] == 0


def test_enganche_con_aristas_paralelas_iguales():
    """2 vías iguales entre los mismos nodos (p. ej. una calle y su acera dibujadas encima): cada
    una tiene su propia gemela; antes las 2 apuntaban a la misma y al cortar fallaba."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (100, 0)], "residential"),
        (0, 1, [(0, 0), (100, 0)], "footway"),
    ])
    n = enganchar_pie(G, {"a": (30, 3), "b": (70, -3)}, "P:", 30, 15)
    assert len({v for _, v in G.out_edges(n["a"][0])}) == 2   # a las 2 vías
    largo, _ = nx.bidirectional_dijkstra(G, n["a"][0], n["b"][0], weight="length")
    assert largo == pytest.approx(3 + 40 + 3)
    # Cada sentido de cada vía queda cortado una sola vez: no quedan aristas 0-1 sin cortar
    assert not G.has_edge(0, 1) and not G.has_edge(1, 0)


def test_enganche_primary_sin_acera_aunque_haya_otra_calle():
    """Santa Flora (118121/118122): sin acera dibujada a 15 m, la parada se engancha también a la
    calzada de la primary aunque haya otra calle cerca; trunk y motorway, nunca."""
    G = _grafo_pie([
        (0, 1, [(0, 0), (100, 0)], "primary"),
        (2, 3, [(0, 10), (100, 10)], "residential"),
        (3, 1, [(100, 10), (100, 0)], "residential"),
        (4, 5, [(0, -5), (100, -5)], "trunk"),
        (5, 1, [(100, -5), (100, 0)], "residential"),
    ])
    n = enganchar_pie(G, {"a": (50, 2)}, "P:", 30, 15)
    tipos = {G.edges[e]["highway"] for _, v in G.out_edges(n["a"][0]) for e in G.out_edges(v, keys=True)
             if not str(e[1]).startswith("P:")}
    assert n["a"][1] == pytest.approx(2)
    assert tipos == {"primary", "residential"}   # a la primary (2 m) y a la calle (8 m), no al trunk (7 m)


def _calzada_con_aceras() -> nx.MultiDiGraph:
    """Calzada primary en y=0 (osmnx ya ha quitado el nodo del paso, en x=100) con una acera
    a cada lado (y=6 e y=-6), unidas a la calzada solo en los extremos (x=0 y x=200)."""
    return _grafo_pie([
        (0, 1, [(0, 0), (200, 0)], "primary"),
        (2, 3, [(0, 6), (200, 6)], "footway"),
        (4, 5, [(0, -6), (200, -6)], "footway"),
        (2, 0, [(0, 6), (0, 0)], "footway"),
        (4, 0, [(0, -6), (0, 0)], "footway"),
        (3, 1, [(200, 6), (200, 0)], "footway"),
        (5, 1, [(200, -6), (200, 0)], "footway"),
    ])


def test_conectar_pasos_cruce_solo_en_la_calzada():
    """Nodo highway=crossing solo en la calzada, con acera aparte a cada lado: se une a las 2 y se
    cruza por él (antes había que ir hasta una esquina)."""
    G = _calzada_con_aceras()
    aceras = [[(0, 6), (200, 6)], [(0, -6), (200, -6)]]
    r = conectar_pasos(G, {7: (100, 0), 8: (100, 40)}, [], aceras)   # el 8 no tiene acera a 15 m
    assert (r.nodos_sueltos, r.nodos_2_lados, r.nodos_1_lado) == (1, 1, 0)
    n = enganchar_pie(G, {"a": (100, 10), "b": (100, -10)}, "P:", 30, 15)
    assert camino(G, n["a"][0], n["b"][0])[0] == pytest.approx(4 + 6 + 6 + 4, abs=0.01)


def test_conectar_pasos_extremos_sueltos_de_footway_crossing():
    """Vía footway=crossing con los 2 extremos sueltos (a 3 m de cada acera): no estaba en el grafo
    (componente aparte); se añade y cada extremo se une a la acera de su lado (a 5 m o menos)."""
    G = _calzada_con_aceras()
    r = conectar_pasos(G, {}, [([20, 21], [(100, 3), (100, -3)], [True, True]),
                               ([2, 4], [(0, 6), (0, -6)], [False, False])], [])
    assert (r.vias_anadidas, r.extremos_sueltos, r.extremos_unidos) == (1, 2, 2)   # la 2-4 ya estaba
    n = enganchar_pie(G, {"a": (100, 10), "b": (100, -10)}, "P:", 30, 15)
    assert camino(G, n["a"][0], n["b"][0])[0] == pytest.approx(4 + 3 + 6 + 3 + 4, abs=0.01)


def test_leer_pasos(tmp_path):
    """Lee los cruces solo en la calzada (no los que ya están en una acera) y los extremos sueltos."""
    osm = tmp_path / "pasos.osm"
    nodos = {1: (28.0, -15.4), 2: (28.0, -15.399), 3: (28.0, -15.398), 4: (28.0001, -15.399),
             5: (27.9999, -15.399), 6: (28.0001, -15.3985), 7: (27.9999, -15.3985), 8: (28.0001, -15.398)}
    vias = [(10, [1, 2, 3], {"highway": "primary"}), (11, [4, 2, 5], {"highway": "residential"}),
            (12, [6, 7], {"highway": "footway", "footway": "crossing"}),
            (13, [8, 3], {"highway": "footway", "footway": "sidewalk"}),
            (14, [8, 6], {"highway": "footway", "footway": "sidewalk"})]
    with open(osm, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0"?><osm version="0.6">')
        for i, (la, lo) in nodos.items():
            tag = '<tag k="highway" v="crossing"/>' if i in (2, 3) else ""
            f.write(f'<node id="{i}" version="1" lat="{la}" lon="{lo}">{tag}</node>')
        for w, refs, tags in vias:
            f.write(f'<way id="{w}" version="1">' + "".join(f'<nd ref="{r}"/>' for r in refs)
                    + "".join(f'<tag k="{k}" v="{v}"/>' for k, v in tags.items()) + "</way>")
        f.write("</osm>")
    p = leer_pasos(osm, [27.9, -15.5, 28.1, -15.3])
    assert set(p.nodos) == {2}             # el 3 está en una acera
    (ids, cs, sueltos), = p.vias
    assert ids == [6, 7] and sueltos == [False, True]   # el 6 lo usa la acera 14
    assert len(p.aceras) == 2


def test_enlaces_a_mano(tmp_path):
    """CSV de enlaces (comentarios, stop_id y "lat lon", metros vacío) y su arista en el grafo, que
    manda sobre el camino de OSM."""
    from pipeline.trasbordos_peatonales import leer_enlaces

    ruta = tmp_path / "enlaces.csv"
    ruta.write_text("# comentario\n# MUN:1,MUN:2,,ejemplo\na,b,metros,nota\n"
                    "MUN:1,28.1 -15.4,,escalera\nOTR:2,MUN:3,12.5,pasarela\n", encoding="utf-8")
    assert leer_enlaces(ruta) == [
        {"a": "MUN:1", "b": (28.1, -15.4), "metros": None, "nota": "escalera"},
        {"a": "OTR:2", "b": "MUN:3", "metros": 12.5, "nota": "pasarela"}]
    assert leer_enlaces(tmp_path / "no_existe.csv") == []
    ruta.write_text("a,b,metros,nota\nMUN:1,28.1 -15.4 3,,mal\n", encoding="utf-8")
    with pytest.raises(ValueError):
        leer_enlaces(ruta)

    G = _calzada_con_aceras()
    n = enganchar_pie(G, {"a": (100, 10), "b": (100, -10)}, "P:", 30, 15)
    assert camino(G, n["a"][0], n["b"][0])[0] > 200                 # sin paso: por una esquina
    anadir_enlaces(G, [(n["a"][0], (100, -7), 25.0)], 30)           # parada -> punto junto a la otra acera
    assert camino(G, n["a"][0], n["b"][0])[0] == pytest.approx(25 + 4, abs=0.01)


# ------------------------------------------------------------------ áreas peatonales (plazas)

# Proyección local de cruzar_areas: metros -> grados alrededor de un origen sintético
_KX, _KY = 111320.0 * math.cos(math.radians(28.0)), 110574.0


def _grados(x: float, y: float) -> tuple[float, float]:
    """(lat, lon) de un punto a (x, y) metros de un origen sintético (28.1, -15.4).

    Parámetros:
        x, y: metros al este y al norte.
    """
    return (28.1 + y / _KY, -15.4 + x / _KX)


def test_cruzar_areas_plaza_en_l_suelta():
    """Plaza en L que no toca ninguna calle, con una calle a 5 m de su lado sur y otra a 5 m de su
    lado oeste: diagonales que no salen del polígono, uniones a las 2 calles (no a sí misma, y
    separadas) y los nodos de las uniones insertados en las calles, en orden."""
    from shapely.geometry import Polygon

    from pipeline.osm_red import cruzar_areas

    # L: (0,0)-(60,0)-(60,20)-(20,20)-(20,60)-(0,60); la esquina (60,60) queda fuera
    esquinas = [(0, 0), (60, 0), (60, 20), (20, 20), (20, 60), (0, 60)]
    nodos = {100 + i: _grados(x, y) for i, (x, y) in enumerate(esquinas)}
    nodos |= {1: _grados(-30, -5), 2: _grados(90, -5), 3: _grados(-5, -30), 4: _grados(-5, 90)}
    sur, oeste = [1, 2], [3, 4]
    vias = [(10, sur, {"highway": "residential"}), (11, oeste, {"highway": "residential"}),
            (50, [100, 101, 102, 103, 104, 105, 100], {"highway": "pedestrian"})]
    areas = [{"id": 50, "de_via": True, "anillos": [[100, 101, 102, 103, 104, 105, 100]]}]
    nuevas = cruzar_areas(areas, nodos, vias, union_m=12, separacion_m=20)

    xy = lambda n: (( nodos[n][1] + 15.4) * _KX, (nodos[n][0] - 28.1) * _KY)  # noqa: E731
    poli = Polygon(esquinas).buffer(0.01)
    diagonales = [r for _, r, t in nuevas if t["highway"] == "pedestrian"]
    uniones = [r for _, r, t in nuevas if t["highway"] == "footway"]
    assert len(diagonales) == 3                       # 6 vértices: 4 triángulos, 3 diagonales
    assert all(poli.covers(LineString([xy(a), xy(b)])) for a, b in diagonales)
    assert frozenset((102, 104)) not in {frozenset(d) for d in diagonales}   # saldría por la esquina vacía
    # Uniones: (0,0) a la sur o a la oeste (5 m las 2); (60,0) a la sur; (0,60) a la oeste.
    # (20,60) y (60,20) están a 25 m de una calle: sin unión
    assert sorted(a for a, _ in uniones) == [100, 101, 105]
    for a, b in uniones:
        assert math.dist(xy(a), xy(b)) == pytest.approx(5, abs=0.01)
    # Los nodos nuevos están dentro de las calles, ordenados a lo largo de cada una
    destinos = {b for _, b in uniones}
    assert destinos <= set(vias[0][1]) | set(vias[1][1])
    assert vias[0][1][0] == 1 and vias[0][1][-1] == 2 and vias[1][1][0] == 3 and vias[1][1][-1] == 4
    for refs in (vias[0][1], vias[1][1]):
        pos = [xy(n) for n in refs]
        assert pos == sorted(pos, key=lambda p: (p[0], p[1])) or pos == sorted(pos, key=lambda p: (p[1], p[0]))


def test_cruzar_areas_separacion_y_nodo_compartido():
    """Una plaza con un vértice que ya comparte nodo con una calle no se une otra vez cerca de él;
    los vértices a menos de separacion_m de una unión hecha tampoco; un polígono que se cruza
    consigo mismo se queda solo con su contorno."""
    from pipeline.osm_red import cruzar_areas

    cuadro = [(0, 0), (10, 0), (10, 10), (0, 10)]
    nodos = {100 + i: _grados(x, y) for i, (x, y) in enumerate(cuadro)}
    nodos |= {1: _grados(-50, -3), 2: _grados(60, -3)}
    vias = [(10, [1, 100, 2], {"highway": "residential"}),   # la calle pasa por el vértice (0,0)
            (50, [100, 101, 102, 103, 100], {"highway": "pedestrian"})]
    nuevas = cruzar_areas([{"id": 50, "de_via": True, "anillos": [[100, 101, 102, 103, 100]]}], nodos, vias, 12, 20)
    assert [r for _, r, t in nuevas if t["highway"] == "footway"] == []   # (10,0) está a 10 m de (0,0)
    assert len([r for _, r, t in nuevas if t["highway"] == "pedestrian"]) == 1

    # Pajarita (se cruza consigo misma): ni diagonales ni uniones
    paj = [(0, 0), (10, 10), (10, 0), (0, 10)]
    nodos2 = {200 + i: _grados(x, y) for i, (x, y) in enumerate(paj)} | {1: _grados(-20, -3), 2: _grados(30, -3)}
    vias2 = [(10, [1, 2], {"highway": "residential"}), (60, [200, 201, 202, 203, 200], {"highway": "pedestrian"})]
    assert cruzar_areas([{"id": 60, "de_via": True, "anillos": [[200, 201, 202, 203, 200]]}], nodos2, vias2) == []


def test_extraer_redes_cruza_plazas_y_multipoligonos(tmp_path):
    """Del .osm al grafo: una plaza cerrada (area=yes) y un multipolígono con hueco, sin compartir
    nodos con la calle, entran en la red a pie unidas a ella y se cruzan por dentro; una vía cerrada
    sin area=yes (calle en anillo) no es plaza."""
    from pipeline.osm_red import cargar_grafo, extraer_redes, leer_areas_pie

    pts = {1: (-30, -5), 2: (200, -5),                                         # calle
           10: (0, 0), 11: (40, 0), 12: (40, 40), 13: (0, 40),                 # plaza (vía)
           20: (100, 0), 21: (160, 0), 22: (160, 60), 23: (100, 60),           # multipolígono
           24: (120, 20), 25: (140, 20), 26: (140, 40), 27: (120, 40),         # su hueco
           30: (0, 100), 31: (20, 100), 32: (20, 120),                         # anillo sin area=yes
           40: (60, 5), 41: (90, 5), 42: (90, 35), 43: (60, 35)}               # jardín "Plaza ..."
    nodos = "".join(f'<node id="{n}" lat="{la:.8f}" lon="{lo:.8f}"/>' for n, (x, y) in pts.items()
                    for la, lo in [_grados(x, y)])
    xml = ('<?xml version="1.0" encoding="UTF-8"?><osm version="0.6" generator="tests">' + nodos
           + '<way id="1"><nd ref="1"/><nd ref="2"/><tag k="highway" v="residential"/></way>'
           + '<way id="2"><nd ref="10"/><nd ref="11"/><nd ref="12"/><nd ref="13"/><nd ref="10"/>'
           + '<tag k="highway" v="pedestrian"/><tag k="area" v="yes"/></way>'
           + '<way id="3"><nd ref="20"/><nd ref="21"/><nd ref="22"/><nd ref="23"/><nd ref="20"/></way>'
           + '<way id="4"><nd ref="24"/><nd ref="25"/><nd ref="26"/><nd ref="27"/><nd ref="24"/></way>'
           + '<way id="5"><nd ref="30"/><nd ref="31"/><nd ref="32"/><nd ref="30"/><tag k="highway" v="pedestrian"/></way>'
           + '<way id="6"><nd ref="40"/><nd ref="41"/><nd ref="42"/><nd ref="43"/><nd ref="40"/>'
           + '<tag k="leisure" v="garden"/><tag k="name" v="Plaza Inventada"/></way>'
           + '<relation id="7"><member type="way" ref="3" role="outer"/><member type="way" ref="4" role="inner"/>'
           + '<tag k="type" v="multipolygon"/><tag k="highway" v="pedestrian"/></relation></osm>')
    (tmp_path / "plazas.osm").write_text(xml, encoding="utf-8")
    bbox = [28.0, -15.5, 28.2, -15.3]
    areas = leer_areas_pie(tmp_path / "plazas.osm", bbox, {})
    assert sorted((a["de_via"], len(a["anillos"])) for a in areas) == [(False, 1), (False, 2), (True, 1)]
    extraer_redes(tmp_path / "plazas.osm", bbox, tmp_path / "g.osm", tmp_path / "p.osm")
    G = cargar_grafo(tmp_path / "p.osm", True, "EPSG:32628")
    ids = {n for n in G.nodes}
    # Las 2 plazas, unidas a la calle (osmnx quita las esquinas sin diagonal: grado 2)
    assert len({10, 11, 12, 13} & ids) >= 3 and len({20, 21, 22, 23} & ids) >= 3 and len({40, 41, 42, 43} & ids) >= 3
    assert not ({30, 31, 32} & ids)                      # el anillo sin area=yes sigue suelto
    # Cruzar la plaza por la diagonal que haya elegido la triangulación, no por 2 lados (80 m)
    a, b = (11, 13) if 13 in ids else (10, 12)
    assert camino(G, a, b)[0] == pytest.approx(math.hypot(40, 40), abs=0.5)
    # Multipolígono: entre esquinas opuestas, sin atravesar el hueco (la recta pasaría por él) y
    # más corto que por el contorno (120 m)
    a, b = (21, 23) if {21, 23} <= ids else (20, 22)
    assert math.hypot(60, 60) + 1 < camino(G, a, b)[0] < 119


@pytest.mark.parametrize("tags, de_via, esperado", [
    ({"highway": "pedestrian", "area": "yes"}, True, "via"),
    ({"highway": "pedestrian"}, True, None),                      # calle peatonal en anillo
    ({"highway": "pedestrian"}, False, "via"),                    # multipolígono
    ({"highway": "footway", "area": "yes", "access": "private"}, True, None),
    ({"place": "square", "name": "Plaza Mayor"}, True, "plaza"),
    ({"leisure": "garden", "name": "Plaza de La Libertad"}, True, "plaza"),
    ({"leisure": "park", "name": "Plazoleta del Pilar"}, False, "plaza"),
    ({"leisure": "park", "name": "Parque Doramas"}, True, None),  # un parque puede estar vallado o cerrar
    ({"leisure": "garden"}, True, None),
    ({"place": "square", "name": "Plaza Mayor", "foot": "no"}, True, None),
])
def test_area_cruzable(tags, de_via, esperado):
    """Qué áreas se cruzan andando por dentro (las plazas, con la regla de exportar_sitios._plaza)."""
    from pipeline.osm_red import area_cruzable

    assert area_cruzable(tags, de_via) == esperado


def test_caminos_a_mano(tmp_path):
    """CSV de caminos ("lat lon; ..."), su arista con el trazado dado, unida por los extremos a la
    vía más cercana, y un punto libre que se engancha a él como a una acera más; un extremo a
    más del radio se queda sin salida."""
    from pipeline.osm_red import anadir_caminos
    from pipeline.trasbordos_peatonales import leer_caminos

    ruta = tmp_path / "caminos.csv"
    ruta.write_text("# comentario\npuntos,nota\n\"28.1 -15.4; 28.1001 -15.4001;28.1002 -15.4\",pasillo\n", encoding="utf-8")
    assert leer_caminos(ruta) == [{"puntos": [(28.1, -15.4), (28.1001, -15.4001), (28.1002, -15.4)], "nota": "pasillo"}]
    assert leer_caminos(tmp_path / "no_existe.csv") == []
    ruta.write_text("puntos,nota\n\"28.1 -15.4\",un punto solo\n", encoding="utf-8")
    with pytest.raises(ValueError):
        leer_caminos(ruta)

    # 2 aceras paralelas (y=6 e y=-6) sin paso entre ellas en x=100: un camino en zigzag las une
    G = _calzada_con_aceras()
    sueltos = anadir_caminos(G, [[(100, 4), (110, 0), (100, -4)], [(50, 3), (50, 60)]], 30)
    assert sueltos == [1]                                   # (50, 60) está a 54 m de la acera
    zigzag = 2 + 2 * math.hypot(10, 4) + 2
    n = enganchar_pie(G, {"a": (100, 10), "b": (100, -10)}, "P:", 30, 15)
    assert camino(G, n["a"][0], n["b"][0])[0] == pytest.approx(4 + zigzag + 4, abs=0.01)
    # Un punto junto al camino (y lejos de las aceras) se engancha a él
    m = enganchar_pie(G, {"c": (112, 0)}, "P:", 30, 15)
    assert m["c"][1] == pytest.approx(2, abs=0.01)
