"""Trasbordos a pie entre paradas cercanas por calles reales de OSM (fase 3).

Para cada par de paradas del GTFS unificado a <= radio_acceso_m en línea recta, se
busca el camino más corto en la red a pie de OSM (osm_red.py). Se guarda en
datos/gtfs/trasbordos_peatonales.csv, en los 2 sentidos:

    desde, hasta      stop_id con prefijo (MUN:20)
    recta_m           distancia en línea recta
    metros            longitud del camino (línea recta x factor si fuente = recta; vacío si lejos)
    segundos          tiempo andando a [andando] velocidad_kmh (vacío si fuente = lejos)
    fuente            "osm" | "virtual" | "lejos" | "recta":
                      lejos = hay camino real, pero de más de [osm.peatonal] corte_m: el par NO
                      tiene trasbordo a pie (un camino real largo nunca se cambia por la recta);
                      recta = no hay ningún camino conocido (las 2 paradas en partes de la red
                      sin unir): línea recta x factor, marcado
    polilinea         geometría (polilínea de Google, precisión 1e-6, simplificada a
                      [osm.peatonal] simplificar_m); vacía si fuente = recta o lejos

Cruces virtuales: un par con rodeo (es_rodeo: 2 paradas a menos de 100 m en recta con un
camino de más de 300 m y más de 4 veces la recta) suele ser un paso de peatones que falta en
OSM. Si la recta entre las 2 paradas solo cruza calles pequeñas (VIAS_CRUZABLES) o las 2
están dentro de la misma estación, se cambia el camino por la recta, con [osm.peatonal]
factor_virtual de largo, y fuente "virtual". Si cruza una vía grande (VIAS_GRANDES) o una
barrera (BARRERAS), se deja el rodeo (se avisa en el resumen).

Pasos de peatones sueltos en OSM (osm_red.conectar_pasos): antes de enganchar las paradas,
los cruces que solo están en la calzada se unen a la acera de cada lado y los extremos
sueltos de las vías footway=crossing a la vía peatonal más cercana.

Enlaces a mano ([osm.peatonal] enlaces, CSV a,b,metros,nota): pasos que faltan en OSM. Cada
extremo es un stop_id o "lat lon"; metros vacío = línea recta x factor_linea_recta. Se añaden
al grafo (osm_red.anadir_enlaces) y mandan sobre OSM; un enlace directo entre 2 paradas de
un par fija su camino (fuente "manual").

El router (raptor_ref/datos.py) usa estos segundos (hasta radio_trasbordo_m en los trasbordos) en vez de la línea recta x factor.
Caché por par de paradas en datos/osm/cache_trasbordos_pie.json.

Uso: python -m pipeline.trasbordos_peatonales
"""

from __future__ import annotations

import csv
import hashlib
import math
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.raptor_ref.geo import haversine_m, segundos_andando
from pipeline.trazados import (
    clave_par, codificar_polilinea, decodificar_polilinea, extracto_vigente, firma_osm, guardar_cache, leer_cache,
    proyector, red_osm, simplificar_xy,
)

ENGANCHE = 6  # versión de las reglas de enganche (osm_red.enganchar_pie y conectar_pasos)
CRUCES = 1    # versión de las reglas de cruces virtuales (va en la clave de su caché)
COLUMNAS = ["desde", "hasta", "recta_m", "metros", "segundos", "fuente", "polilinea"]

RODEO_RECTA_MAX_M = 100.0
RODEO_FACTOR = 4.0
RODEO_MIN_M = 300.0
VIAS_CRUZABLES = {"residential", "living_street", "service", "unclassified", "tertiary", "tertiary_link"}
VIAS_GRANDES = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary",
                "secondary_link"}
BARRERAS = {"wall", "fence", "retaining_wall", "guard_rail", "hedge", "city_wall", "jersey_barrier"}
ESTACION_MARGEN_M = 10.0    # una parada en el borde de la estación cuenta como dentro


