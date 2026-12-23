"""Distancias y trazados por carretera (fase 3).

- Operador sin recorridos publicados: camino más corto por la red de guaguas de OSM entre cada par de paradas
  consecutivas (calcular_tramos), cacheado por par de paradas en
  datos/osm/cache_tramos_guagua.json. Si el camino es más de `factor_maximo` veces la línea
  recta, o no existe, el tramo se marca para revisar y se usa la línea recta.
- Municipales: distancia entre paradas medida sobre su propio shapes.txt
  (distancias_en_shape), para calibrar las velocidades con la misma medida.
- Utilidades: polilíneas codificadas (formato de Google, precisión 1e-6) y simplificación.
"""

from __future__ import annotations

import hashlib
import json
import math
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pipeline.config import ruta_proyecto
from pipeline.raptor_ref.geo import haversine_m

# Súbelas si cambian los filtros de osm_red.py, la proyección de paradas o el formato de la
# caché de esa red: invalidan su .osm extraído y su caché de caminos (y solo los suyos).
#   guagua 2: filtro con bus=no / access=bus|psv / pistas con bus, candidatas por parada.
#   pie 3: áreas peatonales y plazas (place=square, jardines "Plaza ...") cruzadas por dentro y unidas
#          a las calles (osm_red.cruzar_areas).
VERSIONES_RED = {"guagua": 2, "pie": 3}
M_POR_GRADO_LAT = 110574.0
M_POR_GRADO_LON_ECUADOR = 111320.0


# ------------------------------------------------------------------ polilíneas


def codificar_polilinea(puntos: list[tuple[float, float]], precision: int = 6) -> str:
    """Codifica (lat, lon) en el formato de polilínea de Google (con la precisión indicada).

    Parámetros:
        puntos: lista de (lat, lon).
        precision: decimales (6 = ~0,1 m).
    """
    f = 10 ** precision
    salida, plat, plon = [], 0, 0
    for lat, lon in puntos:
        ilat, ilon = round(lat * f), round(lon * f)
        for delta in (ilat - plat, ilon - plon):
            v = ~(delta << 1) if delta < 0 else delta << 1
            while v >= 0x20:
                salida.append(chr((0x20 | (v & 0x1F)) + 63))
                v >>= 5
            salida.append(chr(v + 63))
        plat, plon = ilat, ilon
    return "".join(salida)


def decodificar_polilinea(texto: str, precision: int = 6) -> list[tuple[float, float]]:
    """Inversa de codificar_polilinea.

    Parámetros:
        texto: polilínea codificada.
        precision: la misma usada al codificar.
    """
    f = 10 ** precision
    puntos, i, lat, lon = [], 0, 0, 0
    while i < len(texto):
        valores = []
        for _ in range(2):
            res, desp = 0, 0
            while True:
                b = ord(texto[i]) - 63
                i += 1
                res |= (b & 0x1F) << desp
                desp += 5
                if b < 0x20:
                    break
            valores.append(~(res >> 1) if res & 1 else res >> 1)
        lat, lon = lat + valores[0], lon + valores[1]
        puntos.append((lat / f, lon / f))
    return puntos


def longitud_m(puntos: list[tuple[float, float]]) -> float:
    """Longitud de una polilínea (lat, lon) en metros.

    Parámetros:
        puntos: lista de (lat, lon).
    """
    return sum(haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(puntos, puntos[1:]))


# ------------------------------------------------------------------ recorridos publicados (shapes.txt)


def _xy(lat: float, lon: float, lat0: float) -> tuple[float, float]:
    """Proyección equirectangular local en metros (error despreciable en una isla).

    Parámetros:
        lat, lon: punto.
        lat0: latitud de referencia.
    """
    return lon * M_POR_GRADO_LON_ECUADOR * math.cos(math.radians(lat0)), lat * M_POR_GRADO_LAT


