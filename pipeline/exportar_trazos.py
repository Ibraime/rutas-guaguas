"""Exporta lo que se dibuja en el mapa (fase 5): trazados de las guaguas y caminos a pie.

Salida en datos/app/: trazos.json + trazos.bin (+ .gz), con el mismo formato que red.*.

Trazados: uno por cada combinación (secuencia de paradas, shape) y cada viaje apunta al suyo
(13 rutas usan más de un shape). El trazado va de la primera a la última parada y tiene UN
VÉRTICE EXACTO EN CADA PARADA, así recortarlo entre la subida y la bajada es cortar el array.
Se simplifica (Douglas-Peucker) por tramos entre paradas, para no perder esos vértices.

Arrays (coordenadas en grados x 1e5, ~1 m; diferencias con el punto anterior):
    viaje_trazo                         trazado de cada viaje (mismo índice que en red.bin)
    trazo_ini, trazo_n                  puntos de cada trazado
    trazo_lat0, trazo_lon0              primer punto
    punto_dlat, punto_dlon              diferencias
    trazo_paradas_ini                   inicio de sus paradas en:
    parada_vertice                      vértice (dentro del trazado) de cada parada
    parada_recta                        1 si el tramo que llega a esa parada va en línea recta
    camino_dclave                       claves a * 65536 + b (a < b, índices de parada), ordenadas
                                        y guardadas como diferencia con la anterior (comprimen
                                        mucho mejor); la app reconstruye camino_clave
    camino_n                            puntos del camino a pie de a a b (su inicio es la suma de
                                        los anteriores: la app reconstruye camino_ini)
    camino_dlat, camino_dlon            diferencias (la primera, con la parada a)

Solo los caminos de hasta MAX_CAMINO_S (30 min, el máximo andando por tramo que se puede elegir
en la app): uno más largo nunca forma parte de una ruta, así que nunca se dibuja.
"""

from __future__ import annotations

import bisect
import csv
import json
import math
from pathlib import Path
from typing import Any

from pipeline.config import ruta_proyecto
from pipeline.exportar_app import ErrorExportacion, ResultadoExportacion, escribir_paquete
from pipeline.raptor_ref.datos import Red
from pipeline.trazados import decodificar_polilinea, distancias_en_shape, proyector, simplificar_xy

FORMATO = 1
E5 = 1e5
MAX_CAMINO_S = 30 * 60
SIN_PARADA = 65536   # claves de camino: a * SIN_PARADA + b
Punto = tuple[float, float]


def leer_shapes(ruta: Path) -> dict[str, tuple[list[Punto], list[float] | None]]:
    """shape_id -> (puntos en orden, distancia acumulada de shapes.txt o None si no la trae).

    Parámetros:
        ruta: shapes.txt.
    """
    filas: dict[str, list[tuple[int, float, float, str]]] = {}
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            filas.setdefault(r["shape_id"], []).append(
                (int(r["shape_pt_sequence"]), float(r["shape_pt_lat"]), float(r["shape_pt_lon"]),
                 r.get("shape_dist_traveled") or ""))
    salida = {}
    for k, v in filas.items():
        v.sort()
        dist = [float(x[3]) for x in v] if all(x[3] for x in v) else None
        salida[k] = ([(x[1], x[2]) for x in v], dist)
    return salida


def acumulada(puntos: list[Punto]) -> list[float]:
    """Distancia acumulada con la misma proyección local que trazados.distancias_en_shape.

    Parámetros:
        puntos: (lat, lon).
    """
    k = math.cos(math.radians(puntos[0][0])) * 111320.0
    ac = [0.0]
    for a, b in zip(puntos, puntos[1:]):
        ac.append(ac[-1] + math.hypot((b[1] - a[1]) * k, (b[0] - a[0]) * 110574.0))
    return ac


