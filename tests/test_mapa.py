"""Datos del mapa (fase 5): extracto PMTiles y trazados con un vértice por parada. Sin red."""

from __future__ import annotations

import csv
import gzip
import json
import struct
from datetime import date
from pathlib import Path

import pytest

from pipeline.config import cargar_config
from pipeline.exportar_app import exportar_red, leer_paquete
from pipeline.exportar_trazos import E5, acumulada, exportar_trazos, trazado_con_paradas
from pipeline.extraer_mapa import (
    ErrorMapa, escribir_directorio, extraer, id_tesela, leer_directorio, teselas_bbox,
)
from pipeline.raptor_ref.datos import cargar_red
from pipeline.raptor_ref.geo import haversine_m
from pipeline.trazados import codificar_polilinea

BBOX = [27.70, -15.90, 28.20, -15.33]


def test_id_tesela_ejemplos_del_formato():
    """Ejemplos de la especificación PMTiles v3."""
    assert [id_tesela(0, 0, 0), id_tesela(1, 0, 0), id_tesela(1, 0, 1), id_tesela(1, 1, 1), id_tesela(1, 1, 0)] == [0, 1, 2, 3, 4]
    assert id_tesela(2, 0, 0) == 5
    for z in range(6):  # los ids de un nivel son consecutivos y sin repetir
        ids = sorted(id_tesela(z, x, y) for x in range(1 << z) for y in range(1 << z))
        assert ids == list(range(ids[0], ids[0] + 4 ** z))


def test_directorio_ida_y_vuelta():
    """Con entradas contiguas, repetidas y no contiguas."""
    e = [(5, 1, 100, 0), (6, 3, 50, 100), (20, 1, 10, 0), (21, 1, 7, 500)]
    assert leer_directorio(escribir_directorio(e)) == e


def _mundo(zoom: int, con_hojas: bool) -> bytes:
    """PMTiles sintético del mundo entero: el contenido de cada tesela es "z/x/y" (gzip).

    Parámetros:
        zoom: nivel máximo.
        con_hojas: si el índice se reparte en una raíz y 2 hojas.
    """
    datos, entradas = bytearray(), []
    for z in range(zoom + 1):
        for x in range(1 << z):
            for y in range(1 << z):
                c = gzip.compress(f"{z}/{x}/{y}".encode(), mtime=0)
                entradas.append((id_tesela(z, x, y), 1, len(c), len(datos)))
                datos += c
    entradas.sort()
    hojas = b""
    if con_hojas:
        m = len(entradas) // 2
        h = [escribir_directorio(entradas[:m]), escribir_directorio(entradas[m:])]
        hojas = b"".join(h)
        raiz = escribir_directorio([(entradas[0][0], 0, len(h[0]), 0), (entradas[m][0], 0, len(h[1]), len(h[0]))])
    else:
        raiz = escribir_directorio(entradas)
    meta = gzip.compress(b'{"attribution":"prueba"}')
    p = [127, len(raiz), 127 + len(raiz), len(meta)]
    p += [p[2] + p[3], len(hojas), p[2] + p[3] + len(hojas), len(datos), len(entradas), len(entradas), len(entradas)]
    return (b"PMTiles\x03" + struct.pack("<11Q", *p) + bytes([1, 2, 2, 1, 0, zoom]) + bytes(16) + bytes([0]) + bytes(8)
            + raiz + meta + hojas + bytes(datos))


def _tesela(f: bytes, z: int, x: int, y: int) -> str | None:
    """Contenido de una tesela de un PMTiles con índice de un nivel."""
    ro, rl, _, _, _, _, do = struct.unpack("<7Q", f[8:64])
    for tid, rep, n, o in leer_directorio(f[ro:ro + rl]):
        if tid <= id_tesela(z, x, y) < tid + rep:
            return gzip.decompress(f[do + o:do + o + n]).decode()
    return None


@pytest.mark.parametrize("con_hojas", [False, True])
def test_extraer_copia_solo_el_recorte(con_hojas):
    """Todas las teselas del recorte con su contenido, y ninguna otra."""
    mundo = _mundo(7, con_hojas)
    f, info = extraer(lambda o, n: mundo[o:o + n], BBOX, 6)
    total = 0
    for z in range(7):
        dentro = teselas_bbox(BBOX, z)
        total += len(dentro)
        for x, y in dentro:
            assert _tesela(f, z, x, y) == f"{z}/{x}/{y}"
    assert info["teselas"] == total and info["zoom_max"] == 6 and len(f) == info["bytes"]
    assert _tesela(f, 6, 0, 0) is None and f[101] == 6
    assert struct.unpack("<4i", f[102:118]) == (-159000000, 277000000, -153300000, 282000000)


def test_extraer_rechaza_otro_formato():
    """Un fichero que no es PMTiles v3 da error."""
    with pytest.raises(ErrorMapa):
        extraer(lambda o, n: b"<html>" + bytes(n), BBOX, 3)


