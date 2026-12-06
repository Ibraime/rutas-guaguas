"""Casos de referencia para el router en JavaScript (fase 4, paso 2).

El RAPTOR en Python (pipeline/raptor_ref) es el oráculo (DECISIONES.md, decisión 2): este
script ejecuta consultas con él y guarda la entrada y el resultado esperado en JSON. Los
tests de JS cargan el MISMO paquete de datos y deben dar exactamente lo mismo.

Salidas:
    tests/datos/referencia/sintetica/            red sintética: paquete + casos.json (en el repo)
    tests/datos/referencia/sintetica_margenes/   la misma con márgenes de trasbordo de Global
    tests/datos/referencia/sintetica_accesos/    la misma con accesos de 2 km y un camino conocido
    tests/datos/referencia/sintetica_empate/     la misma con 2 paradas en el mismo punto (desempate)
    tests/datos/referencia/sintetica_peatonal/   la misma con un grafo peatonal inventado (puntos libres)
    datos/app/ + datos/app/referencia/casos_reales.json
        red real: el paquete se reexporta desde la misma Red con la que se calculan los
        casos, así ambos coinciden siempre (fuera del repo: se generan desde los datos descargados).

Formato de un caso de planificación ("tipo": "plan"):
    entrada.origen / entrada.destino:
        {"paradas": [índices]}      la app construye el lugar (lugar_de_paradas)
        {"coords": [lat, lon]}      la app construye el lugar (lugar_de_coordenadas)
    entrada: fecha, hora (s), opciones, explicar (líneas)
    esperado: lugares, líneas de origen y destino, modo, ejecuciones de RAPTOR,
        itinerarios (todos los tramos), descartadas (motivo, detalle y "frente a") y
        explicaciones (texto de --explicar).
Casos de búsqueda ("tipo": "busqueda"): texto -> grupos de paradas (índices, nombre, líneas).
Casos del grafo peatonal ("tipo": "peatonal"): punto -> enganche (arista, fracción, coste),
    fuentes y decímetros hasta cada parada alcanzada (raptor_ref/peatonal.py).
Casos de selección ("tipo": "seleccion"): itinerarios hechos a mano -> planificador.seleccionar
    (orden, horizonte, trasbordos, andar, duplicada, combinación, absurda, ventana). Cubren
    descartes que casi nunca salen en consultas reales.

Uso: python -m pipeline.casos_referencia
"""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from pipeline.config import RAIZ_PROYECTO, cargar_config, ruta_proyecto
from pipeline.exportar_app import exportar, exportar_red
from pipeline.raptor_ref.cli import nombre_linea
from pipeline.raptor_ref.datos import Red, cargar_red, hora_a_segundos
from pipeline.raptor_ref.geo import normalizar
from pipeline.raptor_ref.planificador import (
    LugarAmbiguo, Opciones, Parametros, agrupar_paradas, combinacion, describir_grupo, explicar_linea,
    lugar_de_paradas, planificar, resolver_lugar, seleccionar,
)
from pipeline.raptor_ref.raptor import Itinerario, Tramo

FORMATO = 1
DIR_REFERENCIA = RAIZ_PROYECTO / "tests" / "datos" / "referencia"
RED_SINTETICA = RAIZ_PROYECTO / "tests" / "datos" / "red_sintetica"


# ------------------------------------------------------------------ serialización


def _lugar(lugar) -> dict[str, Any]:
    """Lugar resuelto: centro, accesos (parada, segundos) y paradas propias.

    Parámetros:
        lugar: planificador.Lugar.
    """
    return {"lat": lugar.lat, "lon": lugar.lon, "paradas": [[s, seg] for s, seg in lugar.paradas],
            "propias": list(lugar.paradas_propias), "lejos": [[s, seg] for s, seg in lugar.lejos]}


def _tramo(t) -> dict[str, Any]:
    """Tramo con todos sus campos (índices de la red).

    Parámetros:
        t: raptor.Tramo.
    """
    return {"tipo": t.tipo, "desde": t.desde, "hasta": t.hasta, "salida": t.salida, "llegada": t.llegada,
            "ruta": t.ruta, "linea": t.linea, "viaje": t.viaje, "dia": t.dia,
            "pos_subida": t.pos_subida, "pos_bajada": t.pos_bajada}