def distancias_en_shape(shape: list[tuple[float, float]], paradas: list[tuple[float, float]],
                        max_dist_m: float, holgura_m: float = 20.0) -> list[float | None]:
    """Posición (m desde el inicio del shape) de cada parada, avanzando siempre hacia delante.

    Cada parada se proyecta sobre los segmentos a partir de donde quedó la anterior. Para no
    saltarse una pasada en rutas con bucles, se elige el PRIMER segmento cuya distancia a la
    parada sea como mucho `holgura_m` peor que la mejor. Las paradas a más de `max_dist_m`
    del shape devuelven None (y no hacen avanzar).

    Parámetros:
        shape: puntos (lat, lon) del shape en orden.
        paradas: (lat, lon) de cada parada del viaje, en orden.
        max_dist_m: distancia máxima parada-shape.
        holgura_m: tolerancia para preferir una pasada anterior.
    """
    if len(shape) < 2:
        return [None] * len(paradas)
    lat0 = shape[0][0]
    pts = [_xy(la, lo, lat0) for la, lo in shape]
    acum = [0.0]
    for a, b in zip(pts, pts[1:]):
        acum.append(acum[-1] + math.dist(a, b))
    salida: list[float | None] = []
    seg_ini, pos_min = 0, 0.0
    for la, lo in paradas:
        px, py = _xy(la, lo, lat0)
        cand = []
        for j in range(seg_ini, len(pts) - 1):
            (ax, ay), (bx, by) = pts[j], pts[j + 1]
            dx, dy = bx - ax, by - ay
            l2 = dx * dx + dy * dy
            t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
            pos = acum[j] + t * math.sqrt(l2)
            if pos < pos_min:
                continue
            cand.append((math.hypot(px - ax - t * dx, py - ay - t * dy), j, pos))
        if not cand:
            salida.append(None)
            continue
        mejor = min(c[0] for c in cand)
        if mejor > max_dist_m:
            salida.append(None)
            continue
        d, j, pos = next(c for c in cand if c[0] <= mejor + holgura_m)
        salida.append(pos)
        seg_ini, pos_min = j, pos
    return salida


# ------------------------------------------------------------------ recorridos por carretera


@dataclass
class Tramo:
    """Tramo entre 2 paradas consecutivas de un operador sin recorridos publicados."""

    desde: str
    hasta: str
    recta_m: float
    carretera_m: float | None            # None = no hay camino por la red de guaguas
    coords: list[tuple[float, float]]    # (lat, lon) del camino por carretera (vacío si no hay)
    dist_via_desde_m: float = 0.0        # distancia de cada parada a la vía donde se proyectó
    dist_via_hasta_m: float = 0.0
    usa_recta: bool = False
    motivo: str = ""                     # "" = correcto; si no, por qué se marca para revisar
    cand_desde: int = 0                  # candidata (arista) elegida para cada parada; 0 = la más cercana
    cand_hasta: int = 0

    @property
    def clave(self) -> tuple[str, str, int, int]:
        """(desde, hasta, candidata desde, candidata hasta): identifica el camino concreto."""
        return self.desde, self.hasta, self.cand_desde, self.cand_hasta

    def distancia_tiempo(self, factor_respaldo: float) -> float:
        """Distancia (m) con la que se estima el tiempo del tramo.

        Por carretera si es válida; si no, la línea recta multiplicada por el desvío típico
        (`factor_respaldo`), porque las velocidades ya están medidas por carretera.

        Parámetros:
            factor_respaldo: mediana de carretera / línea recta de los tramos válidos.
        """
        return self.recta_m * factor_respaldo if self.usa_recta else self.carretera_m

    def geometria(self, a: tuple[float, float], b: tuple[float, float]) -> list[tuple[float, float]]:
        """Puntos (lat, lon) del trazado: el camino OSM, o la recta entre las paradas.

        Parámetros:
            a, b: coordenadas de las paradas de inicio y fin.
        """
        return [a, b] if self.usa_recta or not self.coords else self.coords