def test_trazado_con_un_vertice_en_cada_parada():
    """Se recorta entre la 1ª y la última parada y cada parada tiene su vértice, aunque se simplifique."""
    shape = [(28.1, -15.4 + i * 0.001) for i in range(11)]
    ac = acumulada(shape)
    pos = [ac[2] + 10, ac[5], ac[5] + 1, ac[8] - 20]   # la 3ª casi encima de la 2ª
    ps, v = trazado_con_paradas(shape, ac, pos, lambda x: [x[0], x[-1]] if len(x) > 2 else x)
    assert len(v) == 4 and v[0] == 0 and v[-1] == len(ps) - 1 and v == sorted(v)
    for i, p in enumerate(pos):
        d = acumulada([shape[0], ps[v[i]]])[-1]
        assert d == pytest.approx(p, abs=0.5)


def _trazos_sinteticos(tmp_path) -> tuple:
    """Exporta los trazos de la red sintética con 3 shapes inventados y sus caminos a pie.

    s1 (T1a) y s2 (T1b) tienen las mismas paradas y distinto recorrido; T2a va con s3, que no
    llega a D; T2b, con s4, que trae distancias y su tramo marcado en recta.

    Parámetros:
        tmp_path: carpeta temporal.
    Devuelve:
        (red, manifiesto, arrays).
    """
    uni, app = tmp_path / "gtfs" / "unificado", tmp_path / "app"
    uni.mkdir(parents=True)
    app.mkdir()
    origen = Path(__file__).parent / "datos" / "red_sintetica"
    red = cargar_red(origen, origen / "festivos_extra.csv", 500, 4.5, 1.3)
    exportar_red(red, app, {}, date(2027, 1, 4), date(2027, 1, 8), [], [], {}, 600)
    shapes = {"s1": [(28.1, -15.4005), (28.1, -15.39), (28.102, -15.385), (28.1, -15.38), (28.1, -15.3795)],
              "s2": [(28.1, -15.4), (28.098, -15.395), (28.1, -15.39), (28.1, -15.38)],
              "s3": [(28.1, -15.38), (28.1, -15.376)],
              "s4": [(28.1, -15.38), (28.101, -15.375), (28.1, -15.37)]}
    shape_de = {"T1a": "s1", "T1b": "s2", "T2a": "s3", "T2b": "s4"}
    with open(uni / "shapes.txt", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["shape_id", "shape_pt_sequence", "shape_pt_lat", "shape_pt_lon", "shape_dist_traveled"])
        for sid, ps in shapes.items():
            # Al revés y numerados desde el 8: manda el número (9 antes que 10), no el orden del fichero
            w.writerows([sid, 8 + k, *p, 500 * k if sid == "s4" else ""] for k, p in reversed(list(enumerate(ps))))
    with open(origen / "trips.txt", encoding="utf-8", newline="") as f, open(uni / "trips.txt", "w", encoding="utf-8", newline="") as g:
        w = csv.writer(g)
        w.writerow(["trip_id", "shape_id"])
        w.writerows([r["trip_id"], shape_de.get(r["trip_id"], "")] for r in csv.DictReader(f))
    with open(origen / "stop_times.txt", encoding="utf-8", newline="") as f, open(uni / "stop_times.txt", "w", encoding="utf-8", newline="") as g:
        w = csv.writer(g)
        w.writerow(["trip_id", "stop_id", "stop_sequence", "shape_dist_traveled", "x_recta"])
        for r in csv.DictReader(f):
            n, t2b = int(r["stop_sequence"]), r["trip_id"] == "T2b"
            w.writerow([r["trip_id"], r["stop_id"], n, 1000 * (n - 1) if t2b else "", int(t2b and n == 2)])
    pq = codificar_polilinea([(28.13, -15.4), (28.1305, -15.3985), (28.13, -15.397)])
    (tmp_path / "gtfs" / "trasbordos_peatonales.csv").write_text("\n".join([
        "desde,hasta,recta_m,metros,segundos,fuente,polilinea",
        f"P,Q,294,330,264,osm,{pq}", f"Q,P,294,330,264,osm,{pq}",
        f"A,B,980,3000,1801,osm,{pq}", "B,C,980,,,lejos,", "C,D,980,1274,1020,recta,", f"A,NOEXISTE,1,1,1,osm,{pq}"]), encoding="utf-8")
    config = {**cargar_config(), "rutas": {"gtfs": str(tmp_path / "gtfs"), "app": str(app)}}
    exportar_trazos(config, red)
    return red, *leer_paquete(app, "trazos")