@dataclass
class ResultadoPeatonal:
    """Resumen del cálculo de trasbordos a pie."""

    pares: int = 0            # pares no ordenados de paradas cercanas
    nuevos: int = 0           # calculados ahora (el resto, de la caché)
    sin_camino: int = 0       # en línea recta (marcados): sin ningún camino conocido
    lejos: int = 0            # con camino real de más de corte_m: sin trasbordo a pie
    rodeos: int = 0           # pares con rodeo (es_rodeo)
    virtuales: int = 0        # de ellos, con cruce virtual
    manuales: int = 0         # pares con un enlace a mano directo (fuente "manual")
    enlaces: int = 0          # enlaces a mano leídos
    pasos: Any = None         # osm_red.ResumenPasos (solo si se ha cargado el grafo)
    excluidos: list[str] = field(default_factory=list)   # rodeos que se quedan: por qué
    sin_via: list[str] = field(default_factory=list)     # rodeos sin calle ni estación entre las paradas
    segundos: float = 0.0
    segundos_grafo: float = 0.0
    avisos: list[str] = field(default_factory=list)


def leer_enlaces(ruta: Path | None) -> list[dict[str, Any]]:
    """Enlaces a pie puestos a mano (CSV a,b,metros,nota; líneas con # = comentario).

    Parámetros:
        ruta: fichero (None o inexistente = sin enlaces).
    Devuelve:
        [{"a", "b": stop_id (str) o (lat, lon), "metros": float o None, "nota": str}].
    """
    if ruta is None or not ruta.exists():
        return []

    def extremo(txt: str, n: int):
        """stop_id o (lat, lon) de un texto "lat lon"."""
        partes = txt.split()
        if len(partes) == 2:
            try:
                return float(partes[0]), float(partes[1])
            except ValueError:
                pass
        if not txt or " " in txt:
            raise ValueError(f"{ruta.name}, enlace {n}: extremo no válido: {txt!r}")
        return txt

    salida = []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        for n, fila in enumerate(csv.DictReader(lineas), 1):
            m = (fila.get("metros") or "").strip()
            salida.append({"a": extremo((fila.get("a") or "").strip(), n), "b": extremo((fila.get("b") or "").strip(), n),
                           "metros": float(m) if m else None, "nota": (fila.get("nota") or "").strip()})
    return salida


