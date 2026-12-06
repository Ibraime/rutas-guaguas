"""Exporta la red para la PWA (fase 4): un binario con arrays de números y un JSON pequeño.

Parte de la misma Red que usa el router de Python (raptor_ref.datos.cargar_red sobre el
GTFS unificado, con los trasbordos a pie de la fase 3), así el router en JavaScript
trabaja exactamente con los mismos datos: rutas ya partidas por FIFO, márgenes de Global
por posición, segundos de trasbordo, etc.

Salida (datos/app/):
    red.bin        arrays concatenados (little-endian, cada uno alineado a 8 bytes)
    red.bin.gz     el mismo binario comprimido (gzip); la app lo descomprime con
                   DecompressionStream, porque el servidor puede no comprimir
    red.json       manifiesto: formato, SHA-256 del binario, directorio de arrays (nombre,
                   tipo, desplazamiento, longitud), textos (nombres de paradas, líneas,
                   destinos...), parámetros de config.toml, calendario y avisos por fecha,
                   festivos y metadatos de las fuentes; y "peatonal" (SHA-256 y tamaño del
                   grafo peatonal) si lo hay
    peatonal.bin.gz  grafo peatonal (grafo_peatonal.py, de datos/gtfs/peatonal.bin), comprimido;
                   opcional: sin él, los puntos libres van en línea recta x factor

Decisiones (DECISIONES.md, 12): el calendario se resuelve aquí (servicios activos por
fecha, con festivos y vacaciones) y también la vecindad a 600 m entre paradas (para
agrupar resultados de búsqueda igual que la CLI), para que el JS no dependa de cálculos
en coma flotante que podrían diferir en el último decimal.

Uso: python -m pipeline.exportar_app
"""

from __future__ import annotations

import array
import csv
import gzip
import hashlib
import json
import sys
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.raptor_ref.calendario import Calendario
from pipeline.raptor_ref.datos import Red
from pipeline.raptor_ref.geo import haversine_m, normalizar
from pipeline.vacaciones import leer_vacaciones

FORMATO = 1
ALINEACION = 8
# Tipos de array: código del módulo array de Python, nombre en JS y rango admitido
TIPOS = {
    "u8": ("B", "Uint8Array", 0, 2**8 - 1),
    "u16": ("H", "Uint16Array", 0, 2**16 - 1),
    "i16": ("h", "Int16Array", -2**15, 2**15 - 1),
    "i32": ("i", "Int32Array", -2**31, 2**31 - 1),
    "u32": ("I", "Uint32Array", 0, 2**32 - 1),
    "f64": ("d", "Float64Array", None, None),   # coordenadas con todos sus decimales
}

# Indicadores por fecha (bits de "avisos_fecha"); los textos van en el manifiesto.
AVISO_FESTIVO = 1                  # festivo (horario especial) para algún operador
AVISO_FESTIVO_DEDUCIDO = 2         # festivo sin excepciones en el GTFS de Municipales: servicios deducidos
AVISO_FESTIVOS_LOCALES = 4         # Municipales sin festivos locales confirmados para esa fecha
AVISO_VACACIONES_PROVISIONALES = 8 # vacaciones escolares con fecha de fin provisional (Global)
TEXTOS_AVISO = {
    AVISO_FESTIVO: "Festivo: horario especial.",
    AVISO_FESTIVO_DEDUCIDO: ("Festivo que no está en los datos de Guaguas Municipales: sus horarios se han "
                             "deducido de otros festivos y pueden no ser exactos."),
    AVISO_FESTIVOS_LOCALES: ("Los festivos locales de Las Palmas de Gran Canaria de esta fecha no están "
                             "confirmados: si es festivo local, los horarios de Municipales pueden no ser correctos."),
    AVISO_VACACIONES_PROVISIONALES: ("Vacaciones escolares con fecha de fin provisional: las líneas de Global con "
                                     "horario escolar/no escolar pueden no ser correctas."),
}


class ErrorExportacion(Exception):
    """Un valor no cabe en el tipo elegido o los datos son incoherentes."""


