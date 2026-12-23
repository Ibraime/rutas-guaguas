"""Grafo peatonal (peatonal.bin): lectura, enganche de puntos libres y caminos más cortos.

Sirve para los tramos andando desde o hasta un punto libre ("Mi ubicación", un sitio o un punto
del mapa): en vez de la línea recta x factor, el camino real por calles. Lo genera
pipeline/grafo_peatonal.py con la misma red a pie que los trasbordos (paradas ya enganchadas).

Port exacto en app/src/peatonal.js: mismas operaciones en el mismo orden (solo +, -, *, / y
raíz cuadrada, sin trigonometría) y distancias de los caminos en decímetros enteros, así que
Python y JS dan los mismos metros y segundos.

Formato (little-endian; varint = LEB128 sin signo; zz = varint en zigzag). Por columnas (cada
campo de todos los elementos seguido), que comprime mejor:
    "PEA1", varint versión, varint nodos, varint aristas, varint paradas,
    varint radio_dm, varint radio_varias_dm, varint corte_dm,
    zz lat0, zz lon0 (en 1e-5 grados), float64 kx, float64 ky (metros por 1e-5 grados),
    nodos (por latitud): zz Δlat de cada uno, y luego zz Δlon (en 1e-5 grados, sobre el
        anterior; el primero sobre lat0, lon0),
    aristas (no dirigidas, a <= b, por a, b y largo), columnas: varint Δa (sobre la anterior),
        varint (b - a), varint decímetros, byte clase, varint puntos intermedios, los puntos
        (zz Δlat, zz Δlon de cada uno, sobre el anterior, desde a), varint vía (0 = vía nueva;
        k = trozo de la misma vía que la arista de k posiciones antes),
    paradas: varint largo, stop_id en UTF-8, varint nodo.
Clase de cada arista (bits):
    0-1 preferencia para enganchar (osm_red.clase_pie: 0 calles y aceras, 1 track y senderos,
        2 red principal); ACERA: es (o incluye) footway; NUNCA: motorway o trunk;
    SIN_ENGANCHE: motorway, trunk o primary; CANDIDATA: vía del componente principal tal como
        estaba al enganchar las paradas (no las uniones de las paradas ni los enlaces a mano).

Enganche de un punto libre (enganchar): la regla de osm_red.enganchar_pie, sobre las vías
candidatas (cada vía cortada cuenta una vez, por su trozo más cercano):
    1. Todas las vías a radio_varias (15 m) o menos, salvo la calzada de motorway y trunk y, si
       hay alguna acera dibujada aparte a 15 m o menos, también la de primary. Cada unión cuesta
       la distancia del punto a la vía.
    2. Si no hay ninguna: 1 vía, la de mejor preferencia a radio (30 m) o menos y, dentro de
       la misma preferencia, la más cercana (sin excluir ninguna calzada). La unión cuesta 0.
    3. Si tampoco: la vía candidata más cercana, si está a corte (corte_dm) o menos en recta (unión
       de coste 0). Más lejos (el móvil en otra isla o en medio del mar), no se engancha a nada: el
       punto no tiene acceso a pie, y no se recorre media rejilla buscando una calle.
"""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass, field
from heapq import heappop, heappush

MAGIA = b"PEA1"
VERSION = 1
PREFERENCIA, ACERA, NUNCA, SIN_ENGANCHE, CANDIDATA = 3, 4, 8, 16, 32
CELDA_M = 100.0       # rejilla de las vías candidatas, para buscar las cercanas
INF = 2**31 - 1       # "sin camino" (en decímetros)


@dataclass
class GrafoPie:
    """Grafo decodificado. Coordenadas en 1e-5 grados (lat_e5, lon_e5) y en metros locales
    (x, y: (lon_e5 - lon0) * kx, (lat_e5 - lat0) * ky). Aristas no dirigidas en CSR."""

    radio_m: float
    radio_varias_m: float
    corte_dm: int
    lat0: int
    lon0: int
    kx: float
    ky: float
    lat_e5: list[int]
    lon_e5: list[int]
    x: list[float]
    y: list[float]
    a: list[int]
    b: list[int]
    largo: list[int]                 # decímetros
    clase: list[int]
    grupo: list[int]                 # vía de la que es trozo cada arista
    geo_ini: list[int]               # puntos intermedios de la arista e: geo_ini[e]..geo_ini[e+1]
    geo_lat: list[int]
    geo_lon: list[int]
    geo_x: list[float]
    geo_y: list[float]
    ady_ini: list[int]               # CSR: aristas de cada nodo
    ady: list[int]
    paradas: dict[str, int]          # stop_id -> nodo
    celdas: dict[tuple[int, int], list[int]] = field(default_factory=dict)


