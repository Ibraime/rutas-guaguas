"""Carga de un GTFS en estructuras planas para RAPTOR.

Todo se guarda en listas de enteros/flotantes indexadas, con "offset + longitud" para
las listas de longitud variable (paradas de una ruta, viajes de una ruta, horas de un
viaje, rutas de una parada, transbordos de una parada). Así el port a JavaScript es
directo (arrays tipados) y no depende de diccionarios ni objetos de Python.

Glosario:
    parada: índice 0..S-1 (stop_id original en red.stop_ids).
    línea: route_id del GTFS (lo que ve el usuario: "12", "L1"...).
    ruta RAPTOR: patrón de paradas exacto de una línea, con viajes que nunca se
        adelantan entre sí (FIFO). Una línea suele tener varias.
    viaje: trip del GTFS, índice 0..T-1 en toda la red, agrupados por ruta y ordenados por salida.
"""

from __future__ import annotations

import csv
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pipeline.operadores import PRINCIPAL, Operador, todos
from pipeline.raptor_ref.calendario import Calendario, CalendarioCompuesto, leer_festivos_extra
from pipeline.raptor_ref.geo import haversine_m, segundos_andando


@dataclass
class Red:
    """Red de transporte lista para RAPTOR (ver glosario del módulo)."""

    # Paradas
    stop_ids: list[str] = field(default_factory=list)
    stop_nombres: list[str] = field(default_factory=list)
    stop_lat: list[float] = field(default_factory=list)
    stop_lon: list[float] = field(default_factory=list)
    # Líneas
    linea_ids: list[str] = field(default_factory=list)
    linea_nombres: list[str] = field(default_factory=list)
    linea_largos: list[str] = field(default_factory=list)
    linea_operador: list[str] = field(default_factory=list)       # id del operador
    # Operadores por id (pipeline/operadores.py): el principal, el primero. En el paquete de la app,
    # "operadores_info"
    operadores: dict[str, Operador] = field(default_factory=lambda: {PRINCIPAL.id: PRINCIPAL})
    # Rutas RAPTOR
    ruta_linea: list[int] = field(default_factory=list)
    ruta_paradas_ini: list[int] = field(default_factory=list)
    ruta_n_paradas: list[int] = field(default_factory=list)
    ruta_paradas: list[int] = field(default_factory=list)  # plano
    # Alineados con ruta_paradas (1 valor por posición de cada ruta):
    ruta_estimada: list[int] = field(default_factory=list)      # 1 = hora estimada (≈)
    ruta_min_cabecera: list[float] = field(default_factory=list)  # min estimados desde cabecera (-1 = n/d)
    ruta_margen: list[int] = field(default_factory=list)        # s extra de trasbordo al subir aquí
    ruta_margen_llegada: list[int] = field(default_factory=list)  # s extra de trasbordo al bajar aquí
    ruta_viajes_ini: list[int] = field(default_factory=list)
    ruta_n_viajes: list[int] = field(default_factory=list)
    # Viajes (índice en toda la red, contiguos por ruta)
    viaje_ids: list[str] = field(default_factory=list)
    viaje_servicio: list[int] = field(default_factory=list)
    viaje_destino: list[str] = field(default_factory=list)  # trip_headsign
    viaje_horas_ini: list[int] = field(default_factory=list)
    llegadas: list[int] = field(default_factory=list)  # plano, segundos desde 00:00 del día de servicio
    salidas: list[int] = field(default_factory=list)   # plano
    # Índice inverso parada -> (ruta, posición)
    parada_rutas_ini: list[int] = field(default_factory=list)
    parada_rutas_n: list[int] = field(default_factory=list)
    parada_rutas_ruta: list[int] = field(default_factory=list)
    parada_rutas_pos: list[int] = field(default_factory=list)
    # Transbordos a pie parada -> parada (sin incluir la propia parada)
    transb_ini: list[int] = field(default_factory=list)
    transb_n: list[int] = field(default_factory=list)
    transb_destino: list[int] = field(default_factory=list)
    transb_seg: list[int] = field(default_factory=list)
    # Accesos a pie parada -> parada desde el origen y hasta el destino: igual que los
    # transbordos, con un radio mayor. acc_real = 1 si el camino por calles es conocido.
    acc_ini: list[int] = field(default_factory=list)
    acc_n: list[int] = field(default_factory=list)
    acc_destino: list[int] = field(default_factory=list)
    acc_seg: list[int] = field(default_factory=list)
    acc_real: list[int] = field(default_factory=list)

    calendario: CalendarioCompuesto | None = None
    # Grafo peatonal (raptor_ref/peatonal.py), opcional: tramos andando desde o hasta un punto libre
    peatonal: Any = None
    peatonal_nodo: list[int] = field(default_factory=list)   # parada -> nodo del grafo (-1 = no está)
    avisos: list[str] = field(default_factory=list)

    def salida(self, viaje: int, pos: int) -> int:
        """Hora de salida (s) del viaje en la posición `pos` de su ruta.

        Parámetros:
            viaje: índice del viaje.
            pos: posición de la parada dentro de la ruta (0 = cabecera).
        """
        return self.salidas[self.viaje_horas_ini[viaje] + pos]

    def llegada(self, viaje: int, pos: int) -> int:
        """Hora de llegada (s) del viaje en la posición `pos` de su ruta.

        Parámetros:
            viaje: índice del viaje.
            pos: posición de la parada dentro de la ruta.
        """
        return self.llegadas[self.viaje_horas_ini[viaje] + pos]

    def margen_subida(self, ruta: int, pos: int) -> int:
        """Segundos de margen extra de trasbordo al subir en la posición `pos` de la ruta.

        Es 0 si la hora es publicada; si es estimada, depende de los minutos desde la cabecera.

        Parámetros:
            ruta: índice de ruta RAPTOR.
            pos: posición dentro de la ruta.
        """
        return self.ruta_margen[self.ruta_paradas_ini[ruta] + pos]

    def margen_llegada(self, ruta: int, pos: int) -> int:
        """Segundos de margen extra para el trasbordo siguiente al BAJARSE en esa posición.

        Es 0 si la hora es publicada; si es estimada, depende de los minutos desde la
        cabecera hasta la parada de bajada.

        Parámetros:
            ruta: índice de ruta RAPTOR.
            pos: posición dentro de la ruta.
        """
        return self.ruta_margen_llegada[self.ruta_paradas_ini[ruta] + pos]

    def es_estimada(self, ruta: int, pos: int) -> bool:
        """Indica si la hora en esa posición de la ruta es estimada (se muestra con ≈).

        Parámetros:
            ruta: índice de ruta RAPTOR.
            pos: posición dentro de la ruta.
        """
        return self.ruta_estimada[self.ruta_paradas_ini[ruta] + pos] == 1

    def parada_de_ruta(self, ruta: int, pos: int) -> int:
        """Índice de parada en la posición `pos` de la ruta.

        Parámetros:
            ruta: índice de ruta RAPTOR.
            pos: posición dentro de la ruta.
        """
        return self.ruta_paradas[self.ruta_paradas_ini[ruta] + pos]


