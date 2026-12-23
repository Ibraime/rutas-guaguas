"""Redes de OpenStreetMap para la fase 3: vías por las que circulan guaguas y vías a pie.

Flujo:
    1. extraer_redes(): lee el .osm.pbf con pyosmium, se queda con las vías de Gran Canaria
       (bbox) que pasan el filtro de cada red y escribe 2 .osm (XML) con solo las etiquetas
       necesarias. El sentido único se normaliza ANTES (oneway=yes|-1|no), teniendo en cuenta
       las excepciones para guaguas (oneway:bus=no, carril bus en sentido contrario...).
       En la red a pie, las áreas peatonales (plazas) se cruzan por dentro y se unen a las
       calles de al lado (cruzar_areas): OSM las dibuja como polígonos, casi nunca unidos a nada.
    2. cargar_grafo(): osmnx.graph_from_xml (simplificado, solo la componente conexa mayor)
       y proyección a UTM 28N, para trabajar en metros.
    3. insertar_puntos(): cada parada se proyecta a la arista más cercana, que se corta en
       ese punto (y su gemela del sentido contrario, si la hay). La parada pasa a ser un
       nodo del grafo, así los caminos empiezan y acaban exactamente en ella.
    4. camino(): Dijkstra bidireccional por longitud, con la geometría del recorrido.

Los datos de OSM son ODbL (© colaboradores de OpenStreetMap).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path
from xml.sax.saxutils import quoteattr

import networkx as nx
from shapely.geometry import LineString, Point
from shapely.ops import substring
from shapely.strtree import STRtree

# ------------------------------------------------------------------ filtros de vías

VIAS_GUAGUA = {
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
    "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified",
    "residential", "living_street", "service", "road", "busway", "bus_guideway",
}
# service=* que no usa una guagua (aparcamientos, entradas a garajes...)
SERVICIO_EXCLUIDO = {"parking_aisle", "driveway", "drive-through", "emergency_access"}
NEGATIVOS = {"no", "private"}
POSITIVOS = {"yes", "designated", "permissive"}

VIAS_PIE = {
    "footway", "pedestrian", "path", "steps", "living_street", "residential", "service",
    "unclassified", "tertiary", "tertiary_link", "secondary", "secondary_link", "primary",
    "primary_link", "track", "road", "corridor",
}


# Enganche de las paradas a la red a pie: tipos de vía por preferencia (menor = mejor).
# 0 calles y aceras; 1 caminos de tierra y senderos; 2 red principal (autovías y similares).
CLASE_PIE_TRACK = {"track", "path", "bridleway", "cycleway"}
CLASE_PIE_PRINCIPAL = {"motorway", "motorway_link", "trunk", "trunk_link"}
# Enganche a varias aristas (enganchar_pie): nunca a la calzada de motorway ni trunk; a la de
# primary solo si no hay ninguna acera dibujada aparte (footway) cerca de la parada
CALZADAS_NUNCA = {"motorway", "motorway_link", "trunk", "trunk_link"}
CALZADAS_SIN_ENGANCHE = CALZADAS_NUNCA | {"primary", "primary_link"}
# Vías peatonales: un paso de peatones unido a alguna de ellas ya está conectado
PEATONAL = {"footway", "path", "pedestrian", "steps", "cycleway", "bridleway", "corridor", "living_street", "track"}
# Áreas peatonales (plazas: highway=pedestrian|footway con area=yes o multipolígonos, place=square,
# y parques o jardines cuyo nombre empieza por "Plaza", como en exportar_sitios._plaza): se cruzan
# por dentro y sus vértices se unen a las vías que tienen a esta distancia o menos (cruzar_areas)
TIPOS_AREA_PIE = {"pedestrian", "footway"}
UNION_AREA_M = 12.0
# Para que el grafo del móvil no crezca de más: las diagonales salen del polígono simplificado a
# esta tolerancia (las curvas tienen muchos vértices), y entre 2 uniones de un área hay al menos
# esta distancia (las esquinas bastan: se cruza en línea recta por dentro)
SIMPLIFICAR_AREA_M = 2.0
SEPARACION_UNIONES_M = 20.0
# Ids de los nodos y vías que se crean al cruzar las áreas (muy por encima de los de OSM)
ID_SINTETICO = 9_000_000_000_000


def clase_pie(highway) -> int:
    """Preferencia de una vía para enganchar una parada a pie (0 mejor, 2 peor).

    Una arista simplificada por osmnx puede juntar varias vías (lista de highway): cuenta
    la peor, porque no se sabe en qué trozo cae la parada (un sendero que acaba en una acera
    no es una acera).

    Parámetros:
        highway: valor de highway de la arista (texto, lista o None).
    """
    valores = highway if isinstance(highway, list) else [highway]
    return max(2 if h in CLASE_PIE_PRINCIPAL else 1 if h in CLASE_PIE_TRACK else 0 for h in valores)


def _bus_permitido(tags) -> bool:
    """True si la vía permite expresamente guaguas.

    bus/psv = yes|designated|permissive, o access = bus|psv (carril o vía solo bus).

    Parámetros:
        tags: etiquetas OSM (mapa clave -> valor).
    """
    return (tags.get("bus") in POSITIVOS or tags.get("psv") in POSITIVOS
            or tags.get("access") in ("bus", "psv"))


def _bus_prohibido(tags) -> bool:
    """True si la vía prohíbe expresamente las guaguas (bus=no, o psv=no sin bus=*).

    Parámetros:
        tags: etiquetas OSM (mapa clave -> valor).
    """
    if "bus" in tags:
        return tags["bus"] in NEGATIVOS
    return tags.get("psv") in NEGATIVOS


def es_via_guagua(tags) -> bool:
    """True si una guagua puede circular por la vía.

    - Con permiso expreso para guaguas (ver _bus_permitido) se acepta aunque el acceso
      general esté restringido (access/vehicle/motor_vehicle = no|private), y también en
      calles peatonales y pistas: así entran los carriles y vías solo bus.
    - Con bus=no (o psv=no sin bus=*) nunca.
    - Si no, se excluyen peatonales, pistas, caminos, aparcamientos y las de acceso
      restringido.

    Parámetros:
        tags: etiquetas OSM de la vía.
    """
    hw = tags.get("highway")
    if tags.get("area") == "yes" or _bus_prohibido(tags):
        return False
    bus = _bus_permitido(tags)
    if hw in ("pedestrian", "track"):
        return bus
    if hw not in VIAS_GUAGUA:
        return False
    if hw in ("busway", "bus_guideway"):
        return True
    if hw == "service" and tags.get("service") in SERVICIO_EXCLUIDO and not bus:
        return False
    if any(tags.get(k) in NEGATIVOS for k in ("access", "vehicle", "motor_vehicle")) and not bus:
        return False
    return True


def sentido_guagua(tags) -> str:
    """Sentido de circulación para una guagua: "yes" (el de la vía), "-1" (contrario) o "no" (ambos).

    Parámetros:
        tags: etiquetas OSM de la vía.
    """
    if tags.get("oneway:bus") == "no" or tags.get("oneway:psv") == "no":
        return "no"
    if any("opposite" in (tags.get(k) or "") for k in ("busway", "busway:left", "busway:right", "busway:both")):
        return "no"
    ow = tags.get("oneway")
    if ow in ("yes", "true", "1"):
        return "yes"
    if ow in ("-1", "reverse"):
        return "-1"
    if ow == "no":
        return "no"
    # Implícitos en OSM: rotondas y autopistas son de sentido único aunque no lo digan.
    if tags.get("junction") in ("roundabout", "circular") or tags.get("highway") == "motorway":
        return "yes"
    return "no"  # "reversible", "alternating" o sin etiqueta: se permiten los 2 sentidos


def es_via_pie(tags) -> bool:
    """True si se puede andar por la vía.

    Autopistas, autovías (trunk) sin acera y carriles bici solo si foot lo permite; nada
    con foot=no o acceso privado sin foot permitido.

    Parámetros:
        tags: etiquetas OSM de la vía.
    """
    hw = tags.get("highway")
    foot = tags.get("foot")
    if foot in NEGATIVOS or tags.get("area") == "yes" and hw not in ("pedestrian", "footway"):
        return False
    if tags.get("access") in NEGATIVOS and foot not in POSITIVOS:
        return False
    if hw in ("motorway", "motorway_link", "cycleway", "bridleway"):
        return foot in POSITIVOS
    if hw in ("trunk", "trunk_link"):
        # Acera "separate" = dibujada como footway aparte: se usa esa, no la calzada.
        return foot in POSITIVOS or tags.get("sidewalk") in ("both", "left", "right", "yes")
    return hw in VIAS_PIE


# ------------------------------------------------------------------ extracción


@dataclass
class ResumenExtraccion:
    """Número de vías y nodos escritos en cada red."""

    vias_guagua: int
    vias_pie: int
    nodos: int


def _dentro(lat: float, lon: float, bbox: list[float]) -> bool:
    """True si el punto está en el recorte (sur, oeste, norte, este).

    Parámetros:
        lat, lon: punto.
        bbox: [sur, oeste, norte, este].
    """
    return bbox[0] <= lat <= bbox[2] and bbox[1] <= lon <= bbox[3]


def _escribir_osm(ruta: Path, nodos: dict[int, tuple[float, float]], vias: list[tuple[int, list[int], dict]]) -> None:
    """Escribe un .osm (XML 0.6) mínimo que entiende osmnx.graph_from_xml.

    Parámetros:
        ruta: fichero destino.
        nodos: id -> (lat, lon) de los nodos usados.
        vias: (id, lista de nodos, etiquetas) de cada vía.
    """
    usados = {n for _, refs, _ in vias for n in refs}
    with open(ruta, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="rutas_guaguas">\n')
        for n in sorted(usados):
            lat, lon = nodos[n]
            f.write(f'<node id="{n}" lat="{lat:.7f}" lon="{lon:.7f}"/>\n')
        for wid, refs, tags in vias:
            f.write(f'<way id="{wid}">')
            f.write("".join(f'<nd ref="{r}"/>' for r in refs))
            # quoteattr escapa comillas, < y &: los valores vienen de OSM (texto libre)
            f.write("".join(f"<tag k={quoteattr(k)} v={quoteattr(v)}/>" for k, v in tags.items()))
            f.write("</way>\n")
        f.write("</osm>\n")


def extraer_redes(pbf: Path, bbox: list[float], xml_guagua: Path, xml_pie: Path) -> ResumenExtraccion:
    """Extrae del .pbf las 2 redes de Gran Canaria a ficheros .osm.

    Una vía entra si alguno de sus nodos está dentro del recorte. Solo se escriben las
    etiquetas que hacen falta: highway y oneway (ya normalizado para cada red).

    Parámetros:
        pbf: extracto de Geofabrik.
        bbox: [sur, oeste, norte, este].
        xml_guagua: salida de la red para guaguas.
        xml_pie: salida de la red a pie.
    """
    import osmium  # solo hace falta al extraer (los tests de caminos no lo necesitan)

    nodos: dict[int, tuple[float, float]] = {}
    bus: list[tuple[int, list[int], dict]] = []
    pie: list[tuple[int, list[int], dict]] = []
    fp = (osmium.FileProcessor(str(pbf), osmium.osm.NODE | osmium.osm.WAY).with_locations()
          .with_filter(osmium.filter.EntityFilter(osmium.osm.WAY))
          .with_filter(osmium.filter.KeyFilter("highway")))
    for via in fp:
        tags = {t.k: t.v for t in via.tags}
        g, p = es_via_guagua(tags), es_via_pie(tags)
        if not (g or p):
            continue
        refs, dentro = [], False
        for nd in via.nodes:
            if not nd.location.valid():
                continue  # nodo fuera del extracto
            lat, lon = nd.location.lat, nd.location.lon
            nodos[nd.ref] = (lat, lon)
            refs.append(nd.ref)
            dentro = dentro or _dentro(lat, lon, bbox)
        if not dentro or len(refs) < 2:
            continue
        if g:
            bus.append((via.id, refs, {"highway": tags["highway"], "oneway": sentido_guagua(tags)}))
        if p:
            pie.append((via.id, refs, {"highway": tags["highway"], "oneway": "no"}))
    pie += cruzar_areas(leer_areas_pie(pbf, bbox, nodos), nodos, pie)
    _escribir_osm(xml_guagua, nodos, bus)
    _escribir_osm(xml_pie, nodos, pie)
    return ResumenExtraccion(len(bus), len(pie), len({n for _, r, _ in bus + pie for n in r}))


def area_cruzable(tags, de_via: bool) -> str | None:
    """Si un área se puede cruzar andando por dentro y por qué.

    Parámetros:
        tags: etiquetas OSM del área.
        de_via: True si es una vía cerrada (sin area=yes, una vía highway cerrada es una calle en
            anillo, no una plaza); False si es un multipolígono.
    Devuelve:
        "via" (highway=pedestrian|footway: su contorno ya es una vía a pie), "plaza" (place=square o
        parque o jardín "Plaza ...": su contorno no está en la red) o None.
    """
    from pipeline.raptor_ref.geo import normalizar

    if tags.get("foot") in NEGATIVOS or (tags.get("access") in NEGATIVOS and tags.get("foot") not in POSITIVOS):
        return None
    if tags.get("highway") in TIPOS_AREA_PIE:
        return "via" if es_via_pie({**tags, "area": "yes"}) and (not de_via or tags.get("area") == "yes") else None
    nombre = normalizar(tags.get("name") or tags.get("name:es") or "")
    if nombre.startswith(("calle ", "avenida ")):
        return None
    if tags.get("place") == "square" or (tags.get("leisure") in ("park", "garden") and nombre.startswith(("plaza", "plazoleta"))):
        return "plaza"
    return None


def leer_areas_pie(pbf: Path, bbox: list[float], nodos: dict[int, tuple[float, float]]) -> list[dict]:
    """Áreas que se cruzan andando (area_cruzable), con alguno de sus vértices en el recorte.

    Parámetros:
        pbf: extracto (.osm.pbf o .osm).
        bbox: [sur, oeste, norte, este].
        nodos: id -> (lat, lon); se le añaden los vértices de las áreas.
    Devuelve:
        [{"id": id OSM, "de_via": bool (su contorno ya es una vía de la red a pie: vía cerrada
          highway=pedestrian|footway), "anillos": [[ref, ...] exterior, [ref, ...] huecos...]}],
          un elemento por anillo exterior.
    """
    import osmium

    areas = []
    fp = (osmium.FileProcessor(str(pbf)).with_areas(osmium.filter.KeyFilter("highway", "place", "leisure"))
          .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA)))
    for a in fp:
        tags = {t.k: t.v for t in a.tags}
        tipo = area_cruzable(tags, a.from_way())
        if tipo is None:
            continue
        for exterior in a.outer_rings():
            anillos = [exterior] + list(a.inner_rings(exterior))
            refs = [[nd.ref for nd in r] for r in anillos]
            if not any(_dentro(nd.lat, nd.lon, bbox) for nd in exterior):
                continue
            for r in anillos:
                for nd in r:
                    nodos[nd.ref] = (nd.lat, nd.lon)
            areas.append({"id": a.orig_id(), "de_via": a.from_way() and tipo == "via", "anillos": refs})
    return areas


def cruzar_areas(areas: list[dict], nodos: dict[int, tuple[float, float]],
                 vias: list[tuple[int, list[int], dict]], union_m: float = UNION_AREA_M,
                 separacion_m: float = SEPARACION_UNIONES_M) -> list[tuple[int, list[int], dict]]:
    """Hace transitables las áreas peatonales: diagonales por dentro y uniones a las vías de al lado.

    OSM dibuja muchas plazas como polígonos sin ninguna vía por dentro y sin compartir nodos con
    las calles: sin esto quedan fuera del grafo (cargar_grafo solo guarda la componente mayor) y
    los caminos las rodean. Por cada área:
      - si es un multipolígono, sus anillos pasan a ser vías (las vías cerradas ya lo son);
      - una triangulación de Delaunay restringida al polígono (con sus huecos), simplificado a
        SIMPLIFICAR_AREA_M, da las diagonales interiores: aristas rectas que no salen del área,
        unas n por área de n vértices (unir todos con todos serían n²: el grafo del móvil
        crecería demasiado);
      - los vértices que no comparten nodo con otra vía se unen con una recta al punto más
        cercano de otra vía a union_m o menos (nunca a la calzada de motorway ni trunk, ni a su
        propio anillo), de la unión más corta a la más larga y sin 2 uniones del área a menos de
        separacion_m; ese punto se inserta como nodo nuevo en la vía, que se corta ahí.

    Parámetros:
        areas: de leer_areas_pie().
        nodos: id -> (lat, lon); se le añaden los nodos nuevos.
        vias: vías a pie (id, nodos, etiquetas); se modifican in situ al insertar los nodos.
        union_m: distancia máxima de las uniones.
        separacion_m: distancia mínima entre los vértices de 2 uniones de la misma área.
    Devuelve:
        las vías nuevas (anillos de multipolígonos, diagonales y uniones).
    """
    import shapely
    from shapely.geometry import Polygon

    lat0 = 28.0
    kx, ky = 111320.0 * math.cos(math.radians(lat0)), 110574.0
    xy = lambda n: (nodos[n][1] * kx, nodos[n][0] * ky)  # noqa: E731 (proyección local, metros)
    sig = iter(range(ID_SINTETICO, ID_SINTETICO * 2))
    nuevas: list[tuple[int, list[int], dict]] = []

    # Anillos de los multipolígonos como vías; las vías de cada área (para no unirla a sí misma)
    vias_de_area: dict[int, set[int]] = {}
    for i, a in enumerate(areas):
        if a["de_via"]:
            vias_de_area[i] = {a["id"]}
        else:
            vias_de_area[i] = set()
            for r in a["anillos"]:
                wid = next(sig)
                nuevas.append((wid, list(r), {"highway": "pedestrian", "oneway": "no"}))
                vias_de_area[i].add(wid)
    todas = vias + nuevas

    # Segmentos a los que se puede unir un vértice (sin la calzada de la red principal)
    usos: dict[int, int] = {}
    for _, refs, _ in todas:
        for n in set(refs):
            usos[n] = usos.get(n, 0) + 1
    segs, dueno = [], []
    for w, (wid, refs, tags) in enumerate(todas):
        if tags.get("highway") in CALZADAS_NUNCA:
            continue
        for j in range(len(refs) - 1):
            segs.append(LineString([xy(refs[j]), xy(refs[j + 1])]))
            dueno.append((w, j))
    arbol = STRtree(segs)
    cortes: dict[int, list[tuple[int, float, int]]] = {}  # vía -> (segmento, t, nodo nuevo)

    for i, a in enumerate(areas):
        anillos = [[xy(n) for n in r] for r in a["anillos"]]
        try:
            poli = Polygon(anillos[0], anillos[1:])
        except ValueError:
            continue
        if not poli.is_valid or poli.area <= 0:
            continue  # polígono mal dibujado (se cruza consigo mismo): solo su contorno
        en_anillo = {(round(x, 2), round(y, 2)): n for r in a["anillos"] for n in r for x, y in [xy(n)]}
        lados = {frozenset(p) for r in a["anillos"] for p in zip(r, r[1:])}
        diagonales = set()
        simple = poli.simplify(SIMPLIFICAR_AREA_M, preserve_topology=True)
        if not simple.is_valid or simple.geom_type != "Polygon":
            simple = poli
        for tri in shapely.constrained_delaunay_triangles(simple).geoms:
            ps = [en_anillo.get((round(x, 2), round(y, 2))) for x, y in tri.exterior.coords[:3]]
            for u, v in ((ps[0], ps[1]), (ps[1], ps[2]), (ps[2], ps[0])):
                if u is not None and v is not None and u != v and frozenset((u, v)) not in lados:
                    diagonales.add(frozenset((u, v)))
        for d in diagonales:
            u, v = sorted(d)
            nuevas.append((next(sig), [u, v], {"highway": "pedestrian", "oneway": "no"}))

        # Uniones: cada vértice suelto, al punto más cercano de otra vía; los vértices que ya
        # comparten nodo con otra vía cuentan como uniones hechas (para la separación)
        hechas = [Point(xy(n)) for r in a["anillos"] for n in set(r) if usos.get(n, 0) > 1]
        candidatas = []
        for n in sorted({n for r in a["anillos"] for n in r}):
            if usos.get(n, 0) > 1:
                continue
            p = Point(xy(n))
            mejor = None
            for k in arbol.query(p, predicate="dwithin", distance=union_m):
                w, j = dueno[k]
                if todas[w][0] in vias_de_area[i]:
                    continue
                dist = segs[k].distance(p)
                if mejor is None or dist < mejor[0]:
                    mejor = (dist, k)
            if mejor is not None:
                candidatas.append((mejor[0], n, p, mejor[1]))
        for _, n, p, k in sorted(candidatas, key=lambda c: (c[0], c[1])):
            if any(p.distance(h) < separacion_m for h in hechas):
                continue
            hechas.append(p)
            w, j = dueno[k]
            seg = segs[k]
            t = seg.project(p)
            refs = todas[w][1]
            if t < 0.5:
                destino = refs[j]
            elif t > seg.length - 0.5:
                destino = refs[j + 1]
            else:
                q = seg.interpolate(t)
                destino = next(sig)
                nodos[destino] = (q.y / ky, q.x / kx)
                cortes.setdefault(w, []).append((j, t, destino))
            nuevas.append((next(sig), [n, destino], {"highway": "footway", "oneway": "no"}))

    # Los nodos nuevos entran en sus vías, en orden a lo largo de cada segmento
    for w, lista in cortes.items():
        refs = todas[w][1]
        por_seg: dict[int, list[tuple[float, int]]] = {}
        for j, t, n in lista:
            por_seg.setdefault(j, []).append((t, n))
        nuevo = []
        for j, r in enumerate(refs):
            nuevo.append(r)
            nuevo += [n for _, n in sorted(por_seg.get(j, []))]
        refs[:] = nuevo
    return nuevas


# ------------------------------------------------------------------ grafo


def normalizar_geometrias(G: nx.MultiDiGraph) -> None:
    """Garantiza que cada arista tiene 'geometry' orientada de u a v y 'length' > = 0.

    osmnx solo pone geometría a las aristas simplificadas; las demás son rectas.

    Parámetros:
        G: grafo proyectado (nodos con x, y en metros). Se modifica in situ.
    """
    for u, v, k, d in G.edges(keys=True, data=True):
        pu, pv = (G.nodes[u]["x"], G.nodes[u]["y"]), (G.nodes[v]["x"], G.nodes[v]["y"])
        geom = d.get("geometry")
        if geom is None:
            geom = LineString([pu, pv])
        else:
            ini = geom.coords[0]
            if math.dist(ini, pv) < math.dist(ini, pu):
                geom = LineString(list(geom.coords)[::-1])
        d["geometry"] = geom
        if "length" not in d:
            d["length"] = geom.length


def cargar_grafo(xml: Path, bidireccional: bool, crs: str) -> nx.MultiDiGraph:
    """Carga un .osm con osmnx, lo simplifica, lo proyecta a metros y normaliza geometrías.

    Parámetros:
        xml: fichero de extraer_redes().
        bidireccional: True para la red a pie (se ignora el sentido único).
        crs: CRS métrico (p. ej. "EPSG:32628").
    """
    import osmnx as ox

    G = ox.graph_from_xml(xml, bidirectional=bidireccional, simplify=True, retain_all=False)
    G = ox.project_graph(G, to_crs=crs)
    normalizar_geometrias(G)
    return G


def _gemela(G: nx.MultiDiGraph, u, v, k, d, ocupadas=frozenset()) -> object | None:
    """Clave de la arista v->u que es la misma vía en sentido contrario (o None).

    Parámetros:
        G: grafo.
        u, v, k: arista.
        d: datos de la arista.
        ocupadas: aristas (v, u, k2) que ya son gemelas de otra; no se repiten, porque
            2 aristas paralelas u->v iguales apuntarían a la misma gemela y al cortar
            la primera la segunda ya no existiría.
    """
    if not G.has_edge(v, u):
        return None
    for k2, d2 in G[v][u].items():
        if (v, u, k2) == (u, v, k) or (v, u, k2) in ocupadas:
            continue
        if abs(d2["length"] - d["length"]) < 0.5 and \
                math.dist(d2["geometry"].coords[0], d["geometry"].coords[-1]) < 0.5:
            return k2
    return None


def insertar_puntos(G: nx.MultiDiGraph, puntos: dict[str, tuple[float, float]], prefijo: str) -> dict[str, tuple[str, float]]:
    """Proyecta cada punto SOLO a la arista más cercana (ver insertar_candidatos).

    Parámetros:
        G: grafo proyectado y normalizado (se modifica in situ).
        puntos: id -> (x, y) en el mismo CRS que G.
        prefijo: prefijo de los nodos nuevos.
    Devuelve:
        id -> (nodo, distancia en metros del punto a la vía).
    """
    return {pid: lista[0] for pid, lista in insertar_candidatos(G, puntos, prefijo, 1, 0.0).items()}


def insertar_pie(G: nx.MultiDiGraph, puntos: dict[str, tuple[float, float]], prefijo: str,
                 radio_m: float, solo=None) -> dict[str, tuple[str, float]]:
    """Engancha cada parada a 1 arista de la red a pie con las reglas de enganche.

    Reglas (las mismas que usará el grafo peatonal del móvil):
    1. Solo aristas del componente conectado principal, nunca trozos aislados.
    2. Entre las aristas a <= radio_m: primero calles y aceras, luego track y senderos y
       por último la red principal (clase_pie); dentro del mismo tipo, la más cercana.
    3. Si no hay ninguna en el radio, la más cercana del componente principal.

    Parámetros:
        G: grafo a pie proyectado y normalizado (se modifica in situ).
        puntos: id -> (x, y) en el mismo CRS que G.
        prefijo: prefijo de los nodos nuevos.
        radio_m: radio de las candidatas (30 m).
        solo: función datos de arista -> bool: solo esas aristas pueden ser candidatas (None = todas).
    Devuelve:
        id -> (nodo, distancia en metros del punto a la vía).
    """
    r = insertar_candidatos(G, puntos, prefijo, 1, radio_m, prioridad=lambda d: clase_pie(d.get("highway")),
                            solo_principal=True, solo=solo)
    return {pid: lista[0] for pid, lista in r.items()}


def enganchar_pie(G: nx.MultiDiGraph, puntos: dict[str, tuple[float, float]], prefijo: str, radio_m: float,
                  radio_multi_m: float) -> dict[str, tuple[str, float]]:
    """Engancha cada parada a TODAS las aristas a pie a radio_multi_m o menos (o, si no hay
    ninguna, a 1 con las reglas de insertar_pie). Regla común del PC y del grafo del móvil.

    Cada parada es un nodo propio ("<prefijo><id>", en su posición) unido a un nodo sobre cada
    arista candidata por una arista recta que cuesta la distancia real de la parada a ese punto.
    Candidatas: aristas del componente conectado principal a radio_multi_m o menos, salvo la
    calzada de motorway y trunk (CALZADAS_NUNCA) y, si hay alguna acera dibujada aparte (arista
    footway) a radio_multi_m o menos de la parada, también la de primary. Así una parada junto a
    una primary sin acera se une a ella aunque tenga otras calles cerca. Sin ninguna candidata,
    se usa la regla de insertar_pie (1 arista, preferencia por tipo a radio_m) y la conexión
    cuesta 0, como antes.

    Parámetros:
        G: grafo a pie proyectado y normalizado (se modifica in situ).
        puntos: id -> (x, y) en el mismo CRS que G.
        prefijo: prefijo de los nodos nuevos.
        radio_m: radio de la regla de insertar_pie (30 m).
        radio_multi_m: radio del enganche a varias aristas (15 m).
    Devuelve:
        id -> (nodo de la parada, distancia a la vía más cercana de las enganchadas).
    """
    def tipos(d: dict) -> list:
        """Valores de highway de una arista (puede juntar varias vías)."""
        hw = d.get("highway")
        return hw if isinstance(hw, list) else [hw]

    def admitida_sin(prohibidas: set):
        """Filtro de aristas: False si la arista es (o incluye) una calzada prohibida."""
        return lambda d: not any(h in prohibidas for h in tipos(d))

    # Paradas con una acera dibujada aparte cerca (antes de cortar nada)
    principal = max(nx.weakly_connected_components(G), key=len) if len(G) else set()
    aceras = [d["geometry"] for u, v, d in G.edges(data=True) if u in principal and "footway" in tipos(d)]
    arbol = STRtree(aceras) if aceras else None
    con_acera = {pid for pid, (x, y) in puntos.items()
                 if arbol is not None and len(arbol.query(Point(x, y), predicate="dwithin", distance=radio_multi_m))}

    modos: dict[str, str] = {}
    r: dict[str, list[tuple[str, float]]] = {}
    for grupo, prohibidas in ((con_acera, CALZADAS_SIN_ENGANCHE), (set(puntos) - con_acera, CALZADAS_NUNCA)):
        if grupo:
            r |= insertar_candidatos(G, {p: puntos[p] for p in puntos if p in grupo}, f"{prefijo}c:", 1, radio_m,
                                     prioridad=lambda d: clase_pie(d.get("highway")), solo_principal=True,
                                     radio_multi_m=radio_multi_m, admitida=admitida_sin(prohibidas), modos=modos)
    salida = {}
    for pid, lista in r.items():
        x, y = puntos[pid]
        nodo = f"{prefijo}{pid}"
        G.add_node(nodo, x=x, y=y)
        for cand, dist in lista:
            largo = dist if modos[pid] == "varias" else 0.0
            geom = LineString([(x, y), (G.nodes[cand]["x"], G.nodes[cand]["y"])])
            G.add_edge(nodo, cand, length=largo, geometry=geom)
            G.add_edge(cand, nodo, length=largo, geometry=LineString(list(geom.coords)[::-1]))
        salida[pid] = (nodo, min(d for _, d in lista))
    return salida


def insertar_candidatos(G: nx.MultiDiGraph, puntos: dict[str, tuple[float, float]], prefijo: str,
                        max_candidatas: int, radio_m: float, prioridad=None,
                        solo_principal: bool = False, radio_multi_m: float = 0.0, admitida=None,
                        modos: dict[str, str] | None = None, solo=None) -> dict[str, list[tuple[str, float]]]:
    """Proyecta cada punto a sus aristas candidatas y las corta, creando un nodo por candidata.

    Candidatas: hasta `max_candidatas` aristas distintas a <= `radio_m` del punto, de la más
    cercana a la más lejana. Si no hay ninguna en el radio, solo la más cercana (sea cual
    sea su distancia). La candidata 0 es siempre la más cercana; su nodo se llama
    "<prefijo><id>" y los demás "<prefijo><id>#<k>".

    Si la arista tiene gemela (la misma vía en el otro sentido), se corta también, así el
    nodo sirve en los 2 sentidos. Varios puntos en la misma arista se encadenan en orden.
    Las candidatas se buscan en el grafo original, antes de cortar nada, así no dependen de
    qué otros puntos se inserten (la caché por par de paradas sigue siendo válida).

    Con `prioridad`, las candidatas del radio se ordenan por (prioridad, distancia) en vez de
    solo por distancia, así que la candidata 0 puede no ser la más cercana.

    Parámetros:
        G: grafo proyectado y normalizado (se modifica in situ).
        puntos: id -> (x, y) en el mismo CRS que G.
        prefijo: prefijo de los nodos nuevos (p. ej. "P:"), para que no choquen con los de OSM.
        max_candidatas: número máximo de aristas por punto.
        radio_m: distancia máxima de las candidatas (salvo la más cercana).
        prioridad: función datos de arista -> número (menor = mejor), o None.
        solo_principal: True para usar solo aristas del componente conectado más grande.
        radio_multi_m: si > 0, primero TODAS las aristas admitidas a esta distancia o menos
            (sin límite de número); solo si no hay ninguna, la regla de arriba.
        admitida: función datos de arista -> bool para el enganche a varias (None = todas).
        modos: si se da, id -> "varias" o "una" según la regla que se ha usado.
        solo: función datos de arista -> bool: solo esas aristas pueden ser candidatas, en
            cualquier regla (None = todas).
    Devuelve:
        id -> lista de (nodo, distancia en metros del punto a la vía), por distancia.
    """
    # Aristas "canónicas": de cada par de gemelas solo una, para no repartir puntos de la
    # misma vía entre las 2 (el índice espacial devolvería cualquiera de ellas).
    canon, gemelas = _canonicas(G, solo_principal, solo)
    geoms = [G.edges[e]["geometry"] for e in canon]
    arbol = STRtree(geoms)

    por_arista: dict[int, list[tuple[float, str]]] = {}   # arista -> (posición, nodo nuevo)
    resultado: dict[str, list[tuple[str, float]]] = {}
    for pid, (x, y) in puntos.items():
        p = Point(x, y)
        cerca = []
        if radio_multi_m > 0:
            cerca = sorted((float(geoms[int(i)].distance(p)), int(i))
                           for i in arbol.query(p, predicate="dwithin", distance=radio_multi_m)
                           if admitida is None or admitida(G.edges[canon[int(i)]]))
        varias = bool(cerca)
        if modos is not None:
            modos[pid] = "varias" if varias else "una"
        if not varias and (max_candidatas > 1 or prioridad is not None) and radio_m > 0:
            cerca = [(float(geoms[int(i)].distance(p)), int(i))
                     for i in arbol.query(p, predicate="dwithin", distance=radio_m)]
            clave = (lambda c: (prioridad(G.edges[canon[c[1]]]), c)) if prioridad else None
            cerca.sort(key=clave)
        if not cerca:  # ninguna en el radio (o solo se quiere la más cercana)
            idx, dist = arbol.query_nearest(p, return_distance=True)
            cerca = [(float(dist[0]), int(idx[0]))]
        resultado[pid] = []
        for k, (dist, i) in enumerate(cerca if varias else cerca[:max_candidatas]):
            nodo = f"{prefijo}{pid}" if k == 0 else f"{prefijo}{pid}#{k}"
            por_arista.setdefault(i, []).append((geoms[i].project(p), nodo))
            resultado[pid].append((nodo, dist))

    _cortar(G, canon, gemelas, por_arista)
    return resultado


def _canonicas(G: nx.MultiDiGraph, solo_principal: bool, solo=None) -> tuple[list, dict]:
    """Aristas "canónicas": de cada par de gemelas (la misma vía en los 2 sentidos) solo una.

    Parámetros:
        G: grafo.
        solo_principal: True para usar solo las del componente conectado más grande.
        solo: función datos de arista -> bool para quedarse solo con algunas (None = todas).
    Devuelve:
        (lista de (u, v, k), (u, v, k) canónica -> clave de su gemela v->u).
    """
    canon, gemelas = [], {}
    vistas = set()
    principal = max(nx.weakly_connected_components(G), key=len) if solo_principal and len(G) else None
    for u, v, k, d in G.edges(keys=True, data=True):
        if (u, v, k) in vistas or (principal is not None and u not in principal) or (solo is not None and not solo(d)):
            continue
        k2 = _gemela(G, u, v, k, d, vistas)
        if k2 is not None:
            vistas.add((v, u, k2))
            gemelas[(u, v, k)] = k2
        vistas.add((u, v, k))   # una canónica tampoco puede ser gemela de otra
        canon.append((u, v, k))
    return canon, gemelas


def _cortar(G: nx.MultiDiGraph, canon: list, gemelas: dict, por_arista: dict[int, list[tuple[float, str]]]) -> None:
    """Corta aristas canónicas (y sus gemelas) en los puntos pedidos, con un nodo nuevo en cada uno.

    Los trozos conservan los atributos de la arista (highway...) y una longitud proporcional.

    Parámetros:
        G: grafo (se modifica in situ).
        canon, gemelas: de _canonicas().
        por_arista: índice en canon -> [(posición a lo largo de la geometría, nombre del nodo nuevo)].
    """
    for i, lista in por_arista.items():
        u, v, k = canon[i]
        d = dict(G.edges[u, v, k])
        geom, largo = d["geometry"], d["geometry"].length
        resto = {c: x for c, x in d.items() if c not in ("geometry", "length")}
        lista.sort()
        cadena = [u] + [nodo for _, nodo in lista] + [v]
        cortes = [0.0] + [pos for pos, _ in lista] + [largo]
        for pos, nodo in lista:
            pt = geom.interpolate(pos)
            G.add_node(nodo, x=pt.x, y=pt.y)
        k2 = gemelas.get((u, v, k))
        G.remove_edge(u, v, k)
        if k2 is not None:
            G.remove_edge(v, u, k2)
        for a, b, c0, c1 in zip(cadena, cadena[1:], cortes, cortes[1:]):
            trozo = substring(geom, c0, c1) if c1 > c0 else LineString([geom.interpolate(c0)] * 2)
            # Longitud proporcional a la de osmnx (geodésica), para no mezclar medidas
            lon_trozo = d["length"] * (c1 - c0) / largo if largo > 0 else 0.0
            G.add_edge(a, b, **resto, length=lon_trozo, geometry=trozo)
            if k2 is not None:
                G.add_edge(b, a, **resto, length=lon_trozo, geometry=LineString(list(trozo.coords)[::-1]))


# ------------------------------------------------------------------ pasos de peatones


@dataclass
class PasosSueltos:
    """Pasos de peatones de OSM que pueden estar sin unir a la red peatonal.

    nodos: id -> (lat, lon) de los nodos highway=crossing que solo están en la calzada (en
        ninguna vía de PEATONAL).
    vias: (lista de ids de nodo, lista de (lat, lon), [extremo inicial suelto, final suelto])
        de cada vía footway=crossing; un extremo está suelto si ninguna otra vía lo usa.
    aceras: [(lat, lon)] de cada acera dibujada aparte (footway=sidewalk).
    """

    nodos: dict[int, tuple[float, float]]
    vias: list[tuple[list[int], list[tuple[float, float]], list[bool]]]
    aceras: list[list[tuple[float, float]]]


def leer_pasos(pbf: Path, bbox: list[float]) -> PasosSueltos:
    """Lee del .pbf los pasos de peatones que pueden estar sueltos (ver PasosSueltos).

    Parámetros:
        pbf: extracto de Geofabrik.
        bbox: [sur, oeste, norte, este].
    """
    import osmium

    cruces: dict[int, tuple[float, float]] = {}
    vias_de: dict[int, list[str]] = {}
    vias: list[tuple[list[int], list[tuple[float, float]]]] = []
    aceras: list[list[tuple[float, float]]] = []

    class Lector(osmium.SimpleHandler):
        """1.ª pasada: nodos crossing, vías que los usan y vías footway=crossing."""

        def node(self, n) -> None:
            """Guarda los nodos highway=crossing del recorte."""
            if n.tags.get("highway") == "crossing" and n.location.valid() and _dentro(n.location.lat, n.location.lon, bbox):
                cruces[n.id] = (n.location.lat, n.location.lon)

        def way(self, w) -> None:
            """Anota el highway de las vías que pasan por un cruce y guarda las footway=crossing y sidewalk."""
            hw = w.tags.get("highway")
            if not hw:
                return
            for x in w.nodes:
                if x.ref in cruces:
                    vias_de.setdefault(x.ref, []).append(hw)
            tipo = w.tags.get("footway")
            if hw == "footway" and tipo in ("crossing", "sidewalk") and es_via_pie(w.tags):
                try:
                    cs = [(x.lat, x.lon) for x in w.nodes]
                except osmium.InvalidLocationError:
                    return
                if len(cs) > 1 and _dentro(*cs[0], bbox):
                    if tipo == "crossing":
                        vias.append(([x.ref for x in w.nodes], cs))
                    else:
                        aceras.append(cs)

    Lector().apply_file(str(pbf), locations=True)
    extremos = {i for ids, _ in vias for i in (ids[0], ids[-1])}
    uso: dict[int, int] = dict.fromkeys(extremos, 0)

    class Uso(osmium.SimpleHandler):
        """2.ª pasada: cuántas vías usan cada extremo de un paso (contando la suya)."""

        def way(self, w) -> None:
            """Cuenta los extremos de pasos que usa esta vía."""
            if w.tags.get("highway"):
                for x in {x.ref for x in w.nodes}:
                    if x in uso:
                        uso[x] += 1

    Uso().apply_file(str(pbf))
    # Un extremo que es a la vez un nodo intermedio de la propia vía (vía cerrada) no está suelto
    sueltos = [[uso[ids[0]] < 2 and ids[0] not in ids[1:], uso[ids[-1]] < 2 and ids[-1] not in ids[:-1]]
               for ids, _ in vias]
    solo_calzada = {i: ll for i, ll in cruces.items()
                    if vias_de.get(i) and not any(h in PEATONAL for h in vias_de[i])}
    return PasosSueltos(solo_calzada, [(ids, cs, s) for (ids, cs), s in zip(vias, sueltos)], aceras)


@dataclass
class ResumenPasos:
    """Qué ha hecho conectar_pasos()."""

    nodos_sueltos: int = 0          # cruces solo en la calzada con acera aparte a radio_acera_m o menos
    nodos_2_lados: int = 0          # de ellos, unidos a una acera a cada lado
    nodos_1_lado: int = 0           # unidos solo a una (no hay acera al otro lado en el radio)
    vias_anadidas: int = 0          # vías footway=crossing que no estaban en el grafo
    extremos_sueltos: int = 0       # extremos sueltos de vías footway=crossing
    extremos_unidos: int = 0        # de ellos, unidos a una vía peatonal a radio_extremo_m o menos


def conectar_pasos(G: nx.MultiDiGraph, nodos: dict[int, tuple[float, float]],
                   vias: list[tuple[list[int], list[tuple[float, float]], list[bool]]],
                   aceras: list[list[tuple[float, float]]], radio_acera_m: float = 15.0, radio_extremo_m: float = 5.0,
                   prefijo: str = "X:") -> ResumenPasos:
    """Une a la red peatonal los pasos de peatones que OSM deja sueltos. Regla común del PC y del móvil.

    1. Vías footway=crossing que no están en el grafo (osmnx tira los componentes pequeños;
       se mira si hay una arista footway en su punto medio): se añaden, cortadas en los
       nodos suyos que sí están (p. ej. el de la calzada).
    2. Nodos highway=crossing que solo están en la calzada: si hay alguna acera dibujada
       aparte (footway=sidewalk) a radio_acera_m o menos, el nodo se une a la acera más
       cercana de cada lado de la calzada (a la arista footway del componente principal que
       pasa por el punto de la acera más cercano al nodo, a 1 m o menos). El lado es el
       signo del producto vectorial con la dirección de la calzada en el nodo. Si el nodo no
       está en el grafo (osmnx quita los nodos intermedios), se inserta en la calzada más
       cercana a 1 m o menos.
    3. Extremos sueltos de las vías footway=crossing: se unen a la vía peatonal (PEATONAL)
       más cercana a radio_extremo_m o menos, sin contar las aristas que ya tocan el extremo.

    Las uniones son aristas rectas en los 2 sentidos, con highway="crossing" (no cuentan
    como acera) y la distancia real como longitud. Todos los cortes se hacen a la vez, sobre
    las aristas del grafo antes de cortar, así el resultado no depende del orden.

    Parámetros:
        G: grafo a pie proyectado y normalizado (se modifica in situ).
        nodos: id OSM -> (x, y) de los cruces solo en la calzada (leer_pasos, proyectado).
        vias: (ids, [(x, y)], [inicio suelto, final suelto]) de las vías footway=crossing.
        aceras: [(x, y)] de cada acera dibujada aparte (footway=sidewalk).
        radio_acera_m: distancia máxima del cruce a la acera de cada lado.
        radio_extremo_m: distancia máxima de un extremo suelto a la vía peatonal.
        prefijo: prefijo de los nodos nuevos.
    """
    def tipos(d: dict) -> list:
        """Valores de highway de una arista (puede juntar varias vías)."""
        hw = d.get("highway")
        return hw if isinstance(hw, list) else [hw]

    def unir(a, b, largo: float) -> None:
        """Arista recta a <-> b con la longitud dada."""
        geom = LineString([(G.nodes[a]["x"], G.nodes[a]["y"]), (G.nodes[b]["x"], G.nodes[b]["y"])])
        G.add_edge(a, b, highway="crossing", length=largo, geometry=geom)
        G.add_edge(b, a, highway="crossing", length=largo, geometry=LineString(list(geom.coords)[::-1]))

    res = ResumenPasos()
    # 1. Vías que faltan: tramos entre sus nodos que ya están en el grafo (y los extremos)
    todas = [d for _, _, d in G.edges(data=True)]
    arbol_g = STRtree([d["geometry"] for d in todas]) if todas else None
    for ids, xy, _ in vias:
        medio = LineString(xy).interpolate(0.5, normalized=True)
        if arbol_g is not None and any("footway" in tipos(todas[int(i)])
                                       for i in arbol_g.query(medio, predicate="dwithin", distance=0.5)):
            continue
        res.vias_anadidas += 1
        for i in (0, len(ids) - 1):
            if ids[i] not in G:
                G.add_node(ids[i], x=xy[i][0], y=xy[i][1])
        anclas = [i for i, n in enumerate(ids) if n in G]
        for i, j in zip(anclas, anclas[1:]):
            if ids[i] == ids[j]:
                continue
            geom = LineString(xy[i:j + 1])
            G.add_edge(ids[i], ids[j], highway="footway", length=geom.length, geometry=geom)
            G.add_edge(ids[j], ids[i], highway="footway", length=geom.length,
                       geometry=LineString(list(geom.coords)[::-1]))

    canon, gemelas = _canonicas(G, solo_principal=False)
    principal = max(nx.weakly_connected_components(G), key=len) if len(G) else set()
    geoms = [G.edges[e]["geometry"] for e in canon]
    arbol = STRtree(geoms)
    por_arista: dict[int, list[tuple[float, str]]] = {}
    uniones: list[tuple[object, str, float]] = []    # (nodo, nodo nuevo sobre una arista, metros)
    nuevos: dict[str, tuple[float, float]] = {}       # nodos de cruce sin arista donde cortar

    def pedir(i: int, p: Point, nombre: str) -> None:
        """Pide un corte de la arista canónica i en el punto más cercano a p."""
        por_arista.setdefault(i, []).append((geoms[i].project(p), nombre))

    # 2. Cruces solo en la calzada
    lineas_acera = [LineString(a) for a in aceras if len(a) > 1]
    arbol_ac = STRtree(lineas_acera) if lineas_acera else None
    for nid, (x, y) in nodos.items():
        p = Point(x, y)
        cerca = [] if arbol_ac is None else sorted(
            (float(lineas_acera[int(i)].distance(p)), int(i)) for i in arbol_ac.query(p, predicate="dwithin", distance=radio_acera_m))
        # Punto de cada acera cercana y la arista footway del grafo que pasa por él
        puntos_acera = []
        for dist, j in cerca:
            q = lineas_acera[j].interpolate(lineas_acera[j].project(p))
            bajo = sorted((float(geoms[int(i)].distance(q)), int(i)) for i in arbol.query(q, predicate="dwithin", distance=1.0)
                          if canon[int(i)][0] in principal and "footway" in tipos(G.edges[canon[int(i)]]))
            if bajo:
                puntos_acera.append((dist, q, bajo[0][1]))
        if not puntos_acera:
            continue
        res.nodos_sueltos += 1
        # Dirección de la calzada en el cruce: la arista no peatonal más cercana (a 1 m o menos)
        calzadas = sorted((float(geoms[int(i)].distance(p)), int(i)) for i in arbol.query(p, predicate="dwithin", distance=1.0)
                          if not any(h in PEATONAL or h == "crossing" for h in tipos(G.edges[canon[int(i)]])))
        if nid in G:
            nodo = nid
        else:
            nodo = f"{prefijo}{nid}"
            if calzadas:
                pedir(calzadas[0][1], p, nodo)
            else:
                nuevos[nodo] = (x, y)
        if calzadas:
            g = geoms[calzadas[0][1]]
            s = g.project(p)
            a, b = g.interpolate(max(s - 1, 0)), g.interpolate(min(s + 1, g.length))
            tx, ty = b.x - a.x, b.y - a.y
        else:
            tx = ty = 0.0
        mejor: dict[int, tuple[float, Point, int]] = {}
        for dist, q, i in puntos_acera:
            lado = 1 if tx * (q.y - y) - ty * (q.x - x) >= 0 else -1
            if lado not in mejor:
                mejor[lado] = (dist, q, i)
        for lado, (dist, q, i) in mejor.items():
            fin = f"{prefijo}{nid}/{lado}"
            pedir(i, q, fin)
            uniones.append((nodo, fin, dist))
        if len(mejor) == 2:
            res.nodos_2_lados += 1
        else:
            res.nodos_1_lado += 1

    # 3. Extremos sueltos de las vías footway=crossing
    for ids, xy, sueltos in vias:
        for extremo, suelto in ((0, sueltos[0]), (-1, sueltos[1])):
            nid, p = ids[extremo], Point(*xy[extremo])
            # Fuera del grafo: ya no está suelto (p. ej. una unión de una plaza, cruzar_areas, llega
            # a él y osmnx lo ha quitado al simplificar, por quedar con grado 2)
            if not suelto or nid not in G:
                continue
            res.extremos_sueltos += 1
            cerca = sorted((float(geoms[int(i)].distance(p)), int(i))
                           for i in arbol.query(p, predicate="dwithin", distance=radio_extremo_m)
                           if nid not in canon[int(i)][:2] and not set(canon[int(i)][:2]) & set(ids)
                           and any(h in PEATONAL for h in tipos(G.edges[canon[int(i)]])))
            if cerca:
                dist, i = cerca[0]
                fin = f"{prefijo}e{nid}"
                pedir(i, p, fin)
                uniones.append((nid, fin, dist))
                res.extremos_unidos += 1

    for nodo, (x, y) in nuevos.items():
        G.add_node(nodo, x=x, y=y)
    _cortar(G, canon, gemelas, por_arista)
    for a, b, dist in uniones:
        unir(a, b, dist)
    return res


def anadir_enlaces(G: nx.MultiDiGraph, enlaces: list[tuple[object, object, float]],
                   radio_m: float = 30.0, prefijo: str = "E:") -> None:
    """Añade al grafo enlaces a pie puestos a mano (pasos que OSM no tiene). Regla común del PC y del móvil.

    Cada extremo es un nodo que ya está en el grafo (p. ej. el de una parada enganchada) o
    un punto (x, y), que se engancha con la regla de insertar_pie a una vía de verdad (nunca a
    la conexión de una parada ni a otro enlace). El enlace es una arista
    recta en los 2 sentidos, con highway="enlace" y la longitud dada (manda sobre OSM: si es
    más corta que el camino por calles, los caminos la usan).

    Parámetros:
        G: grafo a pie proyectado y normalizado (se modifica in situ).
        enlaces: (extremo a, extremo b, metros); extremo = nodo de G o tupla (x, y).
        radio_m: radio de la regla de insertar_pie para los puntos.
        prefijo: prefijo de los nodos nuevos.
    """
    puntos = {f"{i}{lado}": e for i, (a, b, _) in enumerate(enlaces) for lado, e in (("a", a), ("b", b))
              if isinstance(e, tuple)}
    enganche = insertar_pie(G, puntos, prefijo, radio_m,
                            solo=lambda d: d.get("highway") not in (None, "enlace")) if puntos else {}
    for i, (a, b, metros) in enumerate(enlaces):
        na = enganche[f"{i}a"][0] if isinstance(a, tuple) else a
        nb = enganche[f"{i}b"][0] if isinstance(b, tuple) else b
        geom = LineString([(G.nodes[na]["x"], G.nodes[na]["y"]), (G.nodes[nb]["x"], G.nodes[nb]["y"])])
        G.add_edge(na, nb, highway="enlace", length=metros, geometry=geom)
        G.add_edge(nb, na, highway="enlace", length=metros, geometry=LineString(list(geom.coords)[::-1]))


def anadir_caminos(G: nx.MultiDiGraph, caminos: list[list[tuple[float, float]]], radio_m: float = 30.0,
                   prefijo: str = "C:") -> list[int]:
    """Añade al grafo caminos a pie puestos a mano que OSM no tiene, con su trazado (pasillos entre
    edificios, atajos por un parque): una arista footway en los 2 sentidos por camino. A
    diferencia de los enlaces (anadir_enlaces), se añaden antes de enganchar las paradas y de
    marcar las vías candidatas (grafo_peatonal.etiquetar_vias), así que valen como una acera
    más: un punto libre o una parada se pueden enganchar a ellos.

    Cada extremo se une con una recta a la vía de verdad más cercana a radio_m o menos (regla de
    insertar_pie); a más, el extremo se queda sin salida.

    Parámetros:
        G: grafo a pie proyectado y normalizado (se modifica in situ).
        caminos: [(x, y), ...] de cada camino, 2 puntos o más.
        radio_m: distancia máxima de la unión de cada extremo.
        prefijo: prefijo de los nodos nuevos.
    Devuelve:
        los caminos con algún extremo sin unir (índices).
    """
    puntos = {f"{i}{lado}": c[0 if lado == "a" else -1] for i, c in enumerate(caminos) for lado in ("a", "b")}
    enganche = insertar_pie(G, puntos, prefijo, radio_m,
                            solo=lambda d: d.get("highway") not in (None, "enlace")) if puntos else {}
    sueltos = []
    for i, c in enumerate(caminos):
        extremos = []
        for lado, p in (("a", c[0]), ("b", c[-1])):
            nodo, dist = enganche[f"{i}{lado}"]
            if dist > radio_m:
                nodo = f"{prefijo}{i}{lado}"
                G.add_node(nodo, x=p[0], y=p[1])
                sueltos.append(i)
            extremos.append(nodo)
        na, nb = extremos
        geom = LineString([(G.nodes[na]["x"], G.nodes[na]["y"]), *c, (G.nodes[nb]["x"], G.nodes[nb]["y"])])
        G.add_edge(na, nb, highway="footway", length=geom.length, geometry=geom)
        G.add_edge(nb, na, highway="footway", length=geom.length, geometry=LineString(list(geom.coords)[::-1]))
    return sorted(set(sueltos))


def camino(G: nx.MultiDiGraph, a, b) -> tuple[float, list[tuple[float, float]]] | None:
    """Camino más corto de a a b por longitud: (metros, coordenadas x, y) o None si no hay.

    Parámetros:
        G: grafo con 'length' y 'geometry' en cada arista.
        a, b: nodos de origen y destino.
    """
    try:
        largo, nodos = nx.bidirectional_dijkstra(G, a, b, weight="length")
    except nx.NetworkXNoPath:
        return None
    return largo, geometria_de_nodos(G, nodos)


def geometria_de_nodos(G: nx.MultiDiGraph, nodos: list) -> list[tuple[float, float]]:
    """Une las geometrías de las aristas de un camino (la más corta si hay paralelas).

    Parámetros:
        G: grafo.
        nodos: secuencia de nodos del camino.
    """
    if len(nodos) == 1:
        n = G.nodes[nodos[0]]
        return [(n["x"], n["y"]), (n["x"], n["y"])]
    coords: list[tuple[float, float]] = []
    for a, b in zip(nodos, nodos[1:]):
        d = min(G[a][b].values(), key=lambda e: e["length"])
        trozo = list(d["geometry"].coords)
        coords.extend(trozo if not coords else trozo[1:])
    return coords