def leer_aceptados(ct: dict[str, Any]) -> set[tuple[str, str]]:
    """Pares (origen, destino) de [osm.trazados] tramos_aceptados.

    Lanza ValueError si algún elemento no es un par de stop_id, para que una errata en
    la configuración no se ignore en silencio.

    Parámetros:
        ct: sección [osm.trazados] de la configuración.
    """
    aceptados = set()
    for par in ct.get("tramos_aceptados", []):
        if not (isinstance(par, list) and len(par) == 2 and all(isinstance(x, str) and x for x in par)):
            raise ValueError(f"[osm.trazados] tramos_aceptados: {par!r} no es un par [\"origen\", \"destino\"]")
        aceptados.add((par[0], par[1]))
    return aceptados


def evaluar_tramo(t: Tramo, factor_maximo: float, dist_aviso_m: float,
                  aceptados: set[tuple[str, str]] = frozenset(), desvio_minimo_m: float = 0.0) -> None:
    """Decide si el tramo usa la línea recta y si se marca para revisar (in situ).

    Un tramo aceptado a mano con camino por carretera usa siempre ese camino y no se
    marca (ni por el factor ni por la distancia de las paradas a la vía).

    Parámetros:
        t: tramo.
        factor_maximo: carretera > esto x línea recta -> línea recta y revisión.
        dist_aviso_m: parada más lejos de esto de una vía para guaguas -> revisión.
        aceptados: pares (stop_id origen, stop_id destino) aceptados a mano.
        desvio_minimo_m: la regla del factor solo marca si, además, la carretera supera
            la línea recta en más de estos metros (un rodeo corto en una calle no importa).
    """
    motivos = []
    t.usa_recta = False
    aceptado = (t.desde, t.hasta) in aceptados
    if t.carretera_m is None:
        t.usa_recta = True
        motivos.append("sin camino por carretera" + (" (está en tramos_aceptados, pero no hay camino)"
                                                      if aceptado else ""))
    elif aceptado:
        t.motivo = ""
        return
    # max(recta, 1): paradas en el mismo punto (andenes) no deben dar un cociente infinito
    elif t.carretera_m > factor_maximo * max(t.recta_m, 1.0) and t.carretera_m - t.recta_m > desvio_minimo_m:
        t.usa_recta = True
        motivos.append(f"por carretera {t.carretera_m:.0f} m = {t.carretera_m / max(t.recta_m, 1.0):.1f} "
                       f"x la línea recta ({t.recta_m:.0f} m)")
    for nombre, d in (("de salida", t.dist_via_desde_m), ("de llegada", t.dist_via_hasta_m)):
        if d > dist_aviso_m:
            motivos.append(f"parada {nombre} a {d:.0f} m de una vía para guaguas")
    t.motivo = "; ".join(motivos)


@dataclass
class ResultadoTramos:
    """Tramos calculados y estadísticas del cálculo."""

    tramos: dict[tuple[str, str, int, int], Tramo]    # por Tramo.clave
    por_patron: list[list[tuple[str, str, int, int]]] = field(default_factory=list)
    nuevos: int = 0
    de_cache: int = 0
    segundos: float = 0.0
    segundos_grafo: float = 0.0
    factor_respaldo: float = 1.0
    avisos: list[str] = field(default_factory=list)

    @property
    def marcados(self) -> list[Tramo]:
        """Tramos con motivo de revisión."""
        return [t for t in self.tramos.values() if t.motivo]


def firma_osm(pbf: Path, extra: str, red: str = "guagua") -> str:
    """Identificador de la red + extracto + parámetros: si cambia, la caché no vale.

    Parámetros:
        pbf: extracto (se usa el MD5 guardado al lado si existe).
        extra: parámetros que afectan al resultado.
        red: "guagua" o "pie" (cada una con su versión en VERSIONES_RED).
    """
    lado = pbf.with_name(pbf.name + ".md5")
    md5 = lado.read_text(encoding="utf-8").strip() if lado.exists() else hashlib.md5(pbf.read_bytes()).hexdigest()
    return f"{red}-v{VERSIONES_RED[red]}|{md5}|{extra}"