def _leer_csv(ruta: Path) -> list[dict[str, str]]:
    """Lee un fichero GTFS como lista de diccionarios (lista vacía si no existe).

    Parámetros:
        ruta: fichero .txt del GTFS.
    """
    if not ruta.exists():
        return []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        return [{k.strip(): (v or "").strip() for k, v in fila.items() if k} for fila in csv.DictReader(f)]


def hora_a_segundos(texto: str) -> int:
    """Convierte HH:MM:SS (HH puede ser >= 24) en segundos desde medianoche.

    Parámetros:
        texto: hora GTFS, p. ej. "24:35:00".
    """
    h, m, s = texto.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def _partir_fifo(viajes: list[tuple[int, list[int], list[int]]]) -> list[list[tuple[int, list[int], list[int]]]]:
    """Reparte los viajes de un patrón en grupos donde ninguno adelanta a otro.

    RAPTOR asume que, dentro de una ruta, si un viaje sale antes en una parada también
    pasa antes por todas las siguientes. En el GTFS real no siempre es así (p. ej.
    laborables y sábados con tiempos de recorrido distintos en el mismo patrón).
    Algoritmo voraz: se recorren los viajes por hora de salida y cada uno va al primer
    grupo cuyo último viaje no adelanta; si no cabe en ninguno, abre un grupo nuevo.

    Parámetros:
        viajes: (índice de trip, llegadas, salidas) del mismo patrón.
    """
    grupos: list[list[tuple[int, list[int], list[int]]]] = []
    for v in sorted(viajes, key=lambda x: x[2][0]):
        for g in grupos:
            ultimo = g[-1]
            if all(a <= b for a, b in zip(ultimo[1], v[1])) and all(a <= b for a, b in zip(ultimo[2], v[2])):
                g.append(v)
                break
        else:
            grupos.append([v])
    return grupos