@dataclass
class ResultadoExportacion:
    """Tamaños y recuentos del paquete exportado."""

    bytes_bin: int = 0
    bytes_gz: int = 0
    bytes_json: int = 0
    bytes_json_gz: int = 0
    por_array: dict[str, tuple[int, int]] = field(default_factory=dict)  # nombre -> (bytes, bytes gzip)
    recuentos: dict[str, int] = field(default_factory=dict)
    trazos: "ResultadoExportacion | None" = None   # paquete del mapa (exportar_trazos.py)
    peatonal: dict[str, Any] | None = None          # grafo peatonal: sha256, bytes, bytes_gz
    dias: int = 0
    desde: str = ""
    hasta: str = ""


def _comprobar(nombre: str, tipo: str, valores: list[int]) -> None:
    """Lanza ErrorExportacion si algún valor no cabe en el tipo.

    Parámetros:
        nombre: nombre del array (para el mensaje).
        tipo: clave de TIPOS.
        valores: valores enteros.
    """
    _, _, minimo, maximo = TIPOS[tipo]
    if minimo is None:
        return  # coma flotante: sin rango que comprobar
    if valores and (min(valores) < minimo or max(valores) > maximo):
        raise ErrorExportacion(f"{nombre}: valores fuera de {tipo} ({min(valores)}..{max(valores)})")


def _a_bytes(tipo: str, valores: list[int]) -> bytes:
    """Serializa enteros en little-endian.

    Parámetros:
        tipo: clave de TIPOS.
        valores: valores enteros.
    """
    a = array.array(TIPOS[tipo][0], valores)
    if sys.byteorder != "little":
        a.byteswap()
    return a.tobytes()