def clave_par(a: str, b: str, ca: tuple[float, float], cb: tuple[float, float]) -> str:
    """Clave de caché: IDs y coordenadas (si se mueve una parada, se recalcula).

    Parámetros:
        a, b: stop_id de inicio y fin.
        ca, cb: sus coordenadas.
    """
    return f"{a}|{b}|{ca[0]:.6f},{ca[1]:.6f}|{cb[0]:.6f},{cb[1]:.6f}"


def leer_cache(ruta: Path, firma: str) -> dict[str, Any]:
    """Lee una caché JSON; vacía si no existe o es de otro extracto o parámetros.

    Parámetros:
        ruta: fichero de caché.
        firma: firma esperada.
    """
    if ruta.exists():
        try:
            datos = json.loads(ruta.read_text(encoding="utf-8"))
            if datos.get("firma") == firma:
                return datos["elementos"]
        except (ValueError, KeyError):
            pass  # caché corrupta: se recalcula
    return {}


def guardar_cache(ruta: Path, firma: str, elementos: dict[str, Any]) -> None:
    """Escribe la caché (primero a un temporal, para no dejarla a medias).

    Parámetros:
        ruta: fichero de caché.
        firma: firma del extracto y parámetros.
        elementos: clave -> datos.
    """
    tmp = ruta.with_suffix(".tmp")
    tmp.write_text(json.dumps({"firma": firma, "elementos": elementos}, ensure_ascii=False), encoding="utf-8")
    tmp.replace(ruta)


def extracto_vigente(config: dict[str, Any]) -> Path | None:
    """El .osm.pbf más reciente de datos/crudo/osm (o None si no se ha descargado).

    Parámetros:
        config: configuración cargada.
    """
    lista = sorted((ruta_proyecto(config["rutas"]["crudo"]) / "osm").glob("*.osm.pbf"))
    return lista[-1] if lista else None


def red_osm(config: dict[str, Any], pbf: Path, cual: str):
    """Extrae (si hace falta) y carga la red "guagua" o "pie" de OSM.

    Los .osm extraídos se guardan en la carpeta de trabajo con el MD5 en el nombre.

    Parámetros:
        config: configuración cargada.
        pbf: extracto.
        cual: "guagua" o "pie".
    """
    from pipeline.osm_red import cargar_grafo, extraer_redes

    co = config["osm"]
    trabajo = ruta_proyecto(co["carpeta_trabajo"])
    trabajo.mkdir(parents=True, exist_ok=True)
    marca = firma_osm(pbf, "").split("|")[1][:10]
    xml = {n: trabajo / f"red_{n}_v{v}_{marca}.osm" for n, v in VERSIONES_RED.items()}
    if not xml[cual].exists():
        for viejo in trabajo.glob("red_*.osm"):
            if viejo not in xml.values():
                viejo.unlink()  # de otra versión o de otro extracto
        extraer_redes(pbf, co["bbox"], xml["guagua"], xml["pie"])
    return cargar_grafo(xml[cual], cual == "pie", co["crs_metrico"])


def proyector(crs: str):
    """Funciones (lat, lon) -> (x, y) y (x, y) -> (lat, lon) para el CRS métrico.

    Parámetros:
        crs: p. ej. "EPSG:32628".
    """
    from pyproj import Transformer

    ida = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    vuelta = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    return (lambda lat, lon: ida.transform(lon, lat)), (lambda x, y: tuple(reversed(vuelta.transform(x, y))))


def simplificar_xy(coords: list[tuple[float, float]], tolerancia_m: float) -> list[tuple[float, float]]:
    """Douglas-Peucker sobre coordenadas en metros (conserva extremos).

    Parámetros:
        coords: puntos (x, y).
        tolerancia_m: tolerancia en metros.
    """
    from shapely.geometry import LineString

    if len(coords) < 3:
        return list(coords)
    return list(LineString(coords).simplify(tolerancia_m, preserve_topology=False).coords)