def operador_de(identificador: str, por_defecto: str, prefijos: dict[str, str]) -> str:
    """Operador según el prefijo del ID ("MUN:17"); si no tiene, el operador por defecto.

    Parámetros:
        identificador: route_id o service_id.
        por_defecto: operador para IDs sin prefijo (GTFS de un solo operador).
        prefijos: prefijo de ID del GTFS unificado -> operador (ver pipeline/unificar.py).
    """
    prefijo = identificador.split(":", 1)[0] if ":" in identificador else ""
    return prefijos.get(prefijo, por_defecto)


def margen_por_minutos(min_cabecera: float, umbrales: list[tuple[float, int]]) -> int:
    """Margen extra (s) para subir a una guagua con hora estimada, según los minutos desde cabecera.

    Parámetros:
        min_cabecera: minutos estimados desde la cabecera hasta la parada de subida.
        umbrales: (desde_minuto, margen_s) ordenados por desde_minuto ascendente.
    """
    margen = 0
    for desde, seg in umbrales:
        if min_cabecera >= desde:
            margen = seg
    return margen


def leer_correcciones_destinos(ruta: Path | None) -> dict[str, str]:
    """Lee el CSV de correcciones de destinos (columnas original, corregido).

    Corrige erratas del GTFS de origen, p. ej. "scaleritas" -> "Escaleritas". La
    coincidencia es exacta (texto completo del trip_headsign).

    Parámetros:
        ruta: CSV (o None / inexistente = sin correcciones).
    """
    if not ruta or not ruta.exists():
        return {}
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        return {fila["original"]: fila["corregido"] for fila in csv.DictReader(lineas) if fila.get("original")}