def _resumen(red: Red, it: Itinerario) -> str:
    """Texto legible de un itinerario (solo para quien lea el JSON).

    Parámetros:
        red: red.
        it: itinerario.
    """
    def hhmm(s):
        """Segundos -> HH:MM (+d)."""
        d, r = divmod(s, 86400)
        return f"{r // 3600:02d}:{r % 3600 // 60:02d}" + (f"+{d}" if d else "")
    nombre = (lambda l: nombre_linea(red, l)) if red is not None else str
    lineas = " > ".join(nombre(t.linea) for t in it.guaguas) or "andando"
    return f"{lineas} | {hhmm(it.salida)}-{hhmm(it.llegada)} | trasb {it.trasbordos} | andar {it.segundos_andando} s"


def _itinerario(red: Red, it: Itinerario) -> dict[str, Any]:
    """Itinerario completo.

    Parámetros:
        red: red.
        it: itinerario.
    """
    return {"resumen": _resumen(red, it), "solo_andando": it.solo_andando, "linea_forzada": it.linea_forzada,
            "tramos": [_tramo(t) for t in it.tramos]}


def _ref(red: Red, it: Itinerario | None) -> dict[str, Any] | None:
    """Identificación compacta de un itinerario (para descartadas y "frente a").

    Parámetros:
        red: red.
        it: itinerario o None.
    """
    if it is None:
        return None
    return {"resumen": _resumen(red, it), "firma": [list(x) for x in it.firma()] if not it.solo_andando else "andando",
            "combinacion": list(combinacion(it)), "salida": it.salida, "llegada": it.llegada}


def caso_plan(red: Red, p: Parametros, id_: str, descripcion: str, origen: Any, destino: Any, fecha: date,
              hora: str, opciones: dict[str, Any] | None = None, explicar: list[str] | None = None) -> dict[str, Any]:
    """Ejecuta una consulta con el planificador de Python y devuelve el caso.

    Parámetros:
        red: red.
        p: parámetros.
        id_: identificador del caso.
        descripcion: qué cubre.
        origen, destino: lista de índices de parada, o texto de coordenadas "lat,lon".
        fecha: fecha de consulta.
        hora: "HH:MM".
        opciones: campos de Opciones.
        explicar: líneas para --explicar.
    """
    def lugar(spec):
        """(lugar, entrada JSON) a partir de la especificación."""
        if isinstance(spec, str):
            l = resolver_lugar(red, spec, p)
            return l, {"coords": [l.lat, l.lon]}
        return lugar_de_paradas(red, spec, ""), {"paradas": list(spec)}

    o, eo = lugar(origen)
    d, ed = lugar(destino)
    opciones = opciones or {}
    plan = planificar(red, o, d, fecha, hora_a_segundos(hora + ":00"), p, Opciones(**opciones))
    explicaciones = {l: explicar_linea(red, plan, l, p, nombre_linea) for l in (explicar or [])}
    return {
        "id": id_, "tipo": "plan", "descripcion": descripcion,
        "entrada": {"origen": eo, "destino": ed, "fecha": fecha.isoformat(), "hora": plan.hora,
                    "opciones": opciones, "explicar": explicar or []},
        "esperado": {
            "origen": _lugar(o), "destino": _lugar(d), "modo": plan.modo, "ejecuciones": plan.ejecuciones,
            "lineas_origen": plan.lineas_origen, "lineas_destino": plan.lineas_destino,
            "itinerarios": [_itinerario(red, it) for it in plan.itinerarios],
            "descartadas": [{"motivo": x.motivo, "detalle": x.detalle, "itinerario": _ref(red, x.itinerario),
                             "frente_a": _ref(red, x.frente_a)} for x in plan.descartadas],
            "explicaciones": explicaciones,
        },
    }


def caso_busqueda(red: Red, p: Parametros, texto: str) -> dict[str, Any]:
    """Búsqueda por nombre: grupos de paradas como los forma resolver_lugar.

    Coincidencia exacta del nombre normalizado; si no hay, contiene el texto. Los grupos
    se forman con enlace completo a <= radio de origen (agrupar_paradas).

    Parámetros:
        red: red.
        p: parámetros.
        texto: lo que escribe el usuario.
    """
    buscado = normalizar(texto)
    nombres = [normalizar(n) for n in red.stop_nombres]
    grupos = []
    if buscado:
        coinc = [s for s, n in enumerate(nombres) if n == buscado] or \
                [s for s, n in enumerate(nombres) if buscado in n]
        for g in agrupar_paradas(red, coinc, nombres, p.radio_origen_m) if coinc else []:
            dg = describir_grupo(red, g)
            grupos.append({"paradas": g, "nombre": dg.nombre, "lineas": dg.lineas})
    return {"id": f"busqueda: {texto!r}", "tipo": "busqueda", "entrada": {"texto": texto},
            "esperado": {"normalizado": buscado, "grupos": grupos}}