def elegir_candidatas(secuencia: list[str], n_cand: dict[str, int],
                      largo: dict[tuple[str, str], dict[tuple[int, int], float | None]],
                      dist_via: dict[str, list[float]]) -> list[int]:
    """Candidata de cada parada de un patrón que da el recorrido total más corto.

    Programación dinámica (Viterbi) sobre la secuencia: la candidata de una parada es la
    misma como destino de un tramo y como origen del siguiente, así el trazado es continuo.

    El recorrido de cada tramo cuenta desde la parada, no desde la vía: camino por la red +
    distancia de la parada de salida a su vía + la de la de llegada a la suya. Sin eso, una
    vía a 20 m que ahorra 12 m de camino "ganaría" y 2 paradas cercanas podrían acabar
    proyectadas en el mismo punto (tramo de 0 m, error del validador GTFS).
    Un tramo sin camino cuesta una penalización enorme, para que solo se elija si no queda
    otra. Empates: menor suma de distancias parada-vía.

    Parámetros:
        secuencia: stop_id del patrón, en orden.
        n_cand: stop_id -> número de candidatas.
        largo: (a, b) -> {(candidata a, candidata b): metros o None}.
        dist_via: stop_id -> distancia de cada candidata a la parada.
    """
    sin_camino = 1e9
    # coste[i] = (metros acumulados, distancia a la vía acumulada) terminando en la candidata i
    coste = [(0.0, dist_via[secuencia[0]][i]) for i in range(n_cand[secuencia[0]])]
    atras: list[list[int]] = []
    for a, b in zip(secuencia, secuencia[1:]):
        nuevo, desde = [], []
        for j in range(n_cand[b]):
            opciones = []
            for i in range(n_cand[a]):
                m = largo[(a, b)].get((i, j))
                tramo = (sin_camino if m is None else m) + dist_via[a][i] + dist_via[b][j]
                opciones.append(((coste[i][0] + tramo, coste[i][1] + dist_via[b][j]), i))
            mejor, i = min(opciones)
            nuevo.append(mejor)
            desde.append(i)
        coste = nuevo
        atras.append(desde)
    j = min(range(len(coste)), key=lambda k: coste[k])
    elegidas = [j]
    for desde in reversed(atras):
        j = desde[j]
        elegidas.append(j)
    return elegidas[::-1]