@dataclass
class PiePunto:
    """Un punto libre en el grafo: dónde se engancha y la distancia a cada nodo alcanzado.

    enganche: (arista, fracción a lo largo de su geometría, coste de la unión en dm).
    fuentes: (nodo, dm desde el punto) de los extremos de las aristas enganchadas.
    dist: nodo -> dm del camino más corto desde el punto (solo los de corte_dm o menos).
    """

    lat: float
    lon: float
    enganche: list[tuple[int, float, int]]
    fuentes: list[tuple[int, int]]
    dist: dict[int, int]


# ------------------------------------------------------------------ lectura


class _Lector:
    """Lee varints de un bytes."""

    def __init__(self, datos: bytes, pos: int = 0):
        """Parámetros: datos y posición inicial."""
        self.d, self.p = datos, pos

    def varint(self) -> int:
        """Siguiente entero sin signo (LEB128)."""
        r = s = 0
        while True:
            c = self.d[self.p]
            self.p += 1
            r |= (c & 0x7F) << s
            if c < 0x80:
                return r
            s += 7

    def zz(self) -> int:
        """Siguiente entero con signo (zigzag)."""
        n = self.varint()
        return (n >> 1) ^ -(n & 1)


def leer(datos: bytes) -> GrafoPie:
    """Decodifica peatonal.bin (sin comprimir).

    Parámetros:
        datos: contenido del fichero.
    """
    if datos[:4] != MAGIA:
        raise ValueError("No es un grafo peatonal (peatonal.bin)")
    r = _Lector(datos, 4)
    if r.varint() != VERSION:
        raise ValueError("Versión del grafo peatonal desconocida")
    n, m, k = r.varint(), r.varint(), r.varint()
    radio_dm, varias_dm, corte_dm = r.varint(), r.varint(), r.varint()
    lat0, lon0 = r.zz(), r.zz()
    kx, ky = struct.unpack_from("<dd", datos, r.p)
    r.p += 16
    lat_e5, lon_e5 = [0] * n, [0] * n
    acum = lat0
    for i in range(n):
        acum += r.zz()
        lat_e5[i] = acum
    acum = lon0
    for i in range(n):
        acum += r.zz()
        lon_e5[i] = acum
    x = [(lo - lon0) * kx for lo in lon_e5]
    y = [(la - lat0) * ky for la in lat_e5]
    a, b, largo, clase, grupo = [0] * m, [0] * m, [0] * m, [0] * m, [0] * m
    acum = 0
    for e in range(m):
        acum += r.varint()
        a[e] = acum
    for e in range(m):
        b[e] = a[e] + r.varint()
    for e in range(m):
        largo[e] = r.varint()
    clase = list(r.d[r.p:r.p + m])
    r.p += m
    geo_ini = [0] * (m + 1)
    for e in range(m):
        geo_ini[e + 1] = geo_ini[e] + r.varint()
    geo_lat, geo_lon = [0] * geo_ini[m], [0] * geo_ini[m]
    for e in range(m):
        la, lo = lat_e5[a[e]], lon_e5[a[e]]
        for i in range(geo_ini[e], geo_ini[e + 1]):
            la += r.zz()
            lo += r.zz()
            geo_lat[i], geo_lon[i] = la, lo
    nuevas = 0
    for e in range(m):
        ref = r.varint()
        if ref:
            grupo[e] = grupo[e - ref]
        else:
            grupo[e] = nuevas
            nuevas += 1
    paradas = {}
    for _ in range(k):
        largo_id = r.varint()
        sid = datos[r.p:r.p + largo_id].decode("utf-8")
        r.p += largo_id
        paradas[sid] = r.varint()
    # CSR no dirigido: cada arista en la lista de sus 2 extremos (un bucle, 2 veces en el mismo)
    grado = [0] * (n + 1)
    for e in range(m):
        grado[a[e] + 1] += 1
        grado[b[e] + 1] += 1
    for i in range(n):
        grado[i + 1] += grado[i]
    ady, pos = [0] * grado[n], grado[:n]
    for e in range(m):
        for u in (a[e], b[e]):
            ady[pos[u]] = e
            pos[u] += 1
    gp = GrafoPie(radio_dm / 10, varias_dm / 10, corte_dm, lat0, lon0, kx, ky, lat_e5, lon_e5, x, y, a, b, largo,
                  clase, grupo, geo_ini, geo_lat, geo_lon, [(lo - lon0) * kx for lo in geo_lon],
                  [(la - lat0) * ky for la in geo_lat], grado, ady, paradas)
    _rejilla(gp)
    return gp