def _it_mano(guaguas: list[tuple[int, int]], salida: str, llegada: str, andar_ini: int = 0,
             andar_medio: int = 0) -> Itinerario:
    """Itinerario hecho a mano: (línea, viaje) de cada guagua, horas y tramos andando.

    Parámetros:
        guaguas: (línea, viaje) de cada guagua; vacío = todo andando.
        salida, llegada: "HH:MM".
        andar_ini: segundos andando al principio.
        andar_medio: segundos andando entre la 1ª y la 2ª guagua.
    """
    t0, t1 = hora_a_segundos(salida + ":00"), hora_a_segundos(llegada + ":00")
    if not guaguas:
        return Itinerario([Tramo("andar", -1, -1, t0, t1)], solo_andando=True)
    tramos, t = [], t0
    if andar_ini:
        tramos.append(Tramo("andar", -1, 0, t, t + andar_ini))
        t += andar_ini
    paso = (t1 - t - andar_medio) // len(guaguas)
    for i, (linea, viaje) in enumerate(guaguas):
        fin = t1 if i == len(guaguas) - 1 else t + paso
        tramos.append(Tramo("guagua", 0, 0, t, fin, ruta=linea, linea=linea, viaje=viaje))
        t = fin
        if i == 0 and andar_medio and len(guaguas) > 1:
            tramos.append(Tramo("andar", 0, 1, t, t + andar_medio))
            t += andar_medio
    return Itinerario(tramos)


def casos_seleccion(p: Parametros) -> list[dict[str, Any]]:
    """Casos de planificador.seleccionar con itinerarios hechos a mano (sin red).

    Parámetros:
        p: parámetros (horizonte 6 h, ventana 30 min).
    """
    def candidatos():
        """Lista nueva de candidatos (seleccionar los ordena in situ)."""
        return [
            _it_mano([(24, 1), (32, 2)], "09:38", "09:59"),                      # buena
            _it_mano([(21, 3), (24, 1), (32, 2)], "09:35", "09:59", andar_ini=60),  # absurda frente a la anterior
            _it_mano([(24, 1), (32, 2)], "09:30", "09:59"),                      # duplicada (mismos viajes)
            _it_mano([(24, 11), (32, 12)], "09:45", "10:10"),                    # misma combinación, peor
            _it_mano([(40, 20)], "15:30", "16:00"),                              # horizonte
            _it_mano([(1, 30), (2, 31), (3, 32)], "09:10", "09:55"),             # 2 trasbordos
            _it_mano([(50, 40)], "09:00", "09:50", andar_ini=25 * 60),           # tramo andando de 25 min
            _it_mano([(41, 21)], "09:50", "10:45"),                              # fuera de la ventana
            _it_mano([(9, 5), (32, 2)], "09:43", "09:59"),                       # empate: sale más tarde
            _it_mano([(24, 6), (33, 7)], "09:30", "09:59", andar_ini=300),
            _it_mano([(21, 8), (24, 6), (33, 7)], "09:35", "09:58"),             # más guaguas, menos andar: no absurda
            _it_mano([(60, 50), (61, 51)], "09:20", "10:05", andar_medio=8 * 60),
            _it_mano([], "09:00", "10:20"),                                      # todo andando
        ]
    hora = hora_a_segundos("09:00:00")
    variantes = [("llegada", 2, 20), ("trasbordos", 2, 20), ("andar", 2, 20), ("llegada", 1, 10), ("llegada", 0, 30)]
    casos = []
    for orden, max_t, max_andar in variantes:
        entrada = candidatos()
        o = Opciones(max_trasbordos=max_t, max_tramo_andar_min=max_andar, orden=orden)
        mostrados, desc = seleccionar(candidatos(), hora, p, o, max_andar * 60)
        casos.append({
            "id": f"seleccion {orden} max_trasbordos={max_t} max_andar={max_andar}", "tipo": "seleccion",
            "descripcion": "todos los motivos de descarte y los desempates, con itinerarios hechos a mano",
            "entrada": {"hora": hora, "opciones": {"orden": orden, "max_trasbordos": max_t,
                                                   "max_tramo_andar_min": max_andar},
                        "max_tramo_s": max_andar * 60,
                        "candidatos": [{"solo_andando": it.solo_andando, "linea_forzada": it.linea_forzada,
                                        "tramos": [_tramo(t) for t in it.tramos]} for it in entrada]},
            "esperado": {"itinerarios": [_ref(None, it) for it in mostrados],
                         "descartadas": [{"motivo": x.motivo, "detalle": x.detalle, "itinerario": _ref(None, x.itinerario),
                                          "frente_a": _ref(None, x.frente_a)} for x in desc]},
        })
    return casos