def trazado_con_paradas(puntos: list[Punto], acum: list[float], pos: list[float], simplificar) -> tuple[list[Punto], list[int]]:
    """Recorta un shape entre la 1ª y la última parada, con un vértice en cada parada.

    Parámetros:
        puntos, acum: shape y su distancia acumulada.
        pos: posición de cada parada sobre el shape (no decreciente).
        simplificar: función que simplifica una lista de puntos conservando sus extremos.
    Devuelve:
        (puntos del trazado, vértice de cada parada).
    """
    def en(p: float) -> Punto:
        """Punto del shape a la distancia p (interpolado)."""
        i = min(max(bisect.bisect_right(acum, p) - 1, 0), len(puntos) - 2)
        tramo = acum[i + 1] - acum[i]
        t = 0.0 if tramo <= 0 else min(1.0, max(0.0, (p - acum[i]) / tramo))
        a, b = puntos[i], puntos[i + 1]
        return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t

    salida, vertices = [en(pos[0])], [0]
    for p0, p1 in zip(pos, pos[1:]):
        medio = [q for q, d in zip(puntos, acum) if p0 < d < p1]
        pieza = simplificar([salida[-1], *medio, en(p1)])
        salida.extend(pieza[1:])
        vertices.append(len(salida) - 1)
    return salida, vertices


def _diferencias(puntos: list[Punto], lat0: int, lon0: int) -> tuple[list[int], list[int]]:
    """Diferencias enteras (x 1e5) de cada punto con el anterior; la 1ª, con (lat0, lon0).

    Parámetros:
        puntos: (lat, lon).
        lat0, lon0: referencia de la primera diferencia (x 1e5).
    """
    dla, dlo, pa, po = [], [], lat0, lon0
    for la, lo in puntos:
        a, o = round(la * E5), round(lo * E5)
        dla.append(a - pa)
        dlo.append(o - po)
        pa, po = a, o
    return dla, dlo