def _puntos(g: GrafoPie, e: int) -> list[tuple[float, float]]:
    """Geometría de la arista e en metros locales, de a a b.

    Parámetros:
        g: grafo.
        e: arista.
    """
    return ([(g.x[g.a[e]], g.y[g.a[e]])] + list(zip(g.geo_x[g.geo_ini[e]:g.geo_ini[e + 1]], g.geo_y[g.geo_ini[e]:g.geo_ini[e + 1]]))
            + [(g.x[g.b[e]], g.y[g.b[e]])])


def _rejilla(g: GrafoPie) -> None:
    """Reparte las aristas candidatas en celdas de CELDA_M (por su caja).

    Parámetros:
        g: grafo (se le añaden las celdas).
    """
    for e in range(len(g.a)):
        if not g.clase[e] & CANDIDATA:
            continue
        ps = _puntos(g, e)
        x0, x1 = math.floor(min(p[0] for p in ps) / CELDA_M), math.floor(max(p[0] for p in ps) / CELDA_M)
        y0, y1 = math.floor(min(p[1] for p in ps) / CELDA_M), math.floor(max(p[1] for p in ps) / CELDA_M)
        for cx in range(x0, x1 + 1):
            for cy in range(y0, y1 + 1):
                g.celdas.setdefault((cx, cy), []).append(e)


# ------------------------------------------------------------------ enganche


def a_local(g: GrafoPie, lat: float, lon: float) -> tuple[float, float]:
    """(lat, lon) en grados -> metros locales del grafo.

    Parámetros:
        g: grafo.
        lat, lon: coordenadas.
    """
    return (lon * 100000.0 - g.lon0) * g.kx, (lat * 100000.0 - g.lat0) * g.ky


def proyectar(g: GrafoPie, e: int, px: float, py: float) -> tuple[float, float, int, float]:
    """Punto de la arista e más cercano a (px, py).

    Parámetros:
        g: grafo.
        e: arista.
        px, py: punto en metros locales.
    Devuelve:
        (distancia, fracción de la geometría desde a, segmento, posición t en el segmento).
    """
    ps = _puntos(g, e)
    mejor, pos_mejor, seg, t_mejor, acum = math.inf, 0.0, 0, 0.0, 0.0
    for i in range(len(ps) - 1):
        ax, ay = ps[i]
        bx, by = ps[i + 1]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
        qx, qy = ax + t * dx - px, ay + t * dy - py
        d = math.sqrt(qx * qx + qy * qy)
        lseg = math.sqrt(l2)
        if d < mejor:
            mejor, pos_mejor, seg, t_mejor = d, acum + t * lseg, i, t
        acum += lseg
    return mejor, (pos_mejor / acum if acum > 0 else 0.0), seg, t_mejor


def _cercanas(g: GrafoPie, px: float, py: float, radio: float) -> list[tuple[float, float, int]]:
    """(distancia, fracción, arista) de las candidatas a radio o menos del punto.

    Parámetros:
        g: grafo.
        px, py: punto en metros locales.
        radio: metros.
    """
    vistas, salida = set(), []
    for cx in range(math.floor((px - radio) / CELDA_M), math.floor((px + radio) / CELDA_M) + 1):
        for cy in range(math.floor((py - radio) / CELDA_M), math.floor((py + radio) / CELDA_M) + 1):
            for e in g.celdas.get((cx, cy), ()):
                if e in vistas:
                    continue
                vistas.add(e)
                d, frac, _, _ = proyectar(g, e, px, py)
                if d <= radio:
                    salida.append((d, frac, e))
    return salida