def _trazo(red, a: dict, viaje: str) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """(puntos x 1e5, vértice de cada parada, tramo en recta de cada parada) del trazado de un viaje.

    Parámetros:
        red: red.
        a: arrays de trazos.bin.
        viaje: trip_id.
    """
    v = red.viaje_ids.index(viaje)
    t, n = a["viaje_trazo"][v], red.ruta_n_paradas[next(r for r in range(len(red.ruta_linea))
                                                       if red.ruta_viajes_ini[r] <= v < red.ruta_viajes_ini[r] + red.ruta_n_viajes[r])]
    la, lo, puntos = a["trazo_lat0"][t], a["trazo_lon0"][t], []
    for k in range(a["trazo_ini"][t], a["trazo_ini"][t] + a["trazo_n"][t]):
        la, lo = la + a["punto_dlat"][k], lo + a["punto_dlon"][k]
        puntos.append((la, lo))
    p0 = a["trazo_paradas_ini"][t]
    return puntos, list(a["parada_vertice"][p0:p0 + n]), list(a["parada_recta"][p0:p0 + n])


def test_exportar_trazos_cada_viaje_con_su_recorrido(tmp_path):
    """2 viajes con las mismas paradas y distinto shape tienen cada uno su trazado, recortado
    entre sus paradas; sin shape, o si no llega a una parada, en recta y marcado."""
    red, _, a = _trazos_sinteticos(tmp_path)
    puntos, vertices, rectas = _trazo(red, a, "T1a")
    assert puntos[0] == (2810000, -1540000) and puntos[-1] == (2810000, -1538000)      # sin lo que sobra del shape
    assert (2810200, -1538500) in puntos and rectas == [0, 0, 0]
    assert vertices[0] == 0 and vertices[-1] == len(puntos) - 1
    otro, v2, _ = _trazo(red, a, "T1b")
    assert (2809800, -1539500) in otro and otro[v2[1]] == (2810000, -1539000)
    assert _trazo(red, a, "T2a") == ([(2810000, -1538000), (2810000, -1537000)], [0, 1], [0, 1])     # no llega a D
    assert _trazo(red, a, "T2b") == ([(2810000, -1538000), (2810100, -1537500), (2810000, -1537000)], [0, 2], [0, 1])
    assert _trazo(red, a, "T3a")[2] == [0, 1]                                          # sin shape


def test_exportar_trazos_caminos_a_pie(tmp_path):
    """Cada camino va 1 vez, de la parada de menor índice a la otra. Fuera: más de 30 min, sin
    camino conocido, sin trasbordo a pie y paradas que no están en la red."""
    red, _, a = _trazos_sinteticos(tmp_path)
    p, q = red.stop_ids.index("P"), red.stop_ids.index("Q")
    assert p < q and list(a["camino_dclave"]) == [p * 65536 + q] and list(a["camino_n"]) == [3]
    la, lo, puntos = round(red.stop_lat[p] * E5), round(red.stop_lon[p] * E5), []
    for dla, dlo in zip(a["camino_dlat"], a["camino_dlon"]):
        la, lo = la + dla, lo + dlo
        puntos.append((la, lo))
    assert puntos == [(2813000, -1540000), (2813050, -1539850), (2813000, -1539700)]


@pytest.mark.datos_reales
def test_trazos_reales_encajan_con_la_red(tmp_path, red_unificada):
    """Cada viaje tiene trazado; sus vértices de parada están cerca de las paradas; el paquete
    corresponde a su red y solo unos pocos tramos van en línea recta."""
    from pipeline.exportar_app import exportar

    config = cargar_config()
    config = dict(config, rutas=dict(config["rutas"], app=str(tmp_path)))
    red = red_unificada  # fixture de sesión (conftest.py)
    exportar(config, hoy=date(2026, 12, 2), red=red)
    m, a = leer_paquete(tmp_path, "trazos")
    assert m["red_sha256"] == json.loads((tmp_path / "red.json").read_text(encoding="utf-8"))["sha256"]
    assert len(a["viaje_trazo"]) == len(red.viaje_ids)
    lejos = 0
    vistos = set()
    for r in range(len(red.ruta_linea)):
        for v in range(red.ruta_viajes_ini[r], red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]):
            t = a["viaje_trazo"][v]
            if t in vistos:
                continue
            vistos.add(t)
            la, lo, pts = a["trazo_lat0"][t], a["trazo_lon0"][t], []
            for k in range(a["trazo_ini"][t], a["trazo_ini"][t] + a["trazo_n"][t]):
                la, lo = la + a["punto_dlat"][k], lo + a["punto_dlon"][k]
                pts.append((la / E5, lo / E5))
            p0, n = a["trazo_paradas_ini"][t], red.ruta_n_paradas[r]
            vert = a["parada_vertice"][p0:p0 + n]
            assert vert[0] == 0 and vert[-1] == len(pts) - 1 and vert == sorted(vert)
            for q in range(n):
                s = red.parada_de_ruta(r, q)
                lejos += haversine_m(*pts[vert[q]], red.stop_lat[s], red.stop_lon[s]) > 150
    assert len(vistos) == len(a["trazo_ini"])
    assert lejos <= 5
    # Los tramos en recta son de recorridos calculados por carretera: los de Municipales vienen en sus datos
    assert sum(a["parada_recta"]) < 40 and (sum(a["parada_recta"]) > 0) == (len(set(red.linea_operador)) > 1)