def guardar(ruta: Path, casos: list[dict[str, Any]], sha256: str) -> None:
    """Escribe el fichero de casos.

    Parámetros:
        ruta: casos.json.
        casos: lista de casos.
        sha256: SHA-256 del red.bin con el que se calcularon.
    """
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_text(json.dumps({"formato": FORMATO, "paquete_sha256": sha256, "casos": casos},
                               ensure_ascii=False, indent=1), encoding="utf-8")


# ------------------------------------------------------------------ red sintética


def _params_sinteticos() -> Parametros:
    """Parámetros de los tests de la red sintética (tests/test_raptor.py)."""
    return Parametros(velocidad_kmh=4.5, factor=1.3, radio_origen_m=600, radio_transbordo_m=500, trasbordo_min_s=120)


def _exportar_sintetica(red: Red, carpeta: Path, p: Parametros, peatonal_bin: bytes | None = None) -> str:
    """Exporta la red sintética y devuelve el SHA-256 del binario.

    Parámetros:
        red: red sintética.
        carpeta: salida.
        p: parámetros.
        peatonal_bin: grafo peatonal (peatonal.bin) que va con el paquete, o None.
    """
    import gzip
    import hashlib

    peatonal = None
    if peatonal_bin is not None:
        carpeta.mkdir(parents=True, exist_ok=True)
        (carpeta / "peatonal.bin.gz").write_bytes(gzip.compress(peatonal_bin, 9, mtime=0))
        peatonal = {"sha256": hashlib.sha256(peatonal_bin).hexdigest(), "bytes": len(peatonal_bin)}
    parametros = {"velocidad_kmh": p.velocidad_kmh, "factor_linea_recta": p.factor, "radio_origen_m": p.radio_origen_m,
                  "radio_transbordo_m": p.radio_transbordo_m, "trasbordo_min_s": p.trasbordo_min_s,
                  "max_tramo_s": p.max_tramo_s, "horizonte_s": p.horizonte_s, "ventana_s": p.ventana_s,
                  "max_parejas": p.max_parejas, "radio_acceso_m": p.radio_acceso_m, "sust_max_s": p.sust_max_s,
                  "sust_margen_s": p.sust_margen_s, "sust_extra_s": p.sust_extra_s}
    manifiesto = carpeta / "red.json"
    anterior = manifiesto.read_text(encoding="utf-8") if manifiesto.exists() else None
    exportar_red(red, carpeta, parametros, date(2026, 1, 1), date(2027, 1, 31), [], [], {}, p.radio_origen_m,
                 peatonal=peatonal)
    conservar_si_solo_cambia_la_fecha(manifiesto, anterior)
    return json.loads(manifiesto.read_text(encoding="utf-8"))["sha256"]


def conservar_si_solo_cambia_la_fecha(manifiesto: Path, anterior: str | None) -> bool:
    """Deja el red.json anterior si el nuevo solo cambia en la fecha de generación ("generado").

    Así regenerar los casos sin cambios en la red no deja cambios en el repositorio (antes había
    que restaurarlos con git checkout). Devuelve True si se ha dejado el anterior.

    Parámetros:
        manifiesto: red.json recién escrito.
        anterior: texto del red.json que había antes, o None si no había.
    """
    if anterior is None:
        return False
    nuevo, viejo = json.loads(manifiesto.read_text(encoding="utf-8")), json.loads(anterior)
    if {**nuevo, "generado": None} != {**viejo, "generado": None}:
        return False
    manifiesto.write_text(anterior, encoding="utf-8")
    return True