def cargar_red(
    dir_gtfs: Path,
    ruta_festivos_extra: Path | None,
    radio_transbordo_m: float,
    velocidad_kmh: float,
    factor_linea_recta: float,
    umbrales_margen: list[tuple[float, int]] | None = None,
    operador_defecto: str = PRINCIPAL.id,
    umbrales_margen_llegada: list[tuple[float, int]] | None = None,
    ruta_correcciones_destinos: Path | None = None,
    trasbordos_osm: dict[tuple[str, str], int | None] | None = None,
    radio_acceso_m: float | None = None,
    operadores: tuple[Operador, ...] | None = None,
) -> Red:
    """Lee un GTFS (de un operador o el unificado) y construye la Red para RAPTOR.

    Descarta (y avisa) los viajes sin stop_times, con menos de 2 paradas o con un
    service_id inexistente, y las paradas por las que no pasa ningún viaje.

    Columnas extra opcionales de stop_times.txt (las pone un operador que no publica
    las horas de paso):
        x_estimada: 1 si la hora es estimada.
        x_min_cabecera: minutos estimados desde la cabecera.

    Parámetros:
        dir_gtfs: carpeta con el GTFS extraído.
        ruta_festivos_extra: CSV de festivos extra (o None).
        radio_transbordo_m: distancia máxima en línea recta para transbordos a pie.
        velocidad_kmh: velocidad andando.
        factor_linea_recta: corrección de línea recta.
        umbrales_margen: (desde_minuto, margen_s) para subidas con hora estimada.
        umbrales_margen_llegada: igual, para bajadas con hora estimada (trasbordo siguiente).
        ruta_correcciones_destinos: CSV (original, corregido) para erratas de trip_headsign.
        operador_defecto: operador de los IDs sin prefijo.
        trasbordos_osm: (stop_id desde, stop_id hasta) -> segundos andando por calles reales
            (fase 3, datos/gtfs/trasbordos_peatonales.csv). Los pares que no estén usan la
            línea recta x factor; los que van con None (camino real de más de corte_m) no
            tienen trasbordo a pie.
        radio_acceso_m: radio de los accesos desde el origen y hasta el destino (None = el
            de transbordo).
        operadores: los que puede haber, el principal primero (None = todos los del proyecto).
    """
    operadores = operadores or todos()
    red = Red(operadores={o.id: o for o in operadores})
    prefijos = {o.prefijo_id: o.id for o in operadores}
    correcciones = leer_correcciones_destinos(ruta_correcciones_destinos)
    cal_rows = _leer_csv(dir_gtfs / "calendar.txt")
    cal_dates = _leer_csv(dir_gtfs / "calendar_dates.txt")
    # Un calendario por operador (ver CalendarioCompuesto)
    ops = []
    for f in cal_rows + cal_dates:
        op = operador_de(f["service_id"], operador_defecto, prefijos)
        if op not in ops:
            ops.append(op)
    partes = []
    for op in ops:
        festivos = leer_festivos_extra(ruta_festivos_extra, op) if ruta_festivos_extra else []
        partes.append((op, Calendario(
            [f for f in cal_rows if operador_de(f["service_id"], operador_defecto, prefijos) == op],
            [f for f in cal_dates if operador_de(f["service_id"], operador_defecto, prefijos) == op],
            festivos,
        )))
    red.calendario = CalendarioCompuesto(partes)
    servicios = red.calendario.indice

    lineas = _leer_csv(dir_gtfs / "routes.txt")
    indice_linea = {}
    for f in lineas:
        indice_linea[f["route_id"]] = len(red.linea_ids)
        red.linea_ids.append(f["route_id"])
        red.linea_nombres.append(f.get("route_short_name") or f["route_id"])
        red.linea_largos.append((f.get("route_long_name") or "").replace("<br>", " / "))
        red.linea_operador.append(operador_de(f["route_id"], operador_defecto, prefijos))

    trips = {f["trip_id"]: f for f in _leer_csv(dir_gtfs / "trips.txt")}

    # stop_times agrupados por viaje: [(stop_sequence, stop_id, llegada, salida, estimada, min_cabecera)]
    por_viaje: dict[str, list[tuple[int, str, int, int, int, float]]] = defaultdict(list)
    for f in _leer_csv(dir_gtfs / "stop_times.txt"):
        llegada = f.get("arrival_time") or f.get("departure_time")
        salida = f.get("departure_time") or llegada
        if not llegada:
            continue  # parada sin hora: no se puede usar sin interpolar
        estimada = 1 if f.get("x_estimada") == "1" else 0
        min_cab = float(f["x_min_cabecera"]) if f.get("x_min_cabecera") else -1.0
        por_viaje[f["trip_id"]].append(
            (int(f["stop_sequence"]), f["stop_id"], hora_a_segundos(llegada), hora_a_segundos(salida), estimada, min_cab)
        )

    descartes = {"sin stop_times": 0, "menos de 2 paradas": 0, "sin servicio": 0, "línea inexistente": 0}
    patrones: dict[tuple[int, tuple[str, ...]], list] = defaultdict(list)
    lista_trips = list(trips.values())
    for t in lista_trips:
        filas = sorted(por_viaje.get(t["trip_id"], []))
        if not filas:
            descartes["sin stop_times"] += 1
        elif len(filas) < 2:
            descartes["menos de 2 paradas"] += 1
        elif t["service_id"] not in servicios:
            descartes["sin servicio"] += 1
        elif t["route_id"] not in indice_linea:
            descartes["línea inexistente"] += 1
        else:
            clave = (indice_linea[t["route_id"]], tuple(f[1] for f in filas))
            patrones[clave].append((t, [f[2] for f in filas], [f[3] for f in filas],
                                    [f[4] for f in filas], [f[5] for f in filas]))
    for motivo, n in descartes.items():
        if n:
            red.avisos.append(f"Descartados {n} viajes: {motivo}")

    # Paradas usadas por algún viaje válido
    todas = {f["stop_id"]: f for f in _leer_csv(dir_gtfs / "stops.txt")}
    usadas = {sid for (_, secuencia) in patrones for sid in secuencia}
    faltan = usadas - set(todas)
    if faltan:
        raise ValueError(f"stop_times usa paradas que no están en stops.txt: {sorted(faltan)[:5]}")
    indice_parada = {}
    for sid, f in todas.items():
        if sid in usadas:
            indice_parada[sid] = len(red.stop_ids)
            red.stop_ids.append(sid)
            red.stop_nombres.append(f.get("stop_name", sid))
            red.stop_lat.append(float(f["stop_lat"]))
            red.stop_lon.append(float(f["stop_lon"]))
    if len(todas) - len(usadas):
        red.avisos.append(f"Descartadas {len(todas) - len(usadas)} paradas sin viajes")

    # Rutas RAPTOR: patrón exacto (por línea) partido en grupos FIFO
    n_partidos = 0
    for (linea, secuencia), viajes in sorted(patrones.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        grupos = _partir_fifo([(i, v[1], v[2]) for i, v in enumerate(viajes)])
        n_partidos += len(grupos) - 1
        for grupo in grupos:
            red.ruta_linea.append(linea)
            red.ruta_paradas_ini.append(len(red.ruta_paradas))
            red.ruta_n_paradas.append(len(secuencia))
            red.ruta_paradas.extend(indice_parada[s] for s in secuencia)
            # Estimación y margen por posición: se toman del 1er viaje del grupo (con horas
            # estimadas, todos los viajes de un patrón comparten los desfases desde cabecera).
            estimadas, min_cab = viajes[grupo[0][0]][3], viajes[grupo[0][0]][4]
            for pos in range(len(secuencia)):
                red.ruta_estimada.append(estimadas[pos])
                red.ruta_min_cabecera.append(min_cab[pos])
                usa_margen = estimadas[pos] == 1 and umbrales_margen
                red.ruta_margen.append(margen_por_minutos(min_cab[pos], umbrales_margen) if usa_margen else 0)
                usa_ll = estimadas[pos] == 1 and umbrales_margen_llegada
                red.ruta_margen_llegada.append(
                    margen_por_minutos(min_cab[pos], umbrales_margen_llegada) if usa_ll else 0)
            red.ruta_viajes_ini.append(len(red.viaje_ids))
            red.ruta_n_viajes.append(len(grupo))
            for i, lleg, sal in grupo:  # lleg/sal ya vienen de viajes[i]
                t = viajes[i][0]
                red.viaje_ids.append(t["trip_id"])
                red.viaje_servicio.append(servicios[t["service_id"]])
                destino = t.get("trip_headsign", "")
                red.viaje_destino.append(correcciones.get(destino, destino))
                red.viaje_horas_ini.append(len(red.llegadas))
                red.llegadas.extend(lleg)
                red.salidas.extend(sal)
    if n_partidos:
        red.avisos.append(f"{n_partidos} rutas extra al separar viajes que se adelantan (FIFO)")

    _indexar_paradas(red)
    osm = trasbordos_osm or {}
    for pref, radio in (("transb", radio_transbordo_m), ("acc", radio_acceso_m or radio_transbordo_m)):
        ini, n, destino, seg, real = _vecinas_a_pie(red, radio, velocidad_kmh, factor_linea_recta, osm)
        for campo, valores in (("ini", ini), ("n", n), ("destino", destino), ("seg", seg)):
            setattr(red, f"{pref}_{campo}", valores)
    red.acc_real = real
    return red


def _indexar_paradas(red: Red) -> None:
    """Construye el índice inverso parada -> lista de (ruta, posición).

    Una ruta circular puede pasar 2 veces por la misma parada: aparecen 2 entradas.

    Parámetros:
        red: red con las rutas ya cargadas (se modifica in situ).
    """
    por_parada: list[list[tuple[int, int]]] = [[] for _ in red.stop_ids]
    for r in range(len(red.ruta_linea)):
        for p in range(red.ruta_n_paradas[r]):
            por_parada[red.parada_de_ruta(r, p)].append((r, p))
    for lista in por_parada:
        red.parada_rutas_ini.append(len(red.parada_rutas_ruta))
        red.parada_rutas_n.append(len(lista))
        for r, p in lista:
            red.parada_rutas_ruta.append(r)
            red.parada_rutas_pos.append(p)


def _vecinas_a_pie(red: Red, radio_m: float, velocidad_kmh: float, factor: float,
                   osm: dict[tuple[str, str], int]) -> tuple[list[int], list[int], list[int], list[int], list[int]]:
    """Paradas a menos de `radio_m` en línea recta de cada parada, con el tiempo a pie.

    Usa una rejilla de celdas de ~radio_m para no comparar todas las parejas (O(n²)).
    El tiempo es el del camino real de OSM si el par está en `osm`; si no, línea recta x factor.
    Un par que está en `osm` con None (camino real demasiado largo) no es vecino.

    Parámetros:
        red: red con paradas cargadas.
        radio_m: distancia máxima en línea recta.
        velocidad_kmh: velocidad andando.
        factor: corrección de línea recta.
        osm: (stop_id desde, stop_id hasta) -> segundos por calles reales (None = sin trasbordo).
    Devuelve:
        (inicio y número de vecinas de cada parada; y de cada vecina: parada, segundos y
        1 si el camino por calles es conocido).
    """
    r_ini: list[int] = []
    r_n: list[int] = []
    r_destino: list[int] = []
    r_seg: list[int] = []
    r_real: list[int] = []
    # 1 grado de latitud ~ 111.320 m; en longitud se multiplica por cos(lat). Se usa
    # una celda en grados algo mayor que el radio, así basta mirar las 9 vecinas.
    celda = radio_m / 111320.0 * 1.5
    rejilla: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i in range(len(red.stop_ids)):
        rejilla[(int(red.stop_lat[i] // celda), int(red.stop_lon[i] // celda))].append(i)

    for i in range(len(red.stop_ids)):
        ci, cj = int(red.stop_lat[i] // celda), int(red.stop_lon[i] // celda)
        vecinos = []
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for j in rejilla.get((ci + di, cj + dj), []):
                    if j == i:
                        continue
                    d = haversine_m(red.stop_lat[i], red.stop_lon[i], red.stop_lat[j], red.stop_lon[j])
                    if d <= radio_m:
                        clave = (red.stop_ids[i], red.stop_ids[j])
                        if clave in osm and osm[clave] is None:
                            continue  # hay camino real, pero muy largo: nunca la recta, que sería más corta
                        seg = osm.get(clave)
                        vecinos.append((seg if seg is not None else segundos_andando(d, velocidad_kmh, factor), j,
                                        int(seg is not None)))
        vecinos.sort()
        r_ini.append(len(r_destino))
        r_n.append(len(vecinos))
        for seg, j, real in vecinos:
            r_destino.append(j)
            r_seg.append(seg)
            r_real.append(real)
    return r_ini, r_n, r_destino, r_seg, r_real