def pares_cercanos(paradas: dict[str, tuple[float, float]], radio_m: float) -> list[tuple[str, str, float]]:
    """Pares no ordenados (a < b) de paradas a <= radio_m en línea recta, con su distancia.

    Usa una rejilla de celdas algo mayores que el radio (como datos._calcular_transbordos).

    Parámetros:
        paradas: stop_id -> (lat, lon).
        radio_m: distancia máxima.
    """
    celda = radio_m / 111320.0 * 1.5
    rejilla: dict[tuple[int, int], list[str]] = defaultdict(list)
    for sid, (la, lo) in paradas.items():
        rejilla[(int(la // celda), int(lo // celda))].append(sid)
    salida = []
    for a, (la, lo) in paradas.items():
        ci, cj = int(la // celda), int(lo // celda)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for b in rejilla.get((ci + di, cj + dj), []):
                    if b <= a:
                        continue
                    d = haversine_m(la, lo, paradas[b][0], paradas[b][1])
                    if d <= radio_m:
                        salida.append((a, b, d))
    return sorted(salida)


def es_rodeo(recta_m: float, metros: float) -> bool:
    """True si el camino es un rodeo sospechoso: paradas casi enfrente y camino mucho más largo.

    Parámetros:
        recta_m: distancia en línea recta.
        metros: largo del camino por OSM.
    """
    return recta_m < RODEO_RECTA_MAX_M and metros > RODEO_FACTOR * recta_m and metros > RODEO_MIN_M


def leer_obstaculos(pbf: Path, cajas: list[tuple[float, float, float, float]]):
    """Calles, barreras y estaciones de OSM que tocan alguna de las cajas.

    Parámetros:
        pbf: extracto de OSM.
        cajas: (sur, oeste, norte, este) alrededor de cada par.
    Devuelve:
        (vías [(coords [(lat, lon)], "highway=..." | "barrier=...")], estaciones [coords del contorno]).
    """
    import osmium  # solo al calcular cruces nuevos

    sur = min(c[0] for c in cajas)
    oeste = min(c[1] for c in cajas)
    norte = max(c[2] for c in cajas)
    este = max(c[3] for c in cajas)

    class Lector(osmium.SimpleHandler):
        """Vías con highway o barrier que interesan y estaciones dibujadas como vía cerrada."""

        def __init__(self) -> None:
            super().__init__()
            self.vias: list[tuple[list[tuple[float, float]], str]] = []
            self.estaciones: list[list[tuple[float, float]]] = []

        def way(self, w) -> None:
            """Guarda la vía si es de un tipo que interesa y cae en alguna caja."""
            hw, ba, am = w.tags.get("highway"), w.tags.get("barrier"), w.tags.get("amenity")
            etiqueta = (f"highway={hw}" if hw in VIAS_CRUZABLES or hw in VIAS_GRANDES
                        else f"barrier={ba}" if ba in BARRERAS else None)
            estacion = am == "bus_station" and w.is_closed()
            if etiqueta is None and not estacion:
                return
            try:
                coords = [(n.lat, n.lon) for n in w.nodes]
            except osmium.InvalidLocationError:
                return
            las, los = [c[0] for c in coords], [c[1] for c in coords]
            s, o, n, e = min(las), min(los), max(las), max(los)
            if n < sur or s > norte or e < oeste or o > este:
                return
            if not any(n >= c[0] and s <= c[2] and e >= c[1] and o <= c[3] for c in cajas):
                return
            if etiqueta:
                self.vias.append((coords, etiqueta))
            if estacion:
                self.estaciones.append(coords)

    lector = Lector()
    lector.apply_file(str(pbf), locations=True)
    return lector.vias, lector.estaciones


def decidir_cruce(pa: tuple[float, float], pb: tuple[float, float], vias: list, estaciones: list) -> tuple[str, str]:
    """Si un rodeo lleva cruce virtual: ("virtual" | "excluido" | "sin_via", detalle).

    Parámetros:
        pa, pb: las 2 paradas en metros (x, y).
        vias: [(LineString en metros, "highway=..." | "barrier=...")] cercanas.
        estaciones: [Polygon en metros] de las estaciones cercanas.
    """
    from shapely.geometry import LineString, Point

    recta = LineString([pa, pb])
    # Sin el primer y el último metro: una parada pintada encima de la calle de al lado no la "cruza"
    if recta.length > 2:
        from shapely.ops import substring
        recta = substring(recta, 1.0, recta.length - 1.0)
    cortadas = sorted({et for g, et in vias if g.intersects(recta)})
    malas = [et for et in cortadas if et.startswith("barrier=") or et.split("=", 1)[1] in VIAS_GRANDES]
    if malas:
        return "excluido", ", ".join(malas)
    if cortadas:
        return "virtual", ", ".join(cortadas)
    if any(e.buffer(ESTACION_MARGEN_M).contains(Point(pa)) and e.buffer(ESTACION_MARGEN_M).contains(Point(pb))
           for e in estaciones):
        return "virtual", "dentro de una estación"
    return "sin_via", ""


def _cruces(pbf: Path, rodeos: list[tuple[str, str]], paradas: dict, a_xy) -> dict[tuple[str, str], tuple[str, str]]:
    """Decide el cruce de cada rodeo (lee OSM una vez para todos).

    Parámetros:
        pbf: extracto de OSM.
        rodeos: pares (a, b).
        paradas: stop_id -> (lat, lon).
        a_xy: (lat, lon) -> (x, y) en metros.
    """
    from shapely.geometry import LineString, Polygon

    margen = 0.0005   # ~50 m
    cajas = []
    for a, b in rodeos:
        (la1, lo1), (la2, lo2) = paradas[a], paradas[b]
        cajas.append((min(la1, la2) - margen, min(lo1, lo2) - margen, max(la1, la2) + margen, max(lo1, lo2) + margen))
    vias, estaciones = leer_obstaculos(pbf, cajas)
    vias_xy = [(LineString([a_xy(*c) for c in cs]), et) for cs, et in vias if len(cs) >= 2]
    est_xy = [Polygon([a_xy(*c) for c in cs]) for cs in estaciones if len(cs) >= 4]
    return {(a, b): decidir_cruce(a_xy(*paradas[a]), a_xy(*paradas[b]), vias_xy, est_xy) for a, b in rodeos}


def _caminos_desde(G, origen, destinos: dict, corte_m: float) -> dict:
    """Dijkstra desde un nodo hasta `corte_m`: nodo destino -> (metros, lista de nodos).

    Parámetros:
        G: grafo a pie.
        origen: nodo de salida.
        destinos: nodos de llegada (los que no se alcanzan no aparecen en el resultado).
        corte_m: distancia máxima explorada.
    """
    import networkx as nx

    pred, dist = nx.dijkstra_predecessor_and_distance(G, origen, cutoff=corte_m, weight="length")
    salida = {}
    for d in destinos:
        if d not in dist:
            continue
        nodos = [d]
        while nodos[-1] != origen:
            nodos.append(pred[nodos[-1]][0])
        salida[d] = (dist[d], nodos[::-1])
    return salida


def leer_caminos(ruta: Path | None) -> list[dict[str, Any]]:
    """Caminos a pie puestos a mano (CSV puntos,nota; puntos = "lat lon; lat lon; ..."; líneas con
    # = comentario).

    Parámetros:
        ruta: fichero (None o inexistente = sin caminos).
    Devuelve:
        [{"puntos": [(lat, lon), ...], "nota": str}].
    """
    if ruta is None or not ruta.exists():
        return []
    salida = []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        for n, fila in enumerate(csv.DictReader(lineas), 1):
            try:
                puntos = [(float(a), float(b)) for a, b in (p.split() for p in (fila.get("puntos") or "").split(";") if p.strip())]
            except ValueError:
                puntos = []
            if len(puntos) < 2:
                raise ValueError(f"{ruta.name}, camino {n}: hacen falta 2 puntos \"lat lon\" o más, separados por ;")
            salida.append({"puntos": puntos, "nota": (fila.get("nota") or "").strip()})
    return salida


def caminos_de_config(config: dict[str, Any]) -> list[dict[str, Any]]:
    """Caminos a mano ([osm.peatonal] caminos).

    Parámetros:
        config: configuración cargada.
    """
    cp = config["osm"]["peatonal"]
    return leer_caminos(ruta_proyecto(cp["caminos"]) if cp.get("caminos") else None)


def huella_a_mano(enlaces: list[dict[str, Any]], caminos: list[dict[str, Any]]) -> str:
    """Huella de los enlaces y caminos puestos a mano (para las firmas de las cachés).

    Parámetros:
        enlaces: de enlaces_de_config().
        caminos: de caminos_de_config().
    """
    datos = ([(e["a"], e["b"], round(e["m"], 1)) for e in enlaces], [c["puntos"] for c in caminos])
    return hashlib.md5(repr(datos if caminos else datos[0]).encode()).hexdigest()[:12]


def enlaces_de_config(config: dict[str, Any], paradas: dict[str, tuple[float, float]]) -> tuple[list[dict[str, Any]], list[str]]:
    """Enlaces a mano ([osm.peatonal] enlaces) con sus extremos en (lat, lon) y sus metros.

    Parámetros:
        config: configuración cargada.
        paradas: stop_id -> (lat, lon).
    Devuelve:
        (enlaces con "ll" y "m" añadidos, avisos de enlaces con paradas que no existen).
    """
    cp, ca = config["osm"]["peatonal"], config["andando"]
    ruta_enlaces = ruta_proyecto(cp["enlaces"]) if cp.get("enlaces") else None
    enlaces, avisos = [], []
    for e in leer_enlaces(ruta_enlaces):
        ll = [paradas.get(x) if isinstance(x, str) else x for x in (e["a"], e["b"])]
        if None in ll:
            avisos.append(f"Enlace a mano con una parada que no existe: {e['a']} - {e['b']}")
            continue
        metros = e["metros"] if e["metros"] is not None else haversine_m(*ll[0], *ll[1]) * ca["factor_linea_recta"]
        enlaces.append({**e, "ll": ll, "m": metros})
    return enlaces, avisos


def grafo_con_paradas(config: dict[str, Any], pbf: Path, paradas: dict[str, tuple[float, float]],
                      enlaces: list[dict[str, Any]], antes_de_enganchar=None):
    """Red a pie de OSM con los pasos sueltos conectados, los caminos a mano, las paradas
    enganchadas y los enlaces a mano: la misma para los trasbordos y para el grafo peatonal del
    móvil (grafo_peatonal.py).

    Parámetros:
        config: configuración cargada.
        pbf: extracto OSM.
        paradas: stop_id -> (lat, lon) de las paradas a enganchar (todas las de los enlaces incluidas).
        enlaces: de enlaces_de_config().
        antes_de_enganchar: función G -> None que se llama antes de enganchar las paradas (o None).
    Devuelve:
        (G, stop_id -> (nodo, distancia a la vía), a_xy, a_latlon, pasos conectados).
    """
    from pipeline.osm_red import anadir_caminos, anadir_enlaces, conectar_pasos, enganchar_pie, leer_pasos

    cp = config["osm"]["peatonal"]
    G = red_osm(config, pbf, "pie")
    a_xy, a_latlon = proyector(config["osm"]["crs_metrico"])
    pasos = leer_pasos(pbf, config["osm"]["bbox"])
    n_pasos = conectar_pasos(G, {i: a_xy(*ll) for i, ll in pasos.nodos.items()},
                             [(ids, [a_xy(*ll) for ll in cs], s) for ids, cs, s in pasos.vias],
                             [[a_xy(*ll) for ll in cs] for cs in pasos.aceras])
    # Caminos a mano: antes de marcar las vías candidatas y de enganchar (valen como una acera más)
    anadir_caminos(G, [[a_xy(*ll) for ll in c["puntos"]] for c in caminos_de_config(config)], cp["enganche_m"])
    if antes_de_enganchar is not None:
        antes_de_enganchar(G)
    nodos = enganchar_pie(G, {s: a_xy(*ll) for s, ll in paradas.items()}, "P:", cp["enganche_m"], cp["enganche_varias_m"])
    anadir_enlaces(G, [tuple(nodos[x][0] if isinstance(x, str) else a_xy(*x) for x in (e["a"], e["b"])) + (e["m"],)
                       for e in enlaces], cp["enganche_m"])
    return G, nodos, a_xy, a_latlon, n_pasos


def calcular_trasbordos(config: dict[str, Any]) -> ResultadoPeatonal:
    """Calcula los trasbordos a pie del GTFS unificado y escribe el CSV (ver docstring).

    Sin extracto OSM no escribe nada (el router sigue con línea recta x factor).

    Parámetros:
        config: configuración cargada.
    """
    from pipeline.osm_red import geometria_de_nodos

    t0 = time.perf_counter()
    res = ResultadoPeatonal()
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    salida = gtfs / "trasbordos_peatonales.csv"
    pbf = extracto_vigente(config)
    if pbf is None:
        res.avisos.append("Sin extracto OSM: trasbordos en línea recta x factor")
        salida.unlink(missing_ok=True)
        return res
    cp, ca = config["osm"]["peatonal"], config["andando"]
    with open(gtfs / "unificado" / "stops.txt", encoding="utf-8-sig", newline="") as f:
        paradas = {r["stop_id"]: (float(r["stop_lat"]), float(r["stop_lon"])) for r in csv.DictReader(f)}
    pares = pares_cercanos(paradas, max(ca["radio_acceso_m"], ca["radio_trasbordo_m"]))
    res.pares = len(pares)

    # Enlaces a mano: extremos en (lat, lon) y metros (recta x factor si no se dan)
    enlaces, avisos = enlaces_de_config(config, paradas)
    res.avisos += avisos
    res.enlaces = len(enlaces)
    directos = {tuple(sorted((e["a"], e["b"]))): e for e in enlaces if isinstance(e["a"], str) and isinstance(e["b"], str)}
    huella = huella_a_mano(enlaces, caminos_de_config(config))

    # "enganche" en la firma: si cambian las reglas de enganche, la caché no vale
    firma = firma_osm(pbf, f"corte={cp['corte_m']}|simplificar={cp['simplificar_m']}"
                           f"|enganche={ENGANCHE}:{cp['enganche_m']}:{cp['enganche_varias_m']}"
                           f"|enlaces={huella}", "pie")
    ruta_cache = ruta_proyecto(config["osm"]["carpeta_trabajo"]) / "cache_trasbordos_pie.json"
    cache = leer_cache(ruta_cache, firma)
    clave = {(a, b): clave_par(a, b, paradas[a], paradas[b]) for a, b, _ in pares}
    faltan = [(a, b) for a, b, _ in pares if clave[(a, b)] not in cache]
    res.nuevos = len(faltan)

    if faltan:
        tg = time.perf_counter()
        ids = sorted({s for p in faltan for s in p} | {x for e in enlaces for x in (e["a"], e["b"]) if isinstance(x, str)})
        G, nodos, a_xy, a_latlon, res.pasos = grafo_con_paradas(config, pbf, {s: paradas[s] for s in ids}, enlaces)
        res.segundos_grafo = time.perf_counter() - tg
        import networkx as nx

        # Componente de cada parada: sin camino a corte_m o menos, ¿hay camino más largo o ninguno?
        componente = {}
        for i, c in enumerate(nx.weakly_connected_components(G)):
            componente.update(dict.fromkeys(c, i))
        por_origen: dict[str, list[str]] = defaultdict(list)
        for a, b in faltan:
            por_origen[a].append(b)
        for a, bs in por_origen.items():
            destinos = {nodos[b][0]: b for b in bs}
            caminos = _caminos_desde(G, nodos[a][0], destinos, cp["corte_m"])
            for nb, b in destinos.items():
                if nb in caminos:
                    metros, lista = caminos[nb]
                    xy = simplificar_xy(geometria_de_nodos(G, lista), cp["simplificar_m"])
                    cache[clave[(a, b)]] = {"m": round(metros, 1),
                                            "p": codificar_polilinea([a_latlon(x, y) for x, y in xy])}
                else:
                    unidas = componente[nodos[a][0]] == componente[nodos[b][0]]
                    cache[clave[(a, b)]] = {"m": None, "p": "", "lejos": unidas}
        guardar_cache(ruta_cache, firma, cache)

    # Cruces virtuales de los rodeos (en la misma caché, con la versión de las reglas en la clave)
    rodeos = [(a, b) for a, b, recta in pares if (a, b) not in directos
              and cache[clave[(a, b)]]["m"] is not None and es_rodeo(recta, cache[clave[(a, b)]]["m"])]
    ccruce = {p: f"cruce{CRUCES}|{clave[p]}" for p in rodeos}
    sin_decidir = [p for p in rodeos if ccruce[p] not in cache]
    if sin_decidir:
        a_xy, _ = proyector(config["osm"]["crs_metrico"])
        for p, (d, det) in _cruces(pbf, sin_decidir, paradas, a_xy).items():
            cache[ccruce[p]] = {"d": d, "t": det}
        guardar_cache(ruta_cache, firma, cache)
    cruce = {p: cache[ccruce[p]] for p in rodeos}
    res.rodeos = len(rodeos)

    v_ms = ca["velocidad_kmh"] / 3.6
    filas = []
    for a, b, recta in pares:
        e = cache[clave[(a, b)]]
        c = cruce.get((a, b))
        if (a, b) in directos:
            res.manuales += 1
            metros, fuente = directos[(a, b)]["m"], "manual"
            poli = codificar_polilinea([paradas[a], paradas[b]])
            seg = math.ceil(metros / v_ms)
        elif e["m"] is None and e.get("lejos"):
            res.lejos += 1
            metros, fuente, poli, seg = "", "lejos", "", ""
        elif e["m"] is None:
            res.sin_camino += 1
            metros, fuente, poli = recta * ca["factor_linea_recta"], "recta", ""
            seg = segundos_andando(recta, ca["velocidad_kmh"], ca["factor_linea_recta"])
        elif c is not None and c["d"] == "virtual":
            res.virtuales += 1
            metros, fuente = recta * cp["factor_virtual"], "virtual"
            poli = codificar_polilinea([paradas[a], paradas[b]])
            seg = math.ceil(metros / v_ms)
        else:
            if c is not None:
                txt = f"{a} - {b}: recta {recta:.0f} m, camino {e['m']:.0f} m"
                if c["d"] == "excluido":
                    res.excluidos.append(f"{txt}; cruza {c['t']}")
                else:
                    res.sin_via.append(txt)
            metros, fuente, poli = e["m"], "osm", e["p"]
            seg = math.ceil(metros / v_ms)
        comun = {"recta_m": f"{recta:.1f}", "metros": f"{metros:.1f}" if metros != "" else "", "segundos": seg, "fuente": fuente}
        filas.append({"desde": a, "hasta": b, **comun, "polilinea": poli})
        # Sentido contrario: mismo camino (la red a pie no tiene sentido único), invertido
        inv = codificar_polilinea(list(reversed(decodificar_polilinea(poli)))) if poli else ""
        filas.append({"desde": b, "hasta": a, **comun, "polilinea": inv})
    with open(salida, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNAS)
        w.writeheader()
        w.writerows(filas)
    res.segundos = time.perf_counter() - t0
    return res


def leer_trasbordos(ruta: Path) -> dict[tuple[str, str], int | None]:
    """(desde, hasta) -> segundos andando por calles, del CSV de trasbordos (vacío si no existe).

    Los pares sin camino conocido (fuente "recta") no entran: el router los calcula en recta.
    Los cruces virtuales ("virtual") y los enlaces a mano ("manual") sí. Los de camino real de más de corte_m (fuente
    "lejos") van con None: el router no les da trasbordo a pie.

    Parámetros:
        ruta: datos/gtfs/trasbordos_peatonales.csv.
    """
    if not ruta.exists():
        return {}
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        return {(r["desde"], r["hasta"]): int(r["segundos"]) if r["fuente"] != "lejos" else None
                for r in csv.DictReader(f) if r["fuente"] in ("osm", "virtual", "manual", "lejos")}


def main() -> int:
    """Calcula los trasbordos a pie y muestra el resumen."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    r = calcular_trasbordos(cargar_config())
    print(f"Pares de paradas cercanas: {r.pares} | calculados ahora: {r.nuevos} | camino de más de corte_m (sin trasbordo): "
          f"{r.lejos} | sin ningún camino (línea recta): {r.sin_camino} | {r.segundos:.1f} s (grafo {r.segundos_grafo:.1f} s)")
    print(f"Rodeos (paradas casi enfrente con un camino largo): {r.rodeos} | con cruce virtual: {r.virtuales} | "
          f"se quedan: {len(r.excluidos)} por una vía grande o una barrera, {len(r.sin_via)} sin calle entre ellas")
    if r.pasos is not None:
        p = r.pasos
        print(f"Pasos de peatones sueltos unidos: {p.nodos_sueltos} cruces en la calzada ({p.nodos_2_lados} a 2 aceras, "
              f"{p.nodos_1_lado} a 1) | extremos de footway=crossing: {p.extremos_unidos} de {p.extremos_sueltos} "
              f"| vías añadidas: {p.vias_anadidas}")
    print(f"Enlaces a mano: {r.enlaces} | pares fijados por un enlace directo: {r.manuales}")
    for x in r.excluidos:
        print(f"  rodeo que se queda: {x}")
    for a in r.avisos:
        print(f"AVISO: {a}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