def grafo_sintetico(red: Red) -> bytes:
    """Grafo peatonal inventado sobre la red sintética (peatonal.bin), en EPSG:32628.

    Cuadrícula de calles (residential; la columna de -15,385, sendero) a 3 m al norte de las filas
    de paradas, una primary con acera a 9 m (28,105), otra primary sin acera (28,135), un trozo
    de acera aislado (28,115) y nada al norte de 28,14. Las paradas se enganchan con
    enganchar_pie, como en el grafo real.

    Parámetros:
        red: red sintética (sus paradas).
    """
    import networkx as nx
    from shapely.geometry import LineString

    from pipeline.grafo_peatonal import codificar, etiquetar_vias
    from pipeline.osm_red import enganchar_pie
    from pipeline.trazados import proyector

    a_xy, a_latlon = proyector("EPSG:32628")
    G = nx.MultiDiGraph()

    def via(u, v, la_lo: list[tuple[float, float]], hw) -> None:
        """Vía de u a v por esos puntos (lat, lon), en los 2 sentidos."""
        pts = [a_xy(la, lo) for la, lo in la_lo]
        G.add_node(u, x=pts[0][0], y=pts[0][1])
        G.add_node(v, x=pts[-1][0], y=pts[-1][1])
        g = LineString(pts)
        G.add_edge(u, v, length=g.length, geometry=g, highway=hw)
        G.add_edge(v, u, length=g.length, geometry=LineString(pts[::-1]), highway=hw)

    filas = [28.10003, 28.11003, 28.12003, 28.13003, 28.14003]
    columnas = [-15.400, -15.395, -15.390, -15.385, -15.380, -15.375, -15.370]
    for i, la in enumerate(filas):
        for j, lo in enumerate(columnas):
            if j + 1 < len(columnas):
                via(f"{i},{j}", f"{i},{j + 1}", [(la, lo), (la, columnas[j + 1])], "residential")
            if i + 1 < len(filas):
                via(f"{i},{j}", f"{i + 1},{j}", [(la, lo), (filas[i + 1], lo)], "path" if lo == -15.385 else "residential")
    # Primary con acera aparte a 9 m, unidas a las calles de -15,400 y -15,370
    via("p0", "p1", [(28.105, -15.400), (28.105, -15.370)], "primary")
    via("a0", "a1", [(28.10508, -15.400), (28.10508, -15.370)], "footway")
    for x, y in (("p0", "0,0"), ("p1", "0,6"), ("a0", "p0"), ("a1", "p1")):
        pts = [(G.nodes[n]["x"], G.nodes[n]["y"]) for n in (x, y)]
        g = LineString(pts)
        G.add_edge(x, y, length=g.length, geometry=g, highway="residential")
        G.add_edge(y, x, length=g.length, geometry=LineString(pts[::-1]), highway="residential")
    # Primary sin acera, unida a la fila de 28,13
    via("q0", "q1", [(28.135, -15.380), (28.135, -15.370)], "primary")
    via("q0", "3,4", [(28.135, -15.380), (28.13003, -15.380)], "residential")
    # Acera aislada (otro componente)
    via("s0", "s1", [(28.115, -15.3935), (28.115, -15.3915)], "footway")
    etiquetar_vias(G)
    nodos = enganchar_pie(G, {s: a_xy(red.stop_lat[i], red.stop_lon[i]) for i, s in enumerate(red.stop_ids)}, "P:", 30, 15)
    return codificar(G, nodos, a_latlon, 5, 30, 15, 3000)


def caso_peatonal(red: Red, id_: str, lat: float, lon: float) -> dict[str, Any]:
    """Enganche y distancias por el grafo peatonal desde un punto (peatonal.desde_punto).

    Parámetros:
        red: red con grafo peatonal.
        id_: identificador del caso.
        lat, lon: punto.
    """
    from pipeline.raptor_ref import peatonal

    pie = peatonal.desde_punto(red.peatonal, lat, lon)
    paradas = {str(s): pie.dist[n] for s, n in enumerate(red.peatonal_nodo) if n >= 0 and n in pie.dist}
    return {"id": id_, "tipo": "peatonal", "entrada": {"lat": lat, "lon": lon},
            "esperado": {"enganche": [list(x) for x in pie.enganche], "fuentes": [list(x) for x in pie.fuentes],
                         "paradas": paradas, "alcanzados": len(pie.dist)}}