def exportar_trazos(config: dict[str, Any], red: Red) -> ResultadoExportacion:
    """Escribe datos/app/trazos.* para la red (la misma con la que se ha escrito red.*).

    Parámetros:
        config: configuración cargada.
        red: red del GTFS unificado.
    """
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    uni, carpeta = gtfs / "unificado", ruta_proyecto(config["rutas"]["app"])
    a_xy, a_ll = proyector(config["osm"]["crs_metrico"])
    tol = config["mapa"]["simplificar_m"]
    max_dist = config["osm"]["trazados"]["dist_parada_shape_max_m"]

    def simplificar(ps: list[Punto]) -> list[Punto]:
        """Douglas-Peucker en metros, conservando exactos los extremos."""
        if len(ps) < 3:
            return ps
        s = simplificar_xy([a_xy(*p) for p in ps], tol)
        return [ps[0], *[a_ll(*q) for q in s[1:-1]], ps[-1]]

    shapes = leer_shapes(uni / "shapes.txt")
    with open(uni / "trips.txt", encoding="utf-8-sig", newline="") as f:
        shape_de = {r["trip_id"]: r.get("shape_id") or "" for r in csv.DictReader(f)}

    # Combinaciones (secuencia de paradas, shape) y un viaje representante de cada una
    claves: dict[tuple[tuple[int, ...], str], int] = {}
    representante: dict[str, int] = {}
    viaje_trazo = [0] * len(red.viaje_ids)
    for r in range(len(red.ruta_linea)):
        sec = tuple(red.parada_de_ruta(r, q) for q in range(red.ruta_n_paradas[r]))
        for v in range(red.ruta_viajes_ini[r], red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]):
            k = (sec, shape_de[red.viaje_ids[v]])
            if k not in claves:
                claves[k] = len(claves)
                representante[red.viaje_ids[v]] = claves[k]
            viaje_trazo[v] = claves[k]
    filas: dict[int, list[tuple[int, str, str]]] = {}
    with open(uni / "stop_times.txt", encoding="utf-8-sig", newline="") as f:
        for x in csv.DictReader(f):
            t = representante.get(x["trip_id"])
            if t is not None:
                filas.setdefault(t, []).append((int(x["stop_sequence"]), x.get("shape_dist_traveled") or "", x.get("x_recta") or "0"))

    a: dict[str, list[int]] = {n: [] for n in (
        "trazo_ini", "trazo_n", "trazo_lat0", "trazo_lon0", "punto_dlat", "punto_dlon", "trazo_paradas_ini",
        "parada_vertice", "parada_recta", "camino_dclave", "camino_n", "camino_dlat", "camino_dlon")}
    sin_shape = 0
    for (sec, sid), t in claves.items():
        fs = sorted(filas[t])
        coords = [(red.stop_lat[s], red.stop_lon[s]) for s in sec]
        rectas = [int(x[2]) for x in fs]
        puntos, dist = shapes.get(sid, ([], None))
        pos: list[float | None] = []
        if dist is not None and all(x[1] for x in fs):
            pos, acum = [float(x[1]) for x in fs], dist
        elif len(puntos) >= 2:
            pos, acum = distancias_en_shape(puntos, coords, max_dist), acumulada(puntos)
        if not pos or any(p is None for p in pos):
            # Sin trazado fiable: líneas rectas entre paradas, marcadas como tales
            sin_shape += 1
            tz, vertices, rectas = coords, list(range(len(coords))), [0] + [1] * (len(coords) - 1)
        else:
            tz, vertices = trazado_con_paradas(puntos, acum, pos, simplificar)
        lat0, lon0 = round(tz[0][0] * E5), round(tz[0][1] * E5)
        dla, dlo = _diferencias(tz, lat0, lon0)
        a["trazo_ini"].append(len(a["punto_dlat"]))
        a["trazo_n"].append(len(tz))
        a["trazo_lat0"].append(lat0)
        a["trazo_lon0"].append(lon0)
        a["punto_dlat"] += dla
        a["punto_dlon"] += dlo
        a["trazo_paradas_ini"].append(len(a["parada_vertice"]))
        a["parada_vertice"] += vertices
        a["parada_recta"] += rectas

    # Caminos a pie de los trasbordos (una vez por par; el contrario es el mismo al revés)
    indice = {s: i for i, s in enumerate(red.stop_ids)}
    caminos = []
    ruta_t = gtfs / "trasbordos_peatonales.csv"
    if ruta_t.exists():
        with open(ruta_t, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                i, j = indice.get(r["desde"]), indice.get(r["hasta"])
                if i is not None and j is not None and i < j and r["polilinea"] and r["segundos"] and float(r["segundos"]) <= MAX_CAMINO_S:
                    caminos.append((i * SIN_PARADA + j, i, decodificar_polilinea(r["polilinea"])))
    anterior = 0
    for clave, i, ps in sorted(caminos):
        dla, dlo = _diferencias(ps, round(red.stop_lat[i] * E5), round(red.stop_lon[i] * E5))
        a["camino_dclave"].append(clave - anterior)
        anterior = clave
        a["camino_n"].append(len(ps))
        a["camino_dlat"] += dla
        a["camino_dlon"] += dlo

    tipos = {"trazo_ini": "u32", "trazo_n": "u16", "trazo_lat0": "i32", "trazo_lon0": "i32", "punto_dlat": "i16",
             "punto_dlon": "i16", "trazo_paradas_ini": "u32", "parada_vertice": "u16", "parada_recta": "u8",
             "camino_dclave": "u32", "camino_n": "u16", "camino_dlat": "i16", "camino_dlon": "i16"}
    sha_red = json.loads((carpeta / "red.json").read_text(encoding="utf-8"))["sha256"]
    if not claves:
        raise ErrorExportacion("La red no tiene viajes")
    res = escribir_paquete(carpeta, [("viaje_trazo", "u16", viaje_trazo)] + [(n, tipos[n], v) for n, v in a.items()], [],
                           {"formato": FORMATO, "red_sha256": sha_red}, "trazos")
    res.recuentos = {"trazados": len(claves), "sin shape fiable": sin_shape, "puntos": len(a["punto_dlat"]),
                     "tramos en recta": sum(a["parada_recta"]), "caminos a pie": len(caminos)}
    return res
