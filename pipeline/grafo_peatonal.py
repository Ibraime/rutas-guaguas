"""Grafo peatonal para el móvil y para el router de Python (datos/gtfs/peatonal.bin).

Tramos andando desde o hasta un punto libre ("Mi ubicación", un sitio o un punto del mapa): el
camino real por calles en vez de la línea recta x factor. Es la misma red a pie que la de los
trasbordos (trasbordos_peatonales.grafo_con_paradas: pasos sueltos conectados, todas las
paradas del GTFS unificado enganchadas con osm_red.enganchar_pie y los enlaces a mano), del
componente conectado principal, con la geometría simplificada a [osm.peatonal] simplificar_m.

Formato y reglas de lectura y enganche: pipeline/raptor_ref/peatonal.py (y su port en JS,
app/src/peatonal.js). exportar_app lo copia comprimido a datos/app/peatonal.bin.gz.

Salidas: datos/gtfs/peatonal.bin y peatonal.json (firma, SHA-256 y recuentos). Si la firma (OSM,
reglas, paradas y enlaces) no cambia, no se rehace.

Uso: python -m pipeline.grafo_peatonal
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import struct
import sys
import time
from pathlib import Path
from typing import Any

import networkx as nx

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.osm_red import CALZADAS_NUNCA, CALZADAS_SIN_ENGANCHE, _canonicas, clase_pie
from pipeline.raptor_ref import peatonal as P
from pipeline.trazados import extracto_vigente, firma_osm, simplificar_xy

# Metros por 1e-5 grados de latitud (esfera de la fórmula de haversine)
KY = 6371000.0 * math.pi / 180.0 / 100000.0


def etiquetar_vias(G: nx.MultiDiGraph) -> None:
    """Marca cada vía del componente principal ("orig", la misma en sus 2 sentidos) antes de
    enganchar las paradas: sus trozos la conservan al cortarla (osm_red._cortar) y en el móvil
    solo estas son candidatas para enganchar un punto libre, como en enganchar_pie.

    Parámetros:
        G: red a pie (se modifica in situ).
    """
    canon, gemelas = _canonicas(G, True)
    for i, (u, v, k) in enumerate(canon):
        G.edges[u, v, k]["orig"] = i
        if (u, v, k) in gemelas:
            G.edges[v, u, gemelas[(u, v, k)]]["orig"] = i


def _clase(d: dict) -> int:
    """Byte de clase de una arista (sin MISMO_GRUPO; ver raptor_ref/peatonal.py).

    Parámetros:
        d: datos de la arista.
    """
    hw = d.get("highway")
    tipos = hw if isinstance(hw, list) else [hw]
    c = clase_pie(hw) & P.PREFERENCIA
    if "footway" in tipos:
        c |= P.ACERA
    if any(t in CALZADAS_NUNCA for t in tipos):
        c |= P.NUNCA
    if any(t in CALZADAS_SIN_ENGANCHE for t in tipos):
        c |= P.SIN_ENGANCHE
    if d.get("orig") is not None:
        c |= P.CANDIDATA
    return c


def _varint(n: int, out: bytearray) -> None:
    """Añade un entero sin signo en LEB128.

    Parámetros:
        n: entero >= 0.
        out: destino.
    """
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return


def _zz(n: int, out: bytearray) -> None:
    """Añade un entero con signo en zigzag.

    Parámetros:
        n: entero.
        out: destino.
    """
    _varint(n * 2 if n >= 0 else -n * 2 - 1, out)


def _e5(v: float) -> int:
    """Grados -> entero en 1e-5 grados (redondeo al más cercano).

    Parámetros:
        v: grados.
    """
    return math.floor(v * 100000.0 + 0.5)


def codificar(G: nx.MultiDiGraph, nodos_parada: dict[str, Any], a_latlon, simplificar_m: float,
              radio_m: float, radio_varias_m: float, corte_m: float) -> bytes:
    """Codifica el componente conectado principal de G en el formato de peatonal.bin.

    Parámetros:
        G: red a pie con las paradas enganchadas (y las vías etiquetadas con etiquetar_vias).
        nodos_parada: stop_id -> nodo de la parada (o (nodo, distancia), como enganchar_pie).
        a_latlon: (x, y) -> (lat, lon).
        simplificar_m: tolerancia de Douglas-Peucker de la geometría.
        radio_m, radio_varias_m: radios del enganche (enganche_m y enganche_varias_m).
        corte_m: camino más largo que se busca desde un punto libre.
    """
    principal = max(nx.weakly_connected_components(G), key=len)
    ll = {n: a_latlon(G.nodes[n]["x"], G.nodes[n]["y"]) for n in principal}
    e5 = {n: (_e5(la), _e5(lo)) for n, (la, lo) in ll.items()}
    nodos = sorted(principal, key=lambda n: (e5[n], str(n)))
    idx = {n: i for i, n in enumerate(nodos)}
    lats, lons = [e5[n][0] for n in nodos], [e5[n][1] for n in nodos]
    lat0, lon0 = (min(lats) + max(lats)) // 2, (min(lons) + max(lons)) // 2

    # Aristas no dirigidas: una por pareja de sentidos (misma vía, mismos extremos y largo). La
    # lista de highway que junta osmnx puede venir en otro orden en cada sentido: se ordena
    vistas, aristas = set(), []
    for u, v, d in G.edges(data=True):
        if u not in principal:
            continue
        hw = d.get("highway")
        clave = (frozenset((u, v)), d.get("orig"), tuple(sorted(map(str, hw if isinstance(hw, list) else [hw]))),
                 round(d["length"], 2))
        if clave in vistas:
            continue
        vistas.add(clave)
        aristas.append((u, v, d))
    # Cada arista de a a b con a <= b (la geometría, en ese sentido), por a, b y largo
    filas = []
    for n, (u, v, d) in enumerate(aristas):
        geo = d.get("geometry")
        medio = [tuple(_e5(c) for c in a_latlon(x, y)) for x, y in
                 (simplificar_xy(list(geo.coords), simplificar_m)[1:-1] if geo is not None else [])]
        a, b = idx[u], idx[v]
        if b < a:
            a, b, medio = b, a, medio[::-1]
        via = ("o", d["orig"]) if d.get("orig") is not None else ("x", n)
        filas.append((a, b, math.floor(d["length"] * 10 + 0.5), _clase(d), medio, via))
    filas.sort(key=lambda f: f[:3])

    out = bytearray(P.MAGIA)
    for x in (P.VERSION, len(nodos), len(filas), len(nodos_parada), round(radio_m * 10), round(radio_varias_m * 10),
              round(corte_m * 10)):
        _varint(x, out)
    _zz(lat0, out)
    _zz(lon0, out)
    out += struct.pack("<dd", KY * math.cos(math.radians(lat0 / 100000.0)), KY)
    for col, ini in ((lats, lat0), (lons, lon0)):
        prev = ini
        for c in col:
            _zz(c - prev, out)
            prev = c
    pa = 0
    for a, *_ in filas:
        _varint(a - pa, out)
        pa = a
    for a, b, *_ in filas:
        _varint(b - a, out)
    for f in filas:
        _varint(f[2], out)
    out += bytes(f[3] for f in filas)
    for f in filas:
        _varint(len(f[4]), out)
    for a, _, _, _, medio, _ in filas:
        qla, qlo = lats[a], lons[a]
        for la, lo in medio:
            _zz(la - qla, out)
            _zz(lo - qlo, out)
            qla, qlo = la, lo
    ultima: dict[Any, int] = {}     # vía -> última arista suya
    for i, f in enumerate(filas):
        _varint(i - ultima[f[5]] if f[5] in ultima else 0, out)
        ultima[f[5]] = i
    for sid in sorted(nodos_parada):
        n = nodos_parada[sid]
        n = n[0] if isinstance(n, tuple) else n
        bid = sid.encode("utf-8")
        _varint(len(bid), out)
        out += bid
        _varint(idx[n], out)
    return bytes(out)


def generar(config: dict[str, Any], forzar: bool = False) -> dict[str, Any] | None:
    """Genera datos/gtfs/peatonal.bin (si no está ya hecho con la misma firma).

    Parámetros:
        config: configuración cargada.
        forzar: rehacerlo aunque la firma no haya cambiado.
    Devuelve:
        el contenido de peatonal.json (firma, sha256, bytes, recuentos, de_cache) o None si no
        hay extracto OSM (se borra el grafo anterior: el router sigue en línea recta x factor).
    """
    from pipeline.trasbordos_peatonales import ENGANCHE, caminos_de_config, enlaces_de_config, grafo_con_paradas, huella_a_mano

    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    ruta_bin, ruta_info = gtfs / "peatonal.bin", gtfs / "peatonal.json"
    pbf = extracto_vigente(config)
    if pbf is None:
        ruta_bin.unlink(missing_ok=True)
        ruta_info.unlink(missing_ok=True)
        return None
    cp = config["osm"]["peatonal"]
    with open(gtfs / "unificado" / "stops.txt", encoding="utf-8-sig", newline="") as f:
        paradas = {r["stop_id"]: (float(r["stop_lat"]), float(r["stop_lon"])) for r in csv.DictReader(f)}
    enlaces, avisos = enlaces_de_config(config, paradas)
    huella = hashlib.md5(repr((sorted(paradas.items()), huella_a_mano(enlaces, caminos_de_config(config))))
                         .encode()).hexdigest()[:12]
    firma = firma_osm(pbf, f"peatonal={P.VERSION}|enganche={ENGANCHE}:{cp['enganche_m']}:{cp['enganche_varias_m']}"
                           f"|corte={cp['corte_m']}|simplificar={cp['simplificar_m']}|datos={huella}", "pie")
    if not forzar and ruta_bin.exists() and ruta_info.exists():
        info = json.loads(ruta_info.read_text(encoding="utf-8"))
        if info.get("firma") == firma and info.get("sha256") == hashlib.sha256(ruta_bin.read_bytes()).hexdigest():
            return {**info, "de_cache": True}
    t0 = time.perf_counter()
    G, nodos, _, a_latlon, _ = grafo_con_paradas(config, pbf, paradas, enlaces, antes_de_enganchar=etiquetar_vias)
    datos = codificar(G, nodos, a_latlon, cp["simplificar_m"], cp["enganche_m"], cp["enganche_varias_m"], cp["corte_m"])
    g = P.leer(datos)
    info = {"firma": firma, "sha256": hashlib.sha256(datos).hexdigest(), "bytes": len(datos),
            "nodos": len(g.x), "aristas": len(g.a), "paradas": len(g.paradas), "avisos": avisos,
            "segundos": round(time.perf_counter() - t0, 1)}
    tmp = ruta_bin.with_suffix(".tmp")
    tmp.write_bytes(datos)
    tmp.replace(ruta_bin)
    ruta_info.write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
    return {**info, "de_cache": False}


def main() -> int:
    """Genera el grafo peatonal y muestra el resumen."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    forzar = "--forzar" in sys.argv[1:]
    info = generar(cargar_config(), forzar)
    if info is None:
        print("Sin extracto OSM: no hay grafo peatonal (los puntos libres siguen en línea recta x factor)")
        return 0
    print(f"Grafo peatonal{' (sin cambios)' if info['de_cache'] else ''}: {info['nodos']} nodos, {info['aristas']} aristas, "
          f"{info['paradas']} paradas, {info['bytes'] / 1024:.0f} KB sin comprimir")
    for a in info.get("avisos", []):
        print(f"AVISO: {a}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