def calcular_tramos(secuencias: list[list[str]], paradas: dict[str, tuple[float, float]],
                    config: dict[str, Any], pbf: Path | None) -> ResultadoTramos:
    """Calcula (o lee de la caché) los tramos por carretera de cada patrón.

    1. Cada parada se proyecta a hasta `candidatas_max` aristas aptas para guaguas a
       <= `radio_candidatas_m` (osm_red.insertar_candidatos).
    2. Para cada par de paradas consecutivas se calcula el camino entre todas las
       combinaciones de candidatas; se cachea por par de paradas.
    3. En cada patrón se elige una candidata por parada (elegir_candidatas).
    El grafo solo se carga si hay algún par que no esté en la caché.

    Parámetros:
        secuencias: stop_id de cada patrón, en orden.
        paradas: stop_id -> (lat, lon).
        config: configuración cargada.
        pbf: extracto OSM; None = sin OSM (todos los tramos en línea recta, sin marcar).
    """
    t0 = time.perf_counter()
    ct = config["osm"]["trazados"]
    aceptados = leer_aceptados(ct)
    res = ResultadoTramos({})
    pares = {(a, b) for sec in secuencias for a, b in zip(sec, sec[1:])}
    if pbf is None:
        for a, b in pares:
            ca, cb = paradas[a], paradas[b]
            d = haversine_m(ca[0], ca[1], cb[0], cb[1])
            res.tramos[(a, b, 0, 0)] = Tramo(a, b, d, d, [], usa_recta=False)
        res.por_patron = [[(a, b, 0, 0) for a, b in zip(sec, sec[1:])] for sec in secuencias]
        res.avisos.append("Sin extracto OSM (python -m pipeline.descargar_osm): tramos en línea recta")
        return res

    max_cand, radio = ct.get("candidatas_max", 1), ct.get("radio_candidatas_m", 0.0)
    firma = firma_osm(pbf, f"simplificar={ct['simplificar_m']}|candidatas={max_cand}|radio={radio}", "guagua")
    ruta_cache = ruta_proyecto(config["osm"]["carpeta_trabajo"]) / "cache_tramos_guagua.json"
    ruta_cache.parent.mkdir(parents=True, exist_ok=True)
    cache = leer_cache(ruta_cache, firma)
    claves = {p: clave_par(p[0], p[1], paradas[p[0]], paradas[p[1]]) for p in pares}
    faltan = [p for p in sorted(pares) if claves[p] not in cache]

    if faltan:
        from pipeline.osm_red import camino, insertar_candidatos

        tg = time.perf_counter()
        G = red_osm(config, pbf, "guagua")
        a_xy, a_latlon = proyector(config["osm"]["crs_metrico"])
        ids = sorted({s for p in faltan for s in p})
        nodos = insertar_candidatos(G, {s: a_xy(*paradas[s]) for s in ids}, "P:", max_cand, radio)
        res.segundos_grafo = time.perf_counter() - tg
        for a, b in faltan:
            caminos = {}
            for i, (na, _) in enumerate(nodos[a]):
                for j, (nb, _) in enumerate(nodos[b]):
                    r = camino(G, na, nb)
                    if r is None:
                        caminos[f"{i},{j}"] = {"m": None, "p": ""}
                    else:
                        largo, xy = r
                        puntos = [a_latlon(x, y) for x, y in simplificar_xy(xy, ct["simplificar_m"])]
                        caminos[f"{i},{j}"] = {"m": round(largo, 1), "p": codificar_polilinea(puntos)}
            cache[claves[(a, b)]] = {"va": [round(d, 1) for _, d in nodos[a]],
                                     "vb": [round(d, 1) for _, d in nodos[b]], "c": caminos}
        guardar_cache(ruta_cache, firma, cache)
    res.nuevos, res.de_cache = len(faltan), len(pares) - len(faltan)

    # Candidatas y longitudes por par, desde la caché
    n_cand: dict[str, int] = {}
    dist_via: dict[str, list[float]] = {}
    largo: dict[tuple[str, str], dict[tuple[int, int], float | None]] = {}
    for a, b in pares:
        e = cache[claves[(a, b)]]
        n_cand[a], dist_via[a] = len(e["va"]), e["va"]
        n_cand[b], dist_via[b] = len(e["vb"]), e["vb"]
        largo[(a, b)] = {tuple(map(int, k.split(","))): v["m"] for k, v in e["c"].items()}

    for sec in secuencias:
        elegidas = elegir_candidatas(sec, n_cand, largo, dist_via)
        claves_patron = []
        for (a, b), i, j in zip(zip(sec, sec[1:]), elegidas, elegidas[1:]):
            if (a, b, i, j) not in res.tramos:
                e = cache[claves[(a, b)]]
                c = e["c"][f"{i},{j}"]
                ca, cb = paradas[a], paradas[b]
                t = Tramo(a, b, haversine_m(ca[0], ca[1], cb[0], cb[1]), c["m"],
                          decodificar_polilinea(c["p"]) if c["p"] else [], e["va"][i], e["vb"][j],
                          cand_desde=i, cand_hasta=j)
                evaluar_tramo(t, ct["factor_maximo"], ct["dist_parada_via_aviso_m"], aceptados,
                              ct.get("desvio_minimo_m", 0.0))
                res.tramos[t.clave] = t
            claves_patron.append((a, b, i, j))
        res.por_patron.append(claves_patron)

    # Desvío típico carretera / recta (tramos válidos de más de 100 m): sustituye a la
    # carretera en los tramos marcados, para estimar su tiempo con la misma medida.
    cocientes = sorted(t.carretera_m / t.recta_m for t in res.tramos.values()
                       if not t.usa_recta and t.recta_m > 100)
    res.factor_respaldo = cocientes[len(cocientes) // 2] if cocientes else 1.3
    res.segundos = time.perf_counter() - t0
    return res