def casos_sinteticos(dir_salida: Path = DIR_REFERENCIA) -> dict[str, int]:
    """Genera los 2 paquetes sintéticos y sus casos. Devuelve casos por paquete.

    Parámetros:
        dir_salida: carpeta de referencia (los tests la cambian por una temporal).
    """
    p = _params_sinteticos()
    martes, lunes = date(2026, 11, 24), date(2026, 11, 23)
    resumen = {}

    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    ix = {s: i for i, s in enumerate(red.stop_ids)}
    A, D, G, H, P_, Q = (ix[x] for x in "ADGHPQ")
    casos = [
        caso_plan(red, p, "A-D base", "1 por línea de origen, parejas, ajuste de salida, explicar", [A], [D],
                  martes, "07:55", explicar=["L6", "L7", "L1", "NOEXISTE"]),
        caso_plan(red, p, "A-D festivo deducido", "festivo extra (mapeo deducido)", [A], [D], date(2027, 1, 6), "07:55"),
        caso_plan(red, p, "A-D festivo GTFS", "festivo con excepciones en calendar_dates", [A], [D], date(2026, 1, 1), "07:55"),
        caso_plan(red, p, "P-Q", "orden por llegada con todo andando", [P_], [Q], martes, "08:00"),
        caso_plan(red, p, "G-H medianoche", "viaje que pasa de medianoche (día anterior)", [G], [H], martes, "00:10"),
        caso_plan(red, p, "G-H domingo", "medianoche sin servicio el día anterior", [G], [H], date(2026, 11, 29), "00:10"),
        caso_plan(red, p, "G-H horizonte", "horizonte de 6 h", [G], [H], lunes, "01:00"),
        caso_plan(red, p, "A-D 0 trasbordos", "filtro de trasbordos", [A], [D], martes, "07:55", {"max_trasbordos": 0}),
        caso_plan(red, p, "A-D 1 trasbordo", "filtro de trasbordos", [A], [D], martes, "07:55", {"max_trasbordos": 1}),
        caso_plan(red, p, "A-D global", "filtro de operador", [A], [D], martes, "07:55", {"operador": "global"},
                  explicar=["L1"]),
        caso_plan(red, p, "A-D orden trasbordos", "orden", [A], [D], martes, "07:55", {"orden": "trasbordos"}),
        caso_plan(red, p, "A-D orden andar", "orden", [A], [D], martes, "07:55", {"orden": "andar"}),
        caso_plan(red, p, "coord-D 3 min", "tramo andando > máximo: sin rutas", "28.1000,-15.4030", [D], martes,
                  "07:55", {"max_tramo_andar_min": 3}),
        caso_plan(red, p, "coord-D 10 min", "lugar por coordenadas (entrada explícita)", "28.1000,-15.4030", [D],
                  martes, "07:55", {"max_tramo_andar_min": 10}),
        caso_plan(red, p, "A-H", "otras combinaciones", [A], [H], martes, "07:30"),
        caso_plan(red, p, "M1M3-D", "lugar de 2 paradas", [ix["M1"], ix["M3"]], [D], martes, "07:00"),
        caso_plan(red, p, "A-D tarde", "sin más servicio: solo andando o nada", [A], [D], martes, "23:00"),
    ]
    casos += [caso_busqueda(red, p, t) for t in ("plaza angel", "Plaza", "xyz", "mercado", "MERCADO", "noche", "", "  ")]
    casos += casos_seleccion(p)
    carpeta = dir_salida / "sintetica"
    guardar(carpeta / "casos.json", casos, _exportar_sintetica(red, carpeta, p))
    resumen["sintetica"] = len(casos)

    # Variante con márgenes de Global: 60 s al subir a L2 en C y 60 s al bajar de L1 en C
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    for r in range(len(red.ruta_linea)):
        if red.linea_nombres[red.ruta_linea[r]] == "L2":
            red.ruta_margen[red.ruta_paradas_ini[r]] = 60
        if red.linea_nombres[red.ruta_linea[r]] == "L1":
            red.ruta_margen_llegada[red.ruta_paradas_ini[r] + 2] = 60
    casos = [caso_plan(red, p, f"A-D margenes {h}", "márgenes de subida y llegada en trasbordo y al retrasar la salida",
                       [A], [D], martes, h) for h in ("07:55", "08:05", "07:40")]
    carpeta = dir_salida / "sintetica_margenes"
    guardar(carpeta / "casos.json", casos, _exportar_sintetica(red, carpeta, p))
    resumen["sintetica_margenes"] = len(casos)

    # Variante con M2 y M3 en el mismo punto: empate en "su parada más cercana" (gana M2)
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    for sid, nombre in (("M2", "Mercado Dos"), ("M3", "Mercado Tres")):
        i = red.stop_ids.index(sid)
        red.stop_lat[i], red.stop_lon[i], red.stop_nombres[i] = 28.125, -15.40, nombre
    casos = [caso_plan(red, p, "A-D empate parada más cercana", "2 paradas de L8 a la misma distancia: gana el "
                       "stop_id menor", [A], [D], martes, "07:55", explicar=["L8"])]
    carpeta = dir_salida / "sintetica_empate"
    guardar(carpeta / "casos.json", casos, _exportar_sintetica(red, carpeta, p))
    resumen["sintetica_empate"] = len(casos)

    # Variante con accesos hasta 2 km y un camino conocido A-C de 170 s: 2 búsquedas, y a "L1 > L2"
    # le sobra la L1. Desde un punto (sin camino conocido) o con un máximo de 2 min, no se descarta.
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3, radio_acceso_m=2000,
                     trasbordos_osm={("A", "C"): 170, ("C", "A"): 170})
    p2 = replace(p, radio_acceso_m=2000)
    casos = [caso_plan(red, p2, "A-D guagua sustituible", "2 búsquedas y motivo 'sustituible'", [A], [D], martes, "07:55",
                       explicar=["L1", "L3"]),
             caso_plan(red, p2, "A-D 2 min andando", "el camino supera el máximo del usuario: no se sustituye", [A], [D],
                       martes, "07:55", {"max_tramo_andar_min": 2}, explicar=["L1"]),
             caso_plan(red, p2, "punto-D", "desde un punto: la recta no sirve para descartar", "28.1000,-15.4001", [D],
                       martes, "07:55", explicar=["L1"])]
    carpeta = dir_salida / "sintetica_accesos"
    guardar(carpeta / "casos.json", casos, _exportar_sintetica(red, carpeta, p2))
    resumen["sintetica_accesos"] = len(casos)

    # Variante con grafo peatonal: puntos libres por calles (enganche, accesos y todo andando)
    from pipeline.raptor_ref import peatonal

    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    binario = grafo_sintetico(red)
    red.peatonal = peatonal.leer(binario)
    red.peatonal_nodo = peatonal.nodos_de_paradas(red.peatonal, red.stop_ids)
    ix = {s: i for i, s in enumerate(red.stop_ids)}
    casos = [caso_peatonal(red, f"enganche {n}", la, lo) for n, la, lo in (
        ("calle", 28.10010, -15.39950), ("primary con acera", 28.10501, -15.39250),
        ("primary sin acera", 28.13490, -15.37500), ("junto a la acera aislada", 28.11505, -15.39250),
        ("en una esquina", 28.11003, -15.39000), ("lejos de todo", 28.17000, -15.38500))]
    casos += [
        caso_plan(red, p, "punto-D grafo", "accesos por el grafo peatonal", "28.1001,-15.3995", [D], martes, "07:55",
                  explicar=["L1"]),
        caso_plan(red, p, "punto-punto grafo", "todo andando por el grafo entre 2 puntos", "28.1001,-15.3995",
                  "28.1101,-15.3895", martes, "07:55"),
        caso_plan(red, p, "grupo-punto grafo", "egreso por el grafo y todo andando hasta un grupo", [A],
                  "28.1201,-15.3905", martes, "07:55"),
        caso_plan(red, p, "punto lejos-A", "a más de corte_m en recta: todo andando en recta", "28.1700,-15.3850", [A],
                  martes, "07:55"),
        caso_plan(red, p, "punto aislado-M", "punto junto a un trozo aislado: se engancha a la red principal",
                  "28.11505,-15.3925", [ix["M1"]], martes, "07:00"),
    ]
    carpeta = dir_salida / "sintetica_peatonal"
    guardar(carpeta / "casos.json", casos, _exportar_sintetica(red, carpeta, p, binario))
    resumen["sintetica_peatonal"] = len(casos)
    return resumen