def enganchar(g: GrafoPie, lat: float, lon: float) -> list[tuple[int, float, int]]:
    """Vías a las que se une un punto libre, con la regla de osm_red.enganchar_pie (ver docstring
    del módulo).

    Parámetros:
        g: grafo.
        lat, lon: punto.
    Devuelve:
        [(arista, fracción desde a, coste de la unión en dm)], por (distancia, arista). Vacío si no
        hay ninguna vía candidata a corte_dm o menos.
    """
    px, py = a_local(g, lat, lon)
    cerca = _cercanas(g, px, py, max(g.radio_m, g.radio_varias_m))
    acera = any(d <= g.radio_varias_m and g.clase[e] & ACERA for d, _, e in cerca)
    prohibida = SIN_ENGANCHE if acera else NUNCA
    por_via: dict[int, tuple[float, int, float]] = {}
    for d, frac, e in cerca:
        if d <= g.radio_varias_m and not g.clase[e] & prohibida:
            v = g.grupo[e]
            if v not in por_via or (d, e) < por_via[v][:2]:
                por_via[v] = (d, e, frac)
    if por_via:
        return [(e, frac, math.floor(d * 10 + 0.5)) for d, e, frac in sorted(por_via.values())]
    en_radio = [(g.clase[e] & PREFERENCIA, d, e, frac) for d, frac, e in cerca if d <= g.radio_m]
    if en_radio:
        _, _, e, frac = min(en_radio)
        return [(e, frac, 0)]
    # La más cercana: radios crecientes hasta que la mejor quede dentro (antes no es segura), y
    # como mucho corte_dm
    corte_m = g.corte_dm / 10
    radio = min(2 * CELDA_M, corte_m)
    while True:
        cerca = _cercanas(g, px, py, radio)
        if cerca:
            _, e, frac = min((d, e, frac) for d, frac, e in cerca)
            return [(e, frac, 0)]
        if radio >= corte_m:
            return []
        radio = min(2 * radio, corte_m)


def nodos_de_paradas(g: GrafoPie, stop_ids: list[str]) -> list[int]:
    """Nodo del grafo de cada parada de la red (-1 si no está: se usa la línea recta).

    Parámetros:
        g: grafo.
        stop_ids: paradas de la red, en su orden.
    """
    return [g.paradas.get(s, -1) for s in stop_ids]


def posicion(g: GrafoPie, e: int, frac: float) -> int:
    """Decímetros desde a hasta el punto de la arista e en esa fracción de su geometría.

    Parámetros:
        g: grafo.
        e: arista.
        frac: fracción (0-1).
    """
    return min(g.largo[e], max(0, math.floor(g.largo[e] * frac + 0.5)))


def fuentes(g: GrafoPie, enganche: list[tuple[int, float, int]]) -> list[tuple[int, int]]:
    """Extremos de las aristas enganchadas, con los dm desde el punto (unión + trozo de arista).

    Parámetros:
        g: grafo.
        enganche: de enganchar().
    """
    salida = []
    for e, frac, c in enganche:
        p = posicion(g, e, frac)
        salida += [(g.a[e], c + p), (g.b[e], c + g.largo[e] - p)]
    return salida


def dijkstra(g: GrafoPie, origenes: list[tuple[int, int]], corte_dm: int) -> dict[int, int]:
    """Distancia (dm) desde los orígenes a cada nodo alcanzable a corte_dm o menos.

    Parámetros:
        g: grafo.
        origenes: (nodo, dm iniciales).
        corte_dm: distancia máxima.
    """
    dist: dict[int, int] = {}
    cola = [(d, u) for u, d in origenes if d <= corte_dm]
    cola.sort()
    while cola:
        d, u = heappop(cola)
        if u in dist:
            continue
        dist[u] = d
        for k in range(g.ady_ini[u], g.ady_ini[u + 1]):
            e = g.ady[k]
            v = g.b[e] if g.a[e] == u else g.a[e]
            nd = d + g.largo[e]
            if nd <= corte_dm and v not in dist:
                heappush(cola, (nd, v))
    return dist


def desde_punto(g: GrafoPie, lat: float, lon: float) -> PiePunto:
    """Engancha un punto libre y calcula sus distancias por el grafo hasta corte_dm.

    Parámetros:
        g: grafo.
        lat, lon: punto.
    """
    eng = enganchar(g, lat, lon)
    fs = fuentes(g, eng)
    return PiePunto(lat, lon, eng, fs, dijkstra(g, fs, g.corte_dm))


def entre_puntos(g: GrafoPie, o: PiePunto, d: PiePunto) -> int:
    """Decímetros del camino más corto entre 2 puntos libres (INF si pasa de corte_dm).

    Parámetros:
        g: grafo.
        o, d: puntos (de desde_punto).
    """
    mejor = min((o.dist.get(u, INF) + c for u, c in d.fuentes), default=INF)
    # Los 2 enganchados a la misma arista: por ella, sin pasar por sus extremos
    for e1, f1, c1 in o.enganche:
        for e2, f2, c2 in d.enganche:
            if e1 == e2:
                mejor = min(mejor, c1 + c2 + abs(posicion(g, e1, f1) - posicion(g, e2, f2)))
    return mejor if mejor <= g.corte_dm else INF