def vecindad(red: Red, radio_m: float) -> tuple[list[int], list[int], list[int]]:
    """Para cada parada, las paradas a <= radio_m (CSR: inicio, número y destinos), sin ella misma.

    Sirve para agrupar en el móvil las paradas de una búsqueda con enlace completo
    (planificador.agrupar_paradas) sin calcular distancias en JS.

    Parámetros:
        red: red cargada.
        radio_m: distancia máxima (la de origen y destino, 600 m).
    """
    celda = radio_m / 111320.0 * 1.5
    rejilla: dict[tuple[int, int], list[int]] = {}
    for i in range(len(red.stop_ids)):
        rejilla.setdefault((int(red.stop_lat[i] // celda), int(red.stop_lon[i] // celda)), []).append(i)
    ini, n, dest = [], [], []
    for i in range(len(red.stop_ids)):
        ci, cj = int(red.stop_lat[i] // celda), int(red.stop_lon[i] // celda)
        vec = sorted(j for di in (-1, 0, 1) for dj in (-1, 0, 1) for j in rejilla.get((ci + di, cj + dj), [])
                     if j != i and haversine_m(red.stop_lat[i], red.stop_lon[i],
                                               red.stop_lat[j], red.stop_lon[j]) <= radio_m)
        ini.append(len(dest))
        n.append(len(vec))
        dest.extend(vec)
    return ini, n, dest


def calendario_por_fecha(red: Red, desde: date, hasta: date) -> tuple[bytes, int]:
    """Servicios activos de cada día de [desde, hasta] como mapa de bits.

    Fila de bytes_por_dia bytes por día; el servicio s es el bit (s % 8) del byte s // 8.

    Parámetros:
        red: red con su calendario compuesto.
        desde, hasta: primer y último día (incluidos).
    Devuelve:
        (bytes, bytes_por_dia).
    """
    n = len(red.calendario.service_ids)
    por_dia = (n + 7) // 8
    salida = bytearray()
    d = desde
    while d <= hasta:
        fila = bytearray(por_dia)
        for s, activo in enumerate(red.calendario.servicios_activos(d)):
            if activo:
                fila[s // 8] |= 1 << (s % 8)
        salida += fila
        d += timedelta(days=1)
    return bytes(salida), por_dia


def avisos_por_fecha(red: Red, desde: date, hasta: date, vacaciones_provisionales: list[tuple[date, date]]) -> list[int]:
    """Indicadores AVISO_* de cada día de [desde, hasta].

    Parámetros:
        red: red con su calendario compuesto.
        desde, hasta: primer y último día (incluidos).
        vacaciones_provisionales: periodos (inicio, fin) con fin provisional.
    """
    cal = red.calendario
    mun: Calendario | None = next((c for op, c in cal.partes if op == "municipales"), None)
    ultima_excepcion_mun = max(mun.excepciones) if mun and mun.excepciones else None
    salida = []
    d = desde
    while d <= hasta:
        v = 0
        if cal.es_festivo(d):
            v |= AVISO_FESTIVO
        if mun is not None:
            if mun.es_festivo_extra(d):
                v |= AVISO_FESTIVO_DEDUCIDO
            # Después de la última excepción publicada por Municipales no se conocen sus
            # festivos locales (los de Las Palmas de 2027 aún no están publicados).
            if ultima_excepcion_mun is None or d > ultima_excepcion_mun:
                v |= AVISO_FESTIVOS_LOCALES
        if any(a <= d <= b for a, b in vacaciones_provisionales):
            v |= AVISO_VACACIONES_PROVISIONALES
        salida.append(v)
        d += timedelta(days=1)
    return salida


def arrays_red(red: Red) -> tuple[list[tuple[str, str, list[int]]], list[str], list[str]]:
    """Arrays numéricos de la red: (nombre, tipo, valores), más las tablas de destinos y operadores.

    Las horas de salida se guardan como diferencia con la llegada (casi siempre 0, que
    comprime muy bien). Las coordenadas van en Float64, exactamente las de Python: con
    menos precisión, el centro de un lugar y las distancias del JS no coincidirían.

    Parámetros:
        red: red cargada.
    """
    destinos = sorted(set(red.viaje_destino))
    idx_destino = {t: i for i, t in enumerate(destinos)}
    dif = [s - l for s, l in zip(red.salidas, red.llegadas)]
    if dif and min(dif) < 0:
        raise ErrorExportacion("Hay salidas anteriores a la llegada en la misma parada")
    ops = sorted(set(red.linea_operador))
    return [
        ("stop_lat", "f64", red.stop_lat),
        ("stop_lon", "f64", red.stop_lon),
        ("linea_operador", "u8", [ops.index(o) for o in red.linea_operador]),
        ("ruta_linea", "u16", red.ruta_linea),
        ("ruta_paradas_ini", "u32", red.ruta_paradas_ini),
        ("ruta_n_paradas", "u16", red.ruta_n_paradas),
        ("ruta_paradas", "u16", red.ruta_paradas),
        ("ruta_estimada", "u8", red.ruta_estimada),
        ("ruta_min_cabecera", "i16", [round(x) for x in red.ruta_min_cabecera]),
        ("ruta_margen", "i16", red.ruta_margen),
        ("ruta_margen_llegada", "i16", red.ruta_margen_llegada),
        ("ruta_viajes_ini", "u32", red.ruta_viajes_ini),
        ("ruta_n_viajes", "u16", red.ruta_n_viajes),
        ("viaje_servicio", "u16", red.viaje_servicio),
        ("viaje_destino", "u16", [idx_destino[t] for t in red.viaje_destino]),
        ("viaje_horas_ini", "u32", red.viaje_horas_ini),
        ("llegadas", "i32", red.llegadas),
        ("salida_menos_llegada", "u16", dif),
        ("parada_rutas_ini", "u32", red.parada_rutas_ini),
        ("parada_rutas_n", "u16", red.parada_rutas_n),
        ("parada_rutas_ruta", "u16", red.parada_rutas_ruta),
        ("parada_rutas_pos", "u16", red.parada_rutas_pos),
        ("transb_ini", "u32", red.transb_ini),
        ("transb_n", "u16", red.transb_n),
        ("transb_destino", "u16", red.transb_destino),
        ("transb_seg", "u16", red.transb_seg),
        ("acc_ini", "u32", red.acc_ini),
        ("acc_n", "u16", red.acc_n),
        ("acc_destino", "u16", red.acc_destino),
        ("acc_seg", "u16", red.acc_seg),
        ("acc_real", "u8", red.acc_real),
    ], destinos, ops


def escribir_paquete(carpeta: Path, arrays: list[tuple[str, str, list[int]]], extra_bin: list[tuple[str, str, bytes]],
                     manifiesto: dict[str, Any], nombre: str = "red") -> ResultadoExportacion:
    """Escribe red.bin, red.bin.gz y red.json y devuelve los tamaños.

    Parámetros:
        carpeta: datos/app.
        arrays: (nombre, tipo, valores) de arrays de enteros.
        extra_bin: (nombre, tipo, bytes ya serializados), p. ej. el calendario.
        manifiesto: contenido del JSON (se le añaden "arrays", "sha256" y tamaños).
        nombre: nombre base de los ficheros.
    """
    carpeta.mkdir(parents=True, exist_ok=True)
    res = ResultadoExportacion()
    binario = bytearray()
    directorio = []
    for n, t, v in arrays:  # antes de serializar, para dar un error con el nombre del array
        _comprobar(n, t, v)
    partes = [(n, t, _a_bytes(t, v), len(v)) for n, t, v in arrays]
    partes += [(n, t, b, len(b) // array.array(TIPOS[t][0]).itemsize) for n, t, b in extra_bin]
    for n_array, tipo, datos, longitud in partes:
        binario += b"\0" * (-len(binario) % ALINEACION)  # alineación para crear vistas tipadas
        directorio.append({"nombre": n_array, "tipo": TIPOS[tipo][1], "desplazamiento": len(binario),
                           "longitud": longitud})
        binario += datos
        res.por_array[n_array] = (len(datos), len(gzip.compress(datos, 9, mtime=0)))
    binario = bytes(binario)
    comprimido = gzip.compress(binario, 9, mtime=0)  # mtime=0: mismo contenido -> mismo fichero
    (carpeta / f"{nombre}.bin").write_bytes(binario)
    (carpeta / f"{nombre}.bin.gz").write_bytes(comprimido)
    manifiesto = dict(manifiesto, arrays=directorio, sha256=hashlib.sha256(binario).hexdigest(),
                      bytes_bin=len(binario))
    texto = json.dumps(manifiesto, ensure_ascii=False, separators=(",", ":"))
    (carpeta / f"{nombre}.json").write_text(texto, encoding="utf-8")
    res.bytes_bin, res.bytes_gz = len(binario), len(comprimido)
    res.bytes_json = len(texto.encode("utf-8"))
    res.bytes_json_gz = len(gzip.compress(texto.encode("utf-8"), 9, mtime=0))
    return res


def leer_paquete(carpeta: Path, nombre: str = "red") -> tuple[dict[str, Any], dict[str, list[int]]]:
    """Lee el paquete (para tests y comprobaciones): manifiesto y arrays como listas.

    Comprueba el SHA-256 del binario.

    Parámetros:
        carpeta: datos/app.
        nombre: nombre base de los ficheros.
    """
    manifiesto = json.loads((carpeta / f"{nombre}.json").read_text(encoding="utf-8"))
    binario = (carpeta / f"{nombre}.bin").read_bytes()
    if hashlib.sha256(binario).hexdigest() != manifiesto["sha256"]:
        raise ErrorExportacion(f"El SHA-256 de {nombre}.bin no coincide con el del manifiesto")
    codigo = {v[1]: v[0] for v in TIPOS.values()}
    arrays = {}
    for a in manifiesto["arrays"]:
        arr = array.array(codigo[a["tipo"]])
        ini = a["desplazamiento"]
        arr.frombytes(binario[ini:ini + a["longitud"] * arr.itemsize])
        if sys.byteorder != "little":
            arr.byteswap()
        arrays[a["nombre"]] = arr.tolist()
    return manifiesto, arrays


def exportar_red(red: Red, carpeta: Path, parametros: dict[str, Any], desde: date, hasta: date,
                 festivos: list[dict[str, str]], vacaciones: list[dict[str, Any]],
                 fuentes: dict[str, Any], radio_lugar_m: float,
                 colores: dict[str, tuple[str, str]] | None = None,
                 calendario_desde: date | None = None, peatonal: dict[str, Any] | None = None,
                 aviso_datos: dict[str, int] | None = None) -> ResultadoExportacion:
    """Exporta una Red ya cargada (separado de exportar() para poder probarlo con la red sintética).

    Parámetros:
        red: red cargada.
        carpeta: salida.
        parametros: parámetros del planificador (andar, trasbordos, consulta).
        desde, hasta: rango de fechas de consulta; el calendario incluye además el día
            anterior y el siguiente (RAPTOR mira D-1, D y D+1).
        festivos: [{fecha, descripcion, operador}] para mostrar.
        vacaciones: [{inicio, fin, descripcion, provisional}].
        fuentes: atribuciones y fechas de los datos.
        radio_lugar_m: radio de agrupación de paradas (radio de origen y destino).
        colores: route_id -> (route_color, route_text_color) en hexadecimal sin "#" (solo
            para pintar las etiquetas de línea; "" si el GTFS no lo trae, como Global).
        calendario_desde: primer día del calendario exportado si es anterior a `desde`. Así
            el binario no depende del día de exportación y los casos de referencia (con
            fechas fijas) se siguen pudiendo calcular cuando esas fechas ya han pasado.
        peatonal: {"sha256", "bytes"} del grafo peatonal que va con el paquete (o None).
        aviso_datos: {"antiguos_dias", "fin_dias"} del aviso para actualizar los datos (solo
            presentación, como el margen de salida; o None).
    """
    arrays, destinos, ops = arrays_red(red)
    vi, vn, vd = vecindad(red, radio_lugar_m)
    arrays += [("lugar_vecinos_ini", "u32", vi), ("lugar_vecinos_n", "u16", vn), ("lugar_vecinos", "u16", vd)]
    cal_ini = min(desde, calendario_desde or desde) - timedelta(days=1)
    cal_fin = hasta + timedelta(days=1)
    bits, por_dia = calendario_por_fecha(red, cal_ini, cal_fin)
    provisionales = [(date.fromisoformat(v["inicio"]), date.fromisoformat(v["fin"])) for v in vacaciones if v["provisional"]]
    avisos = avisos_por_fecha(red, cal_ini, cal_fin, provisionales)
    arrays.append(("avisos_fecha", "u8", avisos))
    manifiesto = {
        "formato": FORMATO,
        "generado": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "rango": {"desde": desde.isoformat(), "hasta": hasta.isoformat()},
        "calendario": {"primer_dia": cal_ini.isoformat(), "dias": (cal_fin - cal_ini).days + 1,
                       "bytes_por_dia": por_dia, "service_ids": red.calendario.service_ids},
        "avisos_fecha": {str(k): v for k, v in TEXTOS_AVISO.items()},
        "operadores": ops,
        "paradas": {"ids": red.stop_ids, "nombres": red.stop_nombres,
                    "normalizados": [normalizar(n) for n in red.stop_nombres]},
        "lineas": {"ids": red.linea_ids, "nombres": red.linea_nombres, "largos": red.linea_largos,
                   "colores": [(colores or {}).get(i, ("", ""))[0] for i in red.linea_ids],
                   "colores_texto": [(colores or {}).get(i, ("", ""))[1] for i in red.linea_ids]},
        "destinos": destinos,
        "parametros": parametros,
        "festivos": festivos,
        "vacaciones": vacaciones,
        "fuentes": fuentes,
        "avisos_red": red.avisos,
    }
    if peatonal:
        manifiesto["peatonal"] = peatonal
    if aviso_datos:
        manifiesto["aviso_datos"] = aviso_datos
    res = escribir_paquete(carpeta, arrays, [("servicios_por_dia", "u8", bits)], manifiesto)
    res.recuentos = {"paradas": len(red.stop_ids), "lineas": len(red.linea_ids), "rutas": len(red.ruta_linea),
                     "viajes": len(red.viaje_servicio), "horas": len(red.llegadas),
                     "trasbordos": len(red.transb_destino), "vecinos_600m": len(vd),
                     "servicios": len(red.calendario.service_ids), "destinos": len(destinos)}
    res.dias, res.desde, res.hasta = (cal_fin - cal_ini).days + 1, desde.isoformat(), hasta.isoformat()
    return res


def rango_calendario(carpeta: Path) -> tuple[date, date]:
    """Primer y último día con servicio según calendar.txt y calendar_dates.txt de un GTFS.

    Parámetros:
        carpeta: carpeta del GTFS (por ejemplo, datos/gtfs/unificado).
    """
    fechas: list[str] = []
    for nombre, columnas in (("calendar.txt", ("start_date", "end_date")), ("calendar_dates.txt", ("date",))):
        ruta = carpeta / nombre
        if ruta.exists():
            with open(ruta, encoding="utf-8-sig", newline="") as f:
                for fila in csv.DictReader(f):
                    fechas += [fila[c].strip() for c in columnas if fila.get(c, "").strip()]
    if not fechas:
        raise ValueError(f"{carpeta}: el GTFS no tiene calendario")
    a, b = min(fechas), max(fechas)
    return date(int(a[:4]), int(a[4:6]), int(a[6:])), date(int(b[:4]), int(b[4:6]), int(b[6:]))


def _fuentes(config: dict[str, Any]) -> dict[str, Any]:
    """Atribuciones y fecha de los datos de cada fuente (para la pantalla de fuentes).

    Parámetros:
        config: configuración cargada.
    """
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    meta_mun = gtfs / "municipales_metadatos.json"
    mun = json.loads(meta_mun.read_text(encoding="utf-8")) if meta_mun.exists() else {}
    osm = sorted((ruta_proyecto(config["rutas"]["crudo"]) / "osm").glob("*.osm.pbf"))
    return {
        "municipales": {"atribucion": "Origen de los datos: Ayuntamiento de Las Palmas de Gran Canaria",
                        "fecha_datos": mun.get("fecha_datos", ""), "comprobado_en": mun.get("comprobado_en", "")},
        "osm": {"atribucion": "© colaboradores de OpenStreetMap (ODbL)", "url": "https://www.openstreetmap.org/copyright",
                "extracto": osm[-1].name if osm else ""},
    }


def exportar(config: dict[str, Any], hoy: date | None = None, red: Red | None = None) -> ResultadoExportacion:
    """Carga el GTFS unificado y exporta el paquete a datos/app/.

    Rango de consulta: desde hoy hasta el último día del calendario del GTFS unificado.

    Parámetros:
        config: configuración cargada.
        hoy: fecha de exportación (para tests); por defecto, la de hoy.
        red: red ya cargada del unificado (la usan los casos de referencia, para que el
            paquete y los resultados esperados salgan exactamente de la misma red).
    """
    from pipeline.raptor_ref.planificador import cargar_red_desde_config

    hoy = hoy or date.today()
    red = red or cargar_red_desde_config(config, "unificado")
    inicio_cal, hasta = rango_calendario(ruta_proyecto(config["rutas"]["gtfs"]) / "unificado")
    a, cq = config["andando"], config["consulta"]
    parametros = {
        "velocidad_kmh": a["velocidad_kmh"], "factor_linea_recta": a["factor_linea_recta"],
        "radio_origen_m": a["radio_origen_destino_m"], "radio_trasbordo_m": a["radio_trasbordo_m"],
        "trasbordo_min_s": int(config["trasbordos"]["minimo_misma_parada_min"] * 60),
        "max_tramo_s": int(a["max_tramo_min"] * 60), "horizonte_s": int(cq["horizonte_h"] * 3600),
        "ventana_s": int(cq["ventana_min"] * 60), "max_parejas": int(cq["max_parejas"]),
        "radio_acceso_m": a["radio_acceso_m"], "sust_max_s": int(cq["sustituible_max_min"] * 60),
        "sust_margen_s": int(cq["sustituible_margen_min"] * 60), "sust_extra_s": int(cq["sustituible_extra_min"] * 60),
        "margen_salida_s": int(a.get("margen_salida_min", 2) * 60),
    }
    festivos = []
    ruta_f = ruta_proyecto(config["festivos"]["fichero_extra"])
    if ruta_f.exists():
        with open(ruta_f, encoding="utf-8-sig", newline="") as f:
            filas = csv.DictReader(l for l in f if l.strip() and not l.lstrip().startswith("#"))
            festivos = [{"fecha": r["fecha"].strip(), "descripcion": r.get("descripcion", "").strip(),
                         "operador": (r.get("operador") or "ambos").strip()} for r in filas]
    # Vacaciones escolares: solo las usan operadores con horario escolar (ninguno en Municipales)
    cv = config.get("vacaciones", {})
    vacaciones = [{"inicio": p.inicio.isoformat(), "fin": p.fin.isoformat(), "descripcion": p.descripcion,
                   "provisional": p.provisional}
                  for p in leer_vacaciones(ruta_proyecto(cv["fichero"]), cv.get("fin_provisional", "08-31"))
                  ] if cv.get("fichero") else []
    colores = {}
    with open(ruta_proyecto(config["rutas"]["gtfs"]) / "unificado" / "routes.txt", encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            color, texto = (r.get("route_color") or "").strip(), (r.get("route_text_color") or "").strip()
            # Solo hexadecimal de 6 cifras: el valor acaba en el CSS de la etiqueta
            if len(color) == 6 and all(ch in "0123456789abcdefABCDEF" for ch in color + (texto or "000000")):
                colores[r["route_id"]] = (color.upper(), (texto or "").upper())
    # Grafo peatonal: se copia comprimido y su SHA-256 va en el manifiesto
    carpeta = ruta_proyecto(config["rutas"]["app"])
    carpeta.mkdir(parents=True, exist_ok=True)
    ruta_pie = ruta_proyecto(config["rutas"]["gtfs"]) / "peatonal.bin"
    peatonal = None
    if ruta_pie.exists():
        crudo = ruta_pie.read_bytes()
        comprimido = gzip.compress(crudo, 9, mtime=0)
        (carpeta / "peatonal.bin.gz").write_bytes(comprimido)
        peatonal = {"sha256": hashlib.sha256(crudo).hexdigest(), "bytes": len(crudo), "bytes_gz": len(comprimido)}
    else:
        (carpeta / "peatonal.bin.gz").unlink(missing_ok=True)
    res = exportar_red(red, carpeta, parametros, hoy, hasta, festivos,
                        vacaciones, _fuentes(config), a["radio_origen_destino_m"], colores,
                        inicio_cal, peatonal,
                        {"antiguos_dias": int(config.get("app", {}).get("aviso_antiguos_dias", 30)),
                         "fin_dias": int(config.get("app", {}).get("aviso_fin_dias", 14))})
    res.peatonal = peatonal
    from pipeline.exportar_trazos import exportar_trazos

    res.trazos = exportar_trazos(config, red)
    return res


def _kb(n: int) -> str:
    """Bytes -> texto en KB o MB.

    Parámetros:
        n: bytes.
    """
    return f"{n / 1024:,.0f} KB" if n < 1024 * 1024 else f"{n / 1024 / 1024:,.2f} MB"


def main() -> int:
    """Exporta el paquete y muestra los tamaños."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    r = exportar(cargar_config())
    print(f"Paquete de la app ({r.desde} a {r.hasta}, calendario de {r.dias} días): "
          + ", ".join(f"{k} {v}" for k, v in r.recuentos.items()))
    print(f"  red.bin  {_kb(r.bytes_bin):>10}  | gzip {_kb(r.bytes_gz):>10}")
    print(f"  red.json {_kb(r.bytes_json):>10}  | gzip {_kb(r.bytes_json_gz):>10}")
    print(f"  TOTAL    {_kb(r.bytes_bin + r.bytes_json):>10}  | gzip {_kb(r.bytes_gz + r.bytes_json_gz):>10}")
    if r.peatonal:
        print(f"  peatonal.bin {_kb(r.peatonal['bytes']):>10}  | gzip {_kb(r.peatonal['bytes_gz']):>10}")
    if r.trazos:
        print(f"  trazos (mapa): {_kb(r.trazos.bytes_bin + r.trazos.bytes_json)} | gzip "
              f"{_kb(r.trazos.bytes_gz + r.trazos.bytes_json_gz)} | " + ", ".join(f"{k} {v}" for k, v in r.trazos.recuentos.items()))
    print("  Por array (sin comprimir | gzip por separado):")
    for n, (b, g) in sorted(r.por_array.items(), key=lambda x: -x[1][1]):
        print(f"    {n:<22} {_kb(b):>10} | {_kb(g):>10}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