# ------------------------------------------------------------------ red real


def _grupo(red: Red, p: Parametros, texto: str, indice: int = 0) -> list[int]:
    """Paradas del lugar que la CLI resuelve con ese texto (o el grupo `indice` si es ambiguo).

    Parámetros:
        red: red.
        p: parámetros.
        texto: nombre o stop_id.
        indice: grupo elegido si el texto es ambiguo.
    """
    try:
        return resolver_lugar(red, texto, p).paradas_propias
    except LugarAmbiguo as e:
        return [red.stop_ids.index(s) for s in e.grupos[indice].stop_ids]


def casos_reales(config: dict[str, Any]) -> int:
    """Reexporta datos/app desde la red real y genera sus casos. Devuelve el número de casos.

    Parámetros:
        config: configuración cargada.
    """
    from pipeline.raptor_ref.planificador import cargar_red_desde_config

    red = cargar_red_desde_config(config, "unificado")
    p = Parametros.desde_config(config)
    exportar(config, red=red)
    sha = json.loads((ruta_proyecto(config["rutas"]["app"]) / "red.json").read_text(encoding="utf-8"))["sha256"]

    g = lambda texto, i=0: _grupo(red, p, texto, i)  # noqa: E731
    st, sc, teatro, isla = g("San Telmo"), g("Santa Catalina"), g("Teatro"), g("Isla Perdida")
    arenas, minilla, tamar, galdos = g("Ind. José Sánchez Peñate (C.C. Las Arenas)"), g("MUN:770"), g("Tamaraceite"), g("Alameda de Colón")
    jueves, sabado, domingo = date(2026, 12, 3), date(2026, 12, 5), date(2026, 12, 6)
    C = lambda *a, **k: caso_plan(red, p, *a, **k)  # noqa: E731
    casos = [
        C("Las Arenas-MUN:770", "regresión 17/32/49/45", arenas, minilla, jueves, "14:00", explicar=["17", "32", "49", "45"]),
        C("Teatro-Isla Perdida", "con trasbordos", teatro, isla, jueves, "08:00", explicar=["1", "ZZ"]),
        C("Santa Catalina-San Telmo", "eje principal de la ciudad", sc, st, jueves, "07:00"),
        C("Las Arenas-Santa Catalina 18:00", "laborable por la tarde", arenas, sc, jueves, "18:00"),
        C("Isla Perdida-Las Arenas", "trasbordo con un tramo a pie (probar_mapa)", isla, arenas, jueves, "18:00"),
        C("Tamaraceite-Teatro noche", "pasa de medianoche (día siguiente)", tamar, teatro, jueves, "23:30"),
        C("San Telmo-Tamaraceite 00:30", "servicios del día anterior", st, tamar, jueves, "00:30"),
        C("Teatro-Isla Perdida sábado", "sábado", teatro, isla, sabado, "12:00"),
        C("Santa Catalina-Tamaraceite domingo", "domingo", sc, tamar, domingo, "08:00"),
        C("Teatro-Isla Perdida 8/12", "festivo con excepciones en el GTFS", teatro, isla, date(2026, 12, 8), "10:00"),
        C("Teatro-Isla Perdida 6/1", "festivo deducido", teatro, isla, date(2027, 1, 6), "10:00"),
        C("San Telmo-Tamaraceite Navidad", "25/12", st, tamar, date(2026, 12, 25), "09:00"),
        C("Teatro-Isla Perdida 0 trasbordos", "filtro de trasbordos", teatro, isla, jueves, "08:00", {"max_trasbordos": 0}),
        C("Teatro-Isla Perdida 1 trasbordo", "filtro de trasbordos", teatro, isla, jueves, "08:00", {"max_trasbordos": 1}),
        C("Las Arenas-MUN:770 5 min", "filtro de minutos andando", arenas, minilla, jueves, "14:00", {"max_tramo_andar_min": 5}),
        C("Las Arenas-MUN:770 municipales", "filtro de operador", arenas, minilla, jueves, "14:00", {"operador": "municipales"}),
        C("Teatro-Isla Perdida orden trasbordos", "orden", teatro, isla, jueves, "08:00", {"orden": "trasbordos"}),
        C("Teatro-Isla Perdida orden andar", "orden", teatro, isla, jueves, "08:00", {"orden": "andar"}),
        C("Tamaraceite-Santa Catalina trasbordos max 1", "orden + filtro", tamar, sc, jueves, "18:30",
          {"orden": "trasbordos", "max_trasbordos": 1}),
        C("Teatro-Alameda de Colón", "muy cerca: todo andando", teatro, galdos, jueves, "11:00"),
        C("Tamaraceite-San Telmo", "primera hora", tamar, st, jueves, "05:00"),
        C("MUN:770-Las Arenas noche", "noche", minilla, arenas, jueves, "20:00"),
        # Viajes del día de servicio ANTERIOR (horas >= 24:00 en el GTFS)
        C("L1 nocturna domingo-lunes", "nocturna del domingo pasadas las 24:00",
          g("MUN:115"), g("MUN:934"), date(2026, 12, 7), "00:00"),
        # Puntos del mapa o GPS (lugares públicos)
        C("punto Parque Doramas-Isla Perdida", "origen por coordenadas", "28.12250,-15.42860", isla, jueves, "08:00"),
        C("Teatro-punto playa de Las Canteras", "destino por coordenadas", teatro, "28.13920,-15.43510", jueves, "17:00"),
        C("punto Parque San Telmo-punto Plaza de Santa Ana", "2 puntos: todo andando por el grafo peatonal",
          "28.10690,-15.41750", "28.10070,-15.41470", jueves, "10:00"),
        C("punto Plaza de España-Santa Catalina", "punto y grupo cercanos: todo andando hasta su parada",
          "28.13380,-15.43270", sc, jueves, "09:00"),
    ]
    casos += [caso_busqueda(red, p, t) for t in ("San Telmo", "Teatro", "isla perdida", "Tamaraceite", "las arenas",
                                                 "plaza", "Hospital", "xyz", "", "c.c.")]
    guardar(ruta_proyecto(config["rutas"]["app"]) / "referencia" / "casos_reales.json", casos, sha)
    return len(casos)


def main() -> int:
    """Genera los casos sintéticos y, si hay GTFS unificado, los reales."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    for nombre, n in casos_sinteticos().items():
        print(f"{nombre}: {n} casos")
    config = cargar_config()
    if (ruta_proyecto(config["rutas"]["gtfs"]) / "unificado" / "stop_times.txt").exists():
        print(f"real: {casos_reales(config)} casos (datos/app/referencia/casos_reales.json)")
    else:
        print("Sin GTFS unificado: no se generan los casos reales")
    return 0


if __name__ == "__main__":
    sys.exit(main())
