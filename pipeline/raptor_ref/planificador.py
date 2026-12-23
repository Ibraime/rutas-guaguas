"""Planificador: resuelve origen/destino, ejecuta RAPTOR y elige las rutas a mostrar.

Objetivo: enseñar TODAS las guaguas o combinaciones que sirven, no solo la mejor.
RAPTOR libre solo da el frente de Pareto (llegada x trasbordos), así que además se
repite forzando la 1ª línea (ronda 1) y la última (la que llega al destino) para
cada pareja de líneas de origen y destino. Después se filtra: una ruta por
combinación de líneas, fuera las absurdas y solo las que llegan dentro de una
ventana respecto a la mejor (ver planificar()).
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field, replace
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Callable

from pipeline.config import ruta_proyecto
from pipeline.operadores import PRINCIPAL
from pipeline.raptor_ref.datos import Red, cargar_red
from pipeline.raptor_ref import peatonal
from pipeline.raptor_ref.geo import haversine_m, normalizar, segundos_andando
from pipeline.raptor_ref.raptor import (
    DIA, INF, Consulta, Itinerario, Tramo, ajustar_salida, ejecutar_raptor,
)

ORDENES = ("llegada", "trasbordos", "andar")
_PATRON_COORDS = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$")


class LugarNoEncontrado(ValueError):
    """No hay ninguna parada que coincida con el texto."""


@dataclass
class GrupoParadas:
    """Paradas cercanas entre sí con el mismo nombre (candidato de una búsqueda ambigua).

    nombre: nombre de las paradas.
    stop_ids: stop_id de cada parada del grupo.
    lineas: nombres de las líneas que pasan por el grupo.
    referencia: parada cercana de otro nombre, para ubicar el grupo ("cerca de ...").
    """

    nombre: str
    stop_ids: list[str]
    lineas: list[str]
    referencia: str


class LugarAmbiguo(ValueError):
    """El texto coincide con varios grupos de paradas (nombres distintos o zonas separadas)."""

    def __init__(self, texto: str, grupos: list[GrupoParadas]):
        """Parámetros: texto buscado y grupos candidatos."""
        super().__init__(f"'{texto}' coincide con {len(grupos)} grupos de paradas")
        self.grupos = grupos


@dataclass
class Lugar:
    """Origen o destino resuelto.

    paradas: (parada, segundos andando entre el lugar y la parada) de las cercanas.
    lejos: igual, hasta radio_acceso_m (incluye las cercanas): para la 2.ª búsqueda.
    paradas_propias: paradas que "son" el lugar (para el requisito de 1 por línea):
        la parada pedida, las de mismo nombre, o todas las del radio si son coordenadas.
    pie: en un punto libre con grafo peatonal, su enganche y sus distancias por el grafo
        (peatonal.PiePunto); None en un grupo de paradas o sin grafo.
    """

    nombre: str
    lat: float
    lon: float
    paradas: list[tuple[int, int]]
    paradas_propias: list[int]
    lejos: list[tuple[int, int]] = field(default_factory=list)
    pie: Any = None


@dataclass
class Parametros:
    """Parámetros de andar, trasbordo y presentación (de config.toml)."""

    velocidad_kmh: float
    factor: float
    radio_origen_m: float
    radio_transbordo_m: float
    trasbordo_min_s: int
    max_tramo_s: int = 20 * 60
    horizonte_s: int = 6 * 3600
    ventana_s: int = 30 * 60
    max_parejas: int = 80
    radio_acceso_m: float = 800
    sust_max_s: int = 20 * 60
    sust_margen_s: int = 2 * 60
    sust_extra_s: int = 3 * 60
    margen_salida_s: int = 2 * 60
    plan_b_acceso_max_s: int = 13 * 60
    plan_b_max_s: int = 60 * 60
    plan_b_andar_s: int = 8 * 60

    @classmethod
    def desde_config(cls, config: dict[str, Any]) -> "Parametros":
        """Crea los parámetros a partir de config.toml.

        Parámetros:
            config: configuración cargada.
        """
        a, cq = config["andando"], config["consulta"]
        return cls(
            velocidad_kmh=a["velocidad_kmh"],
            factor=a["factor_linea_recta"],
            radio_origen_m=a["radio_origen_destino_m"],
            radio_transbordo_m=a["radio_trasbordo_m"],
            trasbordo_min_s=int(config["trasbordos"]["minimo_misma_parada_min"] * 60),
            max_tramo_s=int(a["max_tramo_min"] * 60),
            horizonte_s=int(cq["horizonte_h"] * 3600),
            ventana_s=int(cq["ventana_min"] * 60),
            max_parejas=int(cq["max_parejas"]),
            radio_acceso_m=a["radio_acceso_m"],
            sust_max_s=int(cq["sustituible_max_min"] * 60),
            sust_margen_s=int(cq["sustituible_margen_min"] * 60),
            sust_extra_s=int(cq["sustituible_extra_min"] * 60),
            margen_salida_s=int(a.get("margen_salida_min", 2) * 60),
            plan_b_acceso_max_s=int(cq.get("plan_b_acceso_max_min", 13) * 60),
            plan_b_max_s=int(cq.get("plan_b_max_min", 60) * 60),
            plan_b_andar_s=int(cq.get("plan_b_andar_min", 8) * 60),
        )


@dataclass
class Opciones:
    """Filtros y orden elegidos por el usuario.

    max_tramo_andar_min: máximo de CADA tramo andando (None = el de config.toml).
    operador: "ambos" (todos) o el id de uno de la red.
    """

    max_trasbordos: int = 2
    max_tramo_andar_min: float | None = None
    operador: str = "ambos"
    orden: str = "llegada"


@dataclass
class Descartada:
    """Ruta encontrada pero no mostrada, con el motivo (para --explicar).

    motivo: "horizonte" | "trasbordos" | "andar" | "sustituible" | "duplicada" |
        "combinacion" | "absurda" | "dominada" | "ventana" | "otra_parada".
    frente_a: ruta mostrada (o descartada) que la deja fuera, si la hay.
    """

    itinerario: Itinerario
    motivo: str
    detalle: str
    frente_a: Itinerario | None = None


@dataclass
class Plan:
    """Resultado de planificar()."""

    origen: Lugar
    destino: Lugar
    fecha: date
    hora: int
    itinerarios: list[Itinerario] = field(default_factory=list)
    descartadas: list[Descartada] = field(default_factory=list)
    lineas_origen: list[int] = field(default_factory=list)
    lineas_destino: list[int] = field(default_factory=list)
    modo: str = ""                 # "parejas" | "por separado"
    consulta: Consulta | None = None
    ejecuciones: int = 0
    segundos: float = 0.0


def umbrales_desde(config: dict[str, Any], seccion: str) -> list[tuple[float, int]]:
    """Lee de config.toml unos umbrales (desde_minuto, margen_s) de [trasbordos.<seccion>].

    Parámetros:
        config: configuración cargada.
        seccion: "margen_subida_estimada" o "margen_llegada_estimada". Sin ella, no hay margen.
    """
    m = config["trasbordos"].get(seccion, {"desde_min_cabecera": [], "margen_min": []})
    return [(float(d), int(s * 60)) for d, s in zip(m["desde_min_cabecera"], m["margen_min"])]


def cargar_red_desde_config(config: dict[str, Any], cual: str = "unificado") -> Red:
    """Carga una red ("unificado" o "municipales") con los parámetros de config.toml.

    Parámetros:
        config: configuración cargada.
        cual: subcarpeta de datos/gtfs a cargar.
    """
    from pipeline.trasbordos_peatonales import leer_trasbordos

    corr = config.get("correcciones", {})
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    # Los trasbordos por calles reales (fase 3) usan los IDs con prefijo del unificado
    osm = leer_trasbordos(gtfs / "trasbordos_peatonales.csv") if cual == "unificado" else {}
    red = cargar_red(
        ruta_proyecto(config["rutas"]["gtfs"]) / cual,
        ruta_proyecto(config["festivos"]["fichero_extra"]),
        config["andando"]["radio_trasbordo_m"],
        config["andando"]["velocidad_kmh"],
        config["andando"]["factor_linea_recta"],
        umbrales_margen=umbrales_desde(config, "margen_subida_estimada"),
        umbrales_margen_llegada=umbrales_desde(config, "margen_llegada_estimada"),
        ruta_correcciones_destinos=ruta_proyecto(corr["destinos"]) if corr.get("destinos") else None,
        trasbordos_osm=osm,
        radio_acceso_m=config["andando"]["radio_acceso_m"],
    )
    # Grafo peatonal (grafo_peatonal.py): caminos reales desde y hasta los puntos libres
    ruta_pie = gtfs / "peatonal.bin"
    if cual == "unificado" and ruta_pie.exists():
        red.peatonal = peatonal.leer(ruta_pie.read_bytes())
        red.peatonal_nodo = peatonal.nodos_de_paradas(red.peatonal, red.stop_ids)
    return red


def cargar_red_municipales(config: dict[str, Any]) -> Red:
    """Carga solo la red de Municipales (compatibilidad con la fase 1).

    Parámetros:
        config: configuración cargada.
    """
    return cargar_red_desde_config(config, "municipales")


def _con_vecinas(paradas: list[int], ini: list[int], n: list[int], destino: list[int],
                 segundos: list[int]) -> list[tuple[int, int]]:
    """Paradas a 0 s más sus vecinas a pie, sin duplicados.

    Parámetros:
        paradas: paradas que forman el lugar.
        ini, n, destino, segundos: vecinas de cada parada (transb_* o acc_* de la red).
    """
    mejor: dict[int, int] = {s: 0 for s in paradas}
    for s in paradas:
        for e in range(ini[s], ini[s] + n[s]):
            v, seg = destino[e], segundos[e]
            if seg < mejor.get(v, INF):
                mejor[v] = seg
    return sorted(mejor.items(), key=lambda x: (x[1], x[0]))


def lugar_de_paradas(red: Red, paradas: list[int], nombre: str) -> Lugar:
    """Lugar formado por unas paradas: centro = media de sus coordenadas; accesos = las
    paradas a 0 s más sus vecinas a pie (trasbordos precalculados).

    Es lo que hará la app al elegir un grupo de paradas del buscador.

    Parámetros:
        red: red de transporte.
        paradas: índices de las paradas que forman el lugar (en este orden).
        nombre: nombre para mostrar.
    """
    lat = sum(red.stop_lat[s] for s in paradas) / len(paradas)
    lon = sum(red.stop_lon[s] for s in paradas) / len(paradas)
    return Lugar(nombre, lat, lon,
                 _con_vecinas(paradas, red.transb_ini, red.transb_n, red.transb_destino, red.transb_seg), list(paradas),
                 _con_vecinas(paradas, red.acc_ini, red.acc_n, red.acc_destino, red.acc_seg))


def lugar_de_coordenadas(red: Red, lat: float, lon: float, nombre: str, p: Parametros) -> Lugar:
    """Lugar en un punto cualquiera (GPS, sitio o punto del mapa): las paradas a
    max(radio_origen_m, radio_acceso_m) o menos en línea recta (las cercanas, a radio_origen_m).

    Tiempo andando: con grafo peatonal (red.peatonal), el del camino más corto por calles
    desde el punto enganchado con la regla de enganchar_pie; una parada sin camino de corte_m o
    menos se queda sin acceso a pie (un camino real largo nunca se cambia por la recta). Sin
    grafo, o si la parada no está en él, la línea recta x factor.

    Ninguna queda a 0 s (salvo que el punto sea la parada). La regla de guaguas sustituibles usa
    esta distancia para la última guagua, solo si es por el grafo (accesos_reales()).

    Parámetros:
        red: red de transporte.
        lat, lon: coordenadas.
        nombre: nombre para mostrar.
        p: parámetros de andar.
    """
    pie = peatonal.desde_punto(red.peatonal, lat, lon) if red.peatonal is not None else None
    lejos = []
    cercanas = set()
    for s in range(len(red.stop_ids)):
        d = haversine_m(lat, lon, red.stop_lat[s], red.stop_lon[s])
        if d <= max(p.radio_origen_m, p.radio_acceso_m):
            seg = segundos_andando(d, p.velocidad_kmh, p.factor)
            if pie is not None and red.peatonal_nodo[s] >= 0:
                dm = pie.dist.get(red.peatonal_nodo[s])
                if dm is None:
                    continue
                seg = segundos_andando(dm / 10, p.velocidad_kmh, 1.0)
            lejos.append((s, seg))
            if d <= p.radio_origen_m:
                cercanas.add(s)
    lejos.sort(key=lambda x: (x[1], x[0]))
    cerca = [x for x in lejos if x[0] in cercanas]
    return Lugar(nombre, lat, lon, cerca, [s for s, _ in cerca], lejos, pie)


def resolver_lugar(red: Red, texto: str, p: Parametros) -> Lugar:
    """Convierte el texto del usuario en un Lugar.

    Acepta, por este orden: coordenadas "lat,lon"; un stop_id exacto; o un nombre de
    parada (sin tildes ni mayúsculas). Si el nombre coincide exactamente con un grupo
    de paradas del mismo nombre (p. ej. ambos lados de la calle), se usan todas.

    Parámetros:
        red: red de transporte.
        texto: lo que escribió el usuario.
        p: parámetros de andar.
    """
    m = _PATRON_COORDS.match(texto)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise LugarNoEncontrado(f"Coordenadas fuera de rango: {texto}")
        return lugar_de_coordenadas(red, lat, lon, f"({lat:.5f}, {lon:.5f})", p)

    texto_limpio = texto.strip()
    if texto_limpio in red.stop_ids:
        s = red.stop_ids.index(texto_limpio)
        return lugar_de_paradas(red, [s], red.stop_nombres[s])

    buscado = normalizar(texto)
    if not buscado:
        raise LugarNoEncontrado("Texto vacío")
    nombres = [normalizar(n) for n in red.stop_nombres]
    coincidencias = [s for s, n in enumerate(nombres) if n == buscado]
    if not coincidencias:
        coincidencias = [s for s, n in enumerate(nombres) if buscado in n]
        if not coincidencias:
            raise LugarNoEncontrado(f"No hay paradas que coincidan con '{texto}'")
    grupos = agrupar_paradas(red, coincidencias, nombres, p.radio_origen_m)
    if len(grupos) > 1:
        raise LugarAmbiguo(texto, [describir_grupo(red, g) for g in grupos])
    paradas = grupos[0]
    distintos = {nombres[s] for s in paradas}
    nombre = red.stop_nombres[paradas[0]] if len(distintos) == 1 else f"{texto.strip()} ({len(paradas)} paradas)"
    return lugar_de_paradas(red, paradas, nombre)


def agrupar_paradas(red: Red, paradas: list[int], nombres: list[str], radio_m: float) -> list[list[int]]:
    """Agrupa las paradas que coinciden con la búsqueda si están a <= radio_m entre sí.

    Enlace completo: una parada entra en un grupo solo si está a <= radio_m de TODAS
    las del grupo. Así la estación de San Telmo (andenes con nombres distintos) queda
    junta, 2 "Plaza de la Iglesia" de barrios distintos no, y una calle larga con
    paradas cada 300 m no se encadena en un grupo de varios km.

    Parámetros:
        red: red de transporte.
        paradas: índices de las paradas que coinciden con la búsqueda.
        nombres: nombres normalizados de todas las paradas (no se usa para agrupar; se
            mantiene por compatibilidad).
        radio_m: distancia máxima entre 2 paradas del mismo grupo.
    """
    def dist(a: int, b: int) -> float:
        """Distancia entre 2 paradas."""
        return haversine_m(red.stop_lat[a], red.stop_lon[a], red.stop_lat[b], red.stop_lon[b])

    grupos: list[list[int]] = []
    for s in paradas:
        for g in grupos:
            if all(dist(s, t) <= radio_m for t in g):
                g.append(s)
                break
        else:
            grupos.append([s])
    return grupos


def describir_grupo(red: Red, grupo: list[int]) -> GrupoParadas:
    """Prepara la descripción de un grupo para que el usuario elija.

    La referencia es la parada más cercana al centro del grupo con otro nombre.

    Parámetros:
        red: red de transporte.
        grupo: índices de parada del grupo.
    """
    lat = sum(red.stop_lat[s] for s in grupo) / len(grupo)
    lon = sum(red.stop_lon[s] for s in grupo) / len(grupo)
    nombres_g = sorted({red.stop_nombres[s] for s in grupo})
    nombre = nombres_g[0] if len(nombres_g) == 1 else f"{nombres_g[0]} y {len(nombres_g) - 1} más"
    mejor, mejor_d = "", INF
    for s in range(len(red.stop_ids)):
        if s not in grupo and normalizar(red.stop_nombres[s]) != normalizar(nombre):
            d = haversine_m(lat, lon, red.stop_lat[s], red.stop_lon[s])
            if d < mejor_d:
                mejor, mejor_d = red.stop_nombres[s], d
    lineas = []
    for s in grupo:
        for e in range(red.parada_rutas_ini[s], red.parada_rutas_ini[s] + red.parada_rutas_n[s]):
            nombre_linea = red.linea_nombres[red.ruta_linea[red.parada_rutas_ruta[e]]]
            if nombre_linea not in lineas:
                lineas.append(nombre_linea)
    referencia = f"cerca de {mejor} ({mejor_d:.0f} m)" if mejor else ""
    return GrupoParadas(nombre, [red.stop_ids[s] for s in grupo], sorted(lineas), referencia)


def metros_a_pie(red: Red, origen: Lugar, destino: Lugar) -> int | None:
    """Decímetros del camino por el grafo peatonal entre origen y destino, si alguno es un punto
    libre: entre 2 puntos, el camino más corto; entre un punto y un grupo de paradas, el más corto
    hasta cualquiera de sus paradas propias.

    Parámetros:
        red: red (con o sin grafo).
        origen, destino: lugares.
    Devuelve:
        dm; peatonal.INF si hay que buscar más allá de corte_m (camino real largo); None si no se
        puede usar el grafo (sin grafo, entre 2 grupos de paradas, paradas que no están en él o
        los 2 lugares a más de corte_m en línea recta): se usa la línea recta x factor.
    """
    g, o, d = red.peatonal, origen.pie, destino.pie
    if g is None or (o is None and d is None):
        return None
    if o is not None and d is not None:
        m = peatonal.entre_puntos(g, o, d)
    else:
        punto, grupo = (o, destino) if o is not None else (d, origen)
        nodos = [red.peatonal_nodo[s] for s in grupo.paradas_propias if red.peatonal_nodo[s] >= 0]
        if not nodos:
            return None
        m = min((punto.dist[n] for n in nodos if n in punto.dist), default=peatonal.INF)
    if m == peatonal.INF and haversine_m(origen.lat, origen.lon, destino.lat, destino.lon) > g.corte_dm / 10:
        return None
    return m


def itinerario_andando(red: Red, origen: Lugar, destino: Lugar, hora: int, p: Parametros) -> Itinerario | None:
    """Itinerario de referencia "todo andando": por el grafo peatonal si alguno es un punto
    libre (metros_a_pie); si no, en línea recta x factor.

    Parámetros:
        red: red (con o sin grafo).
        origen, destino: lugares resueltos.
        hora: hora de salida (s).
        p: parámetros de andar.
    Devuelve:
        el itinerario, o None si el camino real pasa de corte_m (no se cambia por la recta).
    """
    m = metros_a_pie(red, origen, destino)
    if m == peatonal.INF:
        return None
    if m is None:
        seg = segundos_andando(haversine_m(origen.lat, origen.lon, destino.lat, destino.lon), p.velocidad_kmh, p.factor)
    else:
        seg = segundos_andando(m / 10, p.velocidad_kmh, 1.0)
    return Itinerario([Tramo("andar", -1, -1, hora, hora + seg)], solo_andando=True)


def _clave_orden(orden: str):
    """Devuelve la función de ordenación para el criterio elegido.

    Parámetros:
        orden: "llegada", "trasbordos" o "andar".
    """
    # Último desempate en todos los órdenes: sale más tarde (= menos duración).
    if orden == "trasbordos":
        return lambda it: (it.trasbordos, it.llegada, it.segundos_andando, -it.salida)
    if orden == "andar":
        return lambda it: (it.segundos_andando, it.llegada, it.trasbordos, -it.salida)
    return lambda it: (it.llegada, it.trasbordos, it.segundos_andando, -it.salida)


def combinacion(it: Itinerario) -> tuple:
    """Secuencia de líneas del itinerario (clave de "una ruta por combinación").

    Parámetros:
        it: itinerario.
    """
    return ("andando",) if it.solo_andando else tuple(t.linea for t in it.guaguas)


def max_tramo_andando(it: Itinerario) -> int:
    """Duración (s) del tramo andando más largo del itinerario (0 si no anda).

    Parámetros:
        it: itinerario.
    """
    return max((t.segundos for t in it.tramos if t.tipo == "andar"), default=0)


def es_absurda(r: Itinerario, s: Itinerario) -> bool:
    """True si `s` hace absurda a `r`: menos guaguas, llega igual o antes y anda igual o menos.

    Ejemplo: "13 > 12 > 44" frente a "12 > 44" (subirse 1 parada a la 13 para coger la
    misma 12 que se podía esperar desde el principio).

    Parámetros:
        r: ruta candidata a descartar.
        s: ruta con la que se compara.
    """
    return (len(s.guaguas) < len(r.guaguas) and s.llegada <= r.llegada
            and s.segundos_andando <= r.segundos_andando)


def domina(s: Itinerario, r: Itinerario) -> bool:
    """True si `s` domina a `r`: sale igual o más tarde, llega igual o antes, con los mismos
    trasbordos o menos y los mismos segundos andando o menos, y es mejor en al menos 1 de los 4.

    La mejor ruta de cada orden (llegada, trasbordos, andar; desempate final: sale más tarde)
    nunca está dominada: la que la dominara iría antes en ese orden. Así las 3 rutas fijas de la
    lista (la que llega antes, la de menos trasbordos y la de menos andar) no se pierden.

    Parámetros:
        s: ruta con la que se compara.
        r: ruta candidata a descartar.
    """
    return (s.salida >= r.salida and s.llegada <= r.llegada and s.trasbordos <= r.trasbordos
            and s.segundos_andando <= r.segundos_andando
            and (s.salida > r.salida or s.llegada < r.llegada or s.trasbordos < r.trasbordos
                 or s.segundos_andando < r.segundos_andando))


def paradas_plan_b(red: Red, accesos: list[tuple[int, int]], max_tramo: int,
                   permitidas: list[bool]) -> dict[int, list[tuple[int, int]]]:
    """Paradas desde las que se busca el plan B de cada línea: de cada recorrido (sentido o
    variante), la parada de acceso más cercana.

    Parámetros:
        red: red de transporte.
        accesos: (parada, segundos) de las paradas de origen, de menos a más segundos.
        max_tramo: segundos máximos andando hasta la parada.
        permitidas: bool por ruta (filtro de operador).
    Devuelve:
        línea -> sus accesos, en el orden en que aparecen.
    """
    por_linea: dict[int, list[tuple[int, int]]] = {}
    vistas: set[int] = set()
    for s, seg in accesos:
        if seg > max_tramo:
            continue
        for e in range(red.parada_rutas_ini[s], red.parada_rutas_ini[s] + red.parada_rutas_n[s]):
            r = red.parada_rutas_ruta[e]
            if not permitidas[r] or r in vistas or red.parada_rutas_pos[e] == red.ruta_n_paradas[r] - 1:
                continue
            vistas.add(r)
            suyas = por_linea.setdefault(red.ruta_linea[r], [])
            if all(x != s for x, _ in suyas):
                suyas.append((s, seg))
    return por_linea


def buscar_plan_b(red: Red, plan: Plan, previas: list[Itinerario], p: Parametros,
                  o: Opciones) -> list[Itinerario]:
    """Candidatas a plan B: cada línea de las paradas de origen que no sale directa ni está en la
    1.ª opción, desde su parada más cercana en cada sentido (paradas_plan_b()). Primero solo rutas
    de 2 guaguas, con cada última línea; si no hay ninguna, las de 3.

    Parámetros:
        red: red de transporte.
        plan: plan con la consulta de la búsqueda amplia (se suman sus ejecuciones).
        previas: rutas elegidas sin plan B.
        p: parámetros.
        o: filtros y orden.
    Devuelve:
        itinerarios con la salida ya ajustada.
    """
    if not previas or o.max_trasbordos < 1:
        return []
    evitar = {t.linea for t in previas[0].guaguas}
    directas = {it.guaguas[0].linea for it in previas if len(it.guaguas) == 1}
    base = plan.consulta
    tope = min(base.max_tramo_andar, p.plan_b_acceso_max_s)
    rutas: list[Itinerario] = []
    for linea, accesos in paradas_plan_b(red, base.accesos, tope, base.rutas_permitidas).items():
        if linea in evitar or linea in directas:
            continue
        c = replace(base, accesos=accesos, max_rondas=2, linea_forzada=linea)
        nuevas: list[Itinerario] = []

        def probar(ultima: int) -> None:
            """Ejecuta RAPTOR con esa última línea (-1 = libre) y guarda las rutas con trasbordo."""
            c.linea_forzada_final = ultima
            nuevas.extend(it for it in ejecutar_raptor(red, c) if len(it.guaguas) > 1)
            plan.ejecuciones += 1

        for b in plan.lineas_destino:
            if b != linea and b not in evitar:
                probar(b)
        if not nuevas and o.max_trasbordos > 1:
            c.max_rondas = 3
            probar(-1)
        for it in nuevas:
            it.linea_forzada = linea
            ajustar_salida(red, c, it)
        rutas += nuevas
    return rutas


def rescatar_plan_b(mostrados: list[Itinerario], candidatos: list[Itinerario], p: Parametros,
                    usa_adicional: Callable[[Itinerario], bool] = lambda it: False,
                    primera: Itinerario | None = None) -> list[Itinerario]:
    """Rutas de plan B (si se pierde la 1.ª opción), aunque sean peores que ella.

    Son las que empiezan por una línea que no sale directa, sin ninguna línea de la 1.ª opción, y
    llegan como mucho p.plan_b_max_s después de la mejor. De cada línea: todas desde una sola
    parada (la de su mejor ruta), solo con el mínimo de guaguas, hasta p.ventana_s después de su
    mejor llegada, y sin las que andan p.plan_b_andar_s más que otra que llega igual o antes.
    Una ruta con un operador adicional nunca quita a una que solo usa el principal.

    Parámetros:
        mostrados: rutas elegidas, en orden.
        candidatos: rutas válidas de la búsqueda del plan B, en el orden elegido.
        p: parámetros.
        usa_adicional: True si alguna guagua de la ruta es de un operador adicional.
        primera: la 1.ª opción, si no es la 1.ª de mostrados.
    """
    if not mostrados:
        return []
    evitar = {t.linea for t in (mostrados[0] if primera is None else primera).guaguas}
    directas = {it.guaguas[0].linea for it in mostrados if len(it.guaguas) == 1}
    limite = min(it.llegada for it in mostrados) + p.plan_b_max_s
    por_linea: dict[int, list[Itinerario]] = {}
    for it in candidatos:
        g = it.guaguas
        if len(g) >= 2 and g[0].linea not in directas and it.llegada <= limite and not any(t.linea in evitar for t in g):
            por_linea.setdefault(g[0].linea, []).append(it)

    plan_b = []
    for rutas in por_linea.values():
        # La parada de la línea: la de su mejor ruta (menos guaguas; si las hay solo del operador principal, entre ellas)
        base = [it for it in rutas if not usa_adicional(it)] or rutas
        minimo = min(len(it.guaguas) for it in base)
        desde = next(it for it in base if len(it.guaguas) == minimo).guaguas[0].desde
        combos: dict[tuple, Itinerario] = {}
        for it in rutas:
            if it.guaguas[0].desde == desde:
                combos.setdefault(combinacion(it), it)
        suyas = list(combos.values())
        for it in suyas:
            mismas = [x for x in suyas if usa_adicional(it) or not usa_adicional(x)]
            if (len(it.guaguas) == min(len(x.guaguas) for x in mismas)
                    and it.llegada <= min(x.llegada for x in mismas) + p.ventana_s
                    and not any(x.llegada <= it.llegada and x.segundos_andando + p.plan_b_andar_s < it.segundos_andando
                                for x in mismas)):
                plan_b.append(it)
    return plan_b


def salida_con_margen(red: Red, it: Itinerario, hora: int, p: Parametros) -> tuple[int, int, bool] | None:
    """Hora a la que salir con margen, para una ruta que empieza andando (solo en pantalla).

    El router hace llegar a la parada justo a la hora de la guagua; aquí se resta un margen:
    p.margen_salida_s si la hora de la 1.ª guagua es publicada, o el margen de subida con hora
    estimada (red.margen_subida: 2, 5 u 8 min según los minutos desde la cabecera).
    Si esa hora es anterior a la de la consulta, la ruta va justa ("Vas justo: sal ya").

    Parámetros:
        red: red de transporte.
        it: itinerario.
        hora: hora de la consulta (segundos desde medianoche).
        p: parámetros.
    Devuelve:
        (hora de salida con margen, margen en segundos, va justa) o None si no empieza andando.
    """
    if it.solo_andando or not it.tramos or it.tramos[0].tipo != "andar" or not it.guaguas:
        return None
    g = it.guaguas[0]
    margen = red.margen_subida(g.ruta, g.pos_subida) if red.es_estimada(g.ruta, g.pos_subida) else 0
    if margen <= 0:
        margen = p.margen_salida_s
    sal = it.tramos[0].salida - margen
    return sal, margen, sal < hora


def lineas_de_paradas(red: Red, paradas: list[int], permitidas: list[bool]) -> list[int]:
    """Líneas (permitidas) que pasan por alguna de las paradas, ordenadas por nombre.

    Parámetros:
        red: red de transporte.
        paradas: índices de parada.
        permitidas: bool por ruta (filtro de operador).
    """
    lineas: list[int] = []
    for s in paradas:
        for e in range(red.parada_rutas_ini[s], red.parada_rutas_ini[s] + red.parada_rutas_n[s]):
            r = red.parada_rutas_ruta[e]
            if permitidas[r] and red.ruta_linea[r] not in lineas:
                lineas.append(red.ruta_linea[r])
    return sorted(lineas, key=lambda l: (red.linea_operador[l], red.linea_nombres[l]))


def nombre_linea(red: Red, linea: int) -> str:
    """Nombre corto de la línea; las de un operador adicional llevan su prefijo delante (2 operadores
    pueden tener una línea "1").

    Parámetros:
        red: red de transporte.
        linea: índice de línea.
    """
    return red.operadores[red.linea_operador[linea]].prefijo + red.linea_nombres[linea]


def accesos_reales(red: Red, lugar: Lugar) -> dict[int, int]:
    """Segundos andando entre un punto libre y cada parada de `lugar.lejos`, solo por caminos del grafo
    peatonal: fuera las que no están en él (lugar_de_coordenadas() les pone la recta x factor).

    Parámetros:
        red: red de transporte.
        lugar: lugar resuelto.
    Devuelve:
        parada -> segundos; vacío en un grupo de paradas o sin grafo.
    """
    if lugar.pie is None:
        return {}
    return {s: seg for s, seg in lugar.lejos if red.peatonal_nodo[s] >= 0}


def a_pie_conocido(red: Red, a: int, b: int) -> int:
    """Segundos por calles conocidas de una parada a otra (INF si no se conoce).

    Parámetros:
        red: red de transporte.
        a, b: paradas.
    """
    if a == b:
        return 0
    for e in range(red.acc_ini[a], red.acc_ini[a] + red.acc_n[a]):
        if red.acc_destino[e] == b:
            return red.acc_seg[e] if red.acc_real[e] else INF
    return INF


def segundos_al_destino(red: Red, destino: Lugar) -> Callable[[int], int]:
    """Función que da los segundos por calles conocidas de una parada al destino (INF si no se conoce).

    Parámetros:
        red: red de transporte.
        destino: lugar de destino (punto o paradas).
    """
    al_punto = accesos_reales(red, destino)
    propias = [y for y, seg in destino.paradas if seg == 0]

    def al_destino(a: int) -> int:
        """Segundos andando de la parada a al destino. a: parada."""
        if a in al_punto:
            return al_punto[a]
        return min((a_pie_conocido(red, a, y) for y in propias), default=INF)
    return al_destino


def _cuando_y_mas(tarde: int, extra: int) -> str:
    """Final del motivo de una guagua que sobra: cuánto antes o después se llega y cuánto más se anda.

    Parámetros:
        tarde: segundos que se llega más tarde (negativo: antes).
        extra: segundos que se anda de más (negativo: menos).
    """
    minutos = -(-abs(tarde) // 60) if tarde > 0 else -tarde // 60
    cuando = f"{minutos} min {'después' if tarde > 0 else 'antes'}" if minutos else "a la misma hora"
    mas = f"{-(-extra // 60)} min más de andar" if extra > 0 else "sin andar más"
    return f"{cuando} y {mas}"


def guagua_sustituible(red: Red, origen: Lugar, destino: Lugar, it: Itinerario, p: Parametros,
                       max_tramo: int) -> str | None:
    """Motivo si una guagua de la ruta (con lo que se anda antes y después) se puede sustituir
    andando, o None. Solo rutas de 2 o más guaguas y caminos por calles conocidos.

    Cada guagua va del punto A (donde deja la anterior, o el origen) al punto B (donde se
    coge la siguiente, o el destino). A pie se puede ir directo o pasando por la parada de
    subida o por la de bajada de esa guagua (los caminos conocidos son entre paradas cercanas).
    Con destino en un punto, la última guagua solo se compara con ir directo por el grafo peatonal
    (accesos_reales()): es el andar que el router ofrece, y pasando por otra parada se quitaría una
    ruta sin que saliera nada a cambio. Con origen en un punto, la primera no se evalúa.

    Parámetros:
        red: red de transporte.
        origen, destino: lugares de la consulta.
        it: itinerario, con la salida ya ajustada.
        p: parámetros (sust_*).
        max_tramo: segundos máximos de cada tramo andando elegidos por el usuario.
    """
    if len(it.guaguas) < 2:
        return None

    def a_pie(a: int, b: int) -> int:
        """Segundos por calles conocidas de una parada a otra. a, b: paradas."""
        return a_pie_conocido(red, a, b)

    al_punto = accesos_reales(red, destino)
    al_destino = segundos_al_destino(red, destino)
    ts = it.tramos
    for i, t in enumerate(ts):
        if t.tipo != "guagua":
            continue
        antes = ts[i - 1] if i > 0 and ts[i - 1].tipo == "andar" else None
        despues = ts[i + 1] if i + 1 < len(ts) and ts[i + 1].tipo == "andar" else None
        ia, ib = (i - 2 if antes else i - 1), (i + 2 if despues else i + 1)
        previa = ts[ia] if ia >= 0 else None
        siguiente = ts[ib] if ib < len(ts) else None
        # Un origen en un punto del mapa no tiene paradas a 0 s: su primera guagua nunca se sustituye
        de = [previa.hasta] if previa else [s for s, seg in origen.paradas if seg == 0]
        a_b = (lambda x, y=siguiente.desde: a_pie(x, y)) if siguiente else al_destino
        vias = [] if al_punto and not siguiente else [t.desde, t.hasta]
        seg = min((min([a_b(x)] + [a_pie(x, v) + a_b(v) for v in vias]) for x in de), default=INF)
        if seg > min(p.sust_max_s, max_tramo):
            continue
        inicio = previa.llegada if previa else (antes or t).salida
        fin = (despues or t).llegada
        tarde = inicio + seg - fin
        extra = seg - (antes.segundos if antes else 0) - (despues.segundos if despues else 0)
        if tarde <= p.sust_margen_s and extra <= p.sust_extra_s:
            return (f"la {nombre_linea(red, t.linea)} sobra: en su lugar se llega andando {-(-seg // 60)} min, "
                    f"{_cuando_y_mas(tarde, extra)}")
    return None


def bajarse_antes(red: Red, al_destino: Callable[[int], int], it: Itinerario, p: Parametros, max_tramo: int) -> str | None:
    """Motivo si la última guagua de la ruta sobra bajándose antes de la penúltima y andando desde
    ahí hasta el destino, o None. Es el caso de "12 + 2": la 12 pasa junto al destino, se va una
    parada más allá y la 2 vuelve.

    Mira las paradas de ese mismo viaje entre la de subida y la de bajada, a su hora en ese viaje, y
    los mismos límites que guagua_sustituible(). De las que los cumplen, la que llega antes (y, si
    empatan, la que anda menos). Solo dice que se puede: quien descarta la ruta, y solo si la que la
    sustituye sale en la lista, es quitar_pasadas_de_largo().

    Parámetros:
        red: red de transporte.
        al_destino: segundos andando de una parada al destino (segundos_al_destino()).
        it: itinerario, con la salida ya ajustada.
        p: parámetros (sust_*).
        max_tramo: segundos máximos de cada tramo andando elegidos por el usuario.
    """
    if len(it.guaguas) < 2:
        return None
    previa, ultima = it.guaguas[-2:]
    # Lo que se anda desde que se deja la penúltima guagua: el trasbordo y el final
    desde = next(i for i, t in enumerate(it.tramos) if t is previa)
    andado = sum(t.segundos for t in it.tramos[desde:] if t.tipo == "andar")
    mejor = None
    for q in range(previa.pos_subida + 1, previa.pos_bajada):
        s = red.parada_de_ruta(previa.ruta, q)
        seg = al_destino(s)
        if seg > min(p.sust_max_s, max_tramo):
            continue
        llega = red.llegada(previa.viaje, q) + previa.dia * DIA + seg
        if (llega - it.llegada <= p.sust_margen_s and seg - andado <= p.sust_extra_s
                and (mejor is None or (llega, seg) < mejor[:2])):
            mejor = (llega, seg, s)
    if mejor is None:
        return None
    llega, seg, s = mejor
    andando = f"se llega andando {-(-seg // 60)} min" if seg else "ya se llega"
    return (f"la {nombre_linea(red, ultima.linea)} sobra: bajándose antes de la {nombre_linea(red, previa.linea)}, "
            f"en {red.stop_nombres[s]}, {andando}, {_cuando_y_mas(llega - it.llegada, seg - andado)}")


def quitar_pasadas_de_largo(mostrados: list[Itinerario], p: Parametros,
                            motivo_de: Callable[[Itinerario], str | None]) -> tuple[list[Itinerario], list[Descartada]]:
    """Quita de las rutas que se van a mostrar las que se pasan de largo y vuelven (bajarse_antes()),
    solo si la que las sustituye también se muestra.

    La sustituta tiene las mismas líneas menos la última o las 2 últimas (así ninguna línea pierde su
    tarjeta), llega como mucho sust_margen_s más tarde y anda en total como mucho sust_extra_s más.
    Además, nunca se quita la única que llega antes que las demás: la mejor llegada de la lista no
    empeora ni 1 s. La 1.ª opción se quita como cualquier otra (en el orden "andar" puede ser una de
    estas): el plan B parte de la que queda la primera. Se miran de menos a más guaguas: una sustituta
    ya se ha mirado antes y no se quita después.

    Parámetros:
        mostrados: rutas elegidas, en orden, con las del plan B.
        p: parámetros (sust_*).
        motivo_de: motivo si a la ruta le sobra la última guagua bajándose antes, o None.
    Devuelve:
        (rutas que quedan, en el mismo orden; descartadas).
    """
    quedan, desc = list(mostrados), []
    for it in sorted((x for x in mostrados if len(x.guaguas) >= 2), key=lambda x: len(x.guaguas)):
        lineas = combinacion(it)
        # Si valen las 2, la que solo pierde la última guagua, que es la que dice el motivo
        otra = max((x for x in quedan if 0 < len(x.guaguas) < len(lineas) and combinacion(x) == lineas[:len(x.guaguas)]
                    and x.llegada <= it.llegada + p.sust_margen_s
                    and x.segundos_andando <= it.segundos_andando + p.sust_extra_s),
                   key=lambda x: len(x.guaguas), default=None)
        if otra is None or not any(x is not it and x.guaguas and x.llegada <= it.llegada for x in quedan):
            continue
        motivo = motivo_de(it)
        if motivo is not None:
            quedan = [x for x in quedan if x is not it]
            desc.append(Descartada(it, "sustituible", motivo, otra))
    return quedan, desc


def planificar(red: Red, origen: Lugar, destino: Lugar, fecha: date, hora: int,
               p: Parametros, o: Opciones) -> Plan:
    """Calcula TODAS las rutas útiles de origen a destino.

    Búsqueda (RAPTOR), 2 veces (paradas cercanas y hasta radio_acceso_m) juntando los
    resultados: 1 ejecución libre + 1 por cada pareja (1ª línea de las paradas
    de origen, última línea de las de destino). Si hay más de p.max_parejas parejas,
    se fuerza por separado cada 1ª línea y cada última línea. Después, la búsqueda del plan B
    (buscar_plan_b()).

    Selección, en este orden (lo descartado queda en plan.descartadas para --explicar):
      1. Sale dentro del horizonte; trasbordos <= máximo; ningún tramo andando > máximo;
         ninguna guagua sustituible andando (ver guagua_sustituible()).
      2. Sin duplicados (mismos viajes).
      3. Una ruta por combinación de líneas: la mejor.
      4. Fuera las absurdas (ver es_absurda()).
      5. Fuera las dominadas (ver domina()).
      6. Solo las que llegan como mucho p.ventana_s después de la mejor.
      Las directas (1 guagua) no se quitan en 4-6: la rapidez las ordena, no las elimina.
      7. Entran las de plan B (ver rescatar_plan_b()), sin líneas de la 1.ª opción que quede tras el 8.
      8. Fuera las que se pasan de largo y vuelven, también la 1.ª opción, si la que las sustituye
         sale (ver quitar_pasadas_de_largo()).
      9. Orden: la 1.ª opción, las que no usan ninguna de sus líneas y las que sí.

    Parámetros:
        red: red de transporte.
        origen, destino: lugares resueltos.
        fecha: fecha de la consulta.
        hora: hora de salida en segundos desde las 00:00.
        p: parámetros de andar y trasbordo.
        o: filtros y orden.
    """
    if o.orden not in ORDENES:
        raise ValueError(f"Orden desconocido: {o.orden}")
    if o.operador != "ambos" and o.operador not in red.operadores:
        raise ValueError(f"Operador desconocido: {o.operador}")
    if not 0 <= o.max_trasbordos <= 2:
        raise ValueError("max_trasbordos debe estar entre 0 y 2")

    inicio = time.perf_counter()
    plan = Plan(origen, destino, fecha, hora)
    cal = red.calendario
    max_tramo = int(o.max_tramo_andar_min * 60) if o.max_tramo_andar_min is not None else p.max_tramo_s
    permitidas = [o.operador in ("ambos", red.linea_operador[red.ruta_linea[r]]) for r in range(len(red.ruta_linea))]
    activos = [cal.servicios_activos(fecha + timedelta(days=d)) for d in (-1, 0, 1)]
    candidatos: list[Itinerario] = []
    # La 2.ª búsqueda no sustituye a la 1.ª: con más paradas hay más parejas y se pierden
    # combinaciones (max_parejas). Si los accesos son los mismos, basta una.
    busquedas = [(origen.paradas, destino.paradas)]
    if (origen.lejos, destino.lejos) != busquedas[0]:
        busquedas.append((origen.lejos, destino.lejos))
    for accesos, egresos in busquedas:
        c = Consulta(
            accesos=accesos,
            egresos=egresos,
            hora=hora,
            servicios_activos=activos,
            max_rondas=o.max_trasbordos + 1,
            max_tramo_andar=max_tramo,
            rutas_permitidas=permitidas,
            trasbordo_min=p.trasbordo_min_s,
        )
        # Para --explicar queda la última, la más amplia
        plan.consulta = c
        plan.lineas_origen = lineas_de_paradas(red, [s for s, seg in accesos if seg <= max_tramo], permitidas)
        plan.lineas_destino = lineas_de_paradas(red, [s for s, seg in egresos if seg <= max_tramo], permitidas)
        nuevos = ejecutar_raptor(red, c)
        plan.ejecuciones += 1
        parejas = [(a, b) for a in plan.lineas_origen for b in plan.lineas_destino]
        if len(parejas) <= p.max_parejas:
            plan.modo = "parejas"
            forzar = parejas
        else:
            plan.modo = "por separado"
            forzar = [(a, -1) for a in plan.lineas_origen] + [(-1, b) for b in plan.lineas_destino]
        for primera, ultima in forzar:
            # primera == ultima da las rutas directas de esa línea
            c.linea_forzada, c.linea_forzada_final = primera, ultima
            for it in ejecutar_raptor(red, c):
                it.linea_forzada = primera
                nuevos.append(it)
            plan.ejecuciones += 1
        c.linea_forzada = c.linea_forzada_final = -1
        for it in nuevos:
            ajustar_salida(red, c, it)
        candidatos += nuevos
    andando = itinerario_andando(red, origen, destino, hora, p)
    if andando is not None:
        candidatos.append(andando)

    def sustituible(it: Itinerario) -> str | None:
        """Motivo si a la ruta le sobra una guagua, o None."""
        return guagua_sustituible(red, origen, destino, it, p, max_tramo)

    def usa_adicional(it: Itinerario) -> bool:
        """True si alguna guagua de la ruta es de un operador adicional."""
        return any(red.linea_operador[t.linea] != PRINCIPAL.id for t in it.guaguas)

    al_destino = segundos_al_destino(red, destino)

    def pasada_de_largo(it: Itinerario) -> str | None:
        """Motivo si a la ruta le sobra la última guagua bajándose antes de la penúltima, o None."""
        return bajarse_antes(red, al_destino, it, p, max_tramo)

    # Plan B: se busca aparte, sabiendo ya cuál es la 1.ª opción (la que queda tras quitar las que se
    # pasan de largo) y qué líneas salen directas
    previas = seleccionar(list(candidatos), hora, p, o, max_tramo, sustituible, pasada_de_largo=pasada_de_largo)[0]
    plan_b = buscar_plan_b(red, plan, previas, p, o)
    plan.itinerarios, plan.descartadas = seleccionar(candidatos, hora, p, o, max_tramo, sustituible, plan_b, usa_adicional,
                                                      pasada_de_largo)

    plan.segundos = time.perf_counter() - inicio
    return plan


def seleccionar(candidatos: list[Itinerario], hora: int, p: Parametros, o: Opciones,
                max_tramo: int, sustituible: Callable[[Itinerario], str | None] = lambda it: None,
                candidatos_b: list[Itinerario] | None = None,
                usa_adicional: Callable[[Itinerario], bool] = lambda it: False,
                pasada_de_largo: Callable[[Itinerario], str | None] = lambda it: None) -> tuple[list[Itinerario], list[Descartada]]:
    """Ordena los candidatos y elige los que se muestran (pasos 1-9 de planificar()).

    Separado de planificar() para poder probarlo con itinerarios hechos a mano: algunos
    descartes (p. ej. "misma combinación de líneas") casi nunca salen en consultas reales.

    Parámetros:
        candidatos: itinerarios de RAPTOR (ya con la salida ajustada) + el de todo andando.
            Se ordenan in situ.
        hora: hora pedida (s).
        p: parámetros.
        o: filtros y orden.
        max_tramo: segundos máximos de cada tramo andando.
        sustituible: motivo si a la ruta le sobra una guagua, o None (guagua_sustituible).
        candidatos_b: candidatas a plan B (buscar_plan_b()).
        usa_adicional: True si alguna guagua de la ruta es de un operador adicional (plan B).
        pasada_de_largo: motivo si a la ruta le sobra la última guagua bajándose antes, o None (bajarse_antes).
    Devuelve:
        (itinerarios mostrados, descartados con su motivo), en orden.
    """
    orden = _clave_orden(o.orden)
    candidatos.sort(key=orden)
    desc: list[Descartada] = []
    mostrados: list[Itinerario] = []

    # 1. Horizonte, trasbordos y tramos andando
    validos = []
    for it in candidatos:
        if not it.solo_andando and it.salida > hora + p.horizonte_s:
            desc.append(Descartada(it, "horizonte", f"sale más de {p.horizonte_s // 3600} h después de la hora pedida"))
        elif it.trasbordos > o.max_trasbordos:
            desc.append(Descartada(it, "trasbordos", f"{it.trasbordos} trasbordos (máximo {o.max_trasbordos})"))
        elif max_tramo_andando(it) > max_tramo:
            desc.append(Descartada(it, "andar", f"un tramo andando de {max_tramo_andando(it) // 60} min "
                                                f"(máximo {max_tramo // 60} min por tramo)"))
        elif (motivo := sustituible(it)) is not None:
            desc.append(Descartada(it, "sustituible", motivo))
        else:
            validos.append(it)

    # 2 y 3. Duplicados y una ruta por combinación de líneas (ya están ordenados: la 1ª es la mejor)
    por_firma: dict[tuple, Itinerario] = {}
    por_combo: dict[tuple, Itinerario] = {}
    unicos = []
    for it in validos:
        if it.firma() in por_firma:
            desc.append(Descartada(it, "duplicada", "mismos viajes que otra ruta", por_firma[it.firma()]))
        elif combinacion(it) in por_combo:
            desc.append(Descartada(it, "combinacion", "misma combinación de líneas que otra ruta mejor",
                                   por_combo[combinacion(it)]))
        else:
            por_firma[it.firma()] = it
            por_combo[combinacion(it)] = it
            unicos.append(it)

    # 4. Absurdas
    sensatas = []
    for it in unicos:
        mejor = next((s for s in unicos if s is not it and es_absurda(it, s)), None)
        if mejor is None or len(it.guaguas) == 1:
            sensatas.append(it)
        else:
            desc.append(Descartada(it, "absurda", "otra ruta con menos guaguas llega igual o antes y anda "
                                                  "igual o menos", mejor))

    # 5. Dominadas
    utiles = []
    for it in sensatas:
        mejor = next((s for s in sensatas if s is not it and domina(s, it)), None)
        if mejor is None or len(it.guaguas) == 1:
            utiles.append(it)
        else:
            desc.append(Descartada(it, "dominada", "otra ruta sale igual o más tarde, llega igual o antes y no tiene más trasbordos ni más andar", mejor))

    # 6. Ventana respecto a la mejor llegada
    if utiles:
        mejor_llegada = min(it.llegada for it in utiles)
        for it in utiles:
            if it.llegada > mejor_llegada + p.ventana_s and len(it.guaguas) != 1:
                desc.append(Descartada(it, "ventana", f"llega más de {p.ventana_s // 60} min después de la mejor"))
            else:
                mostrados.append(it)

    # 7. Plan B
    validas_b = sorted((it for it in candidatos_b or []
                        if not it.salida > hora + p.horizonte_s and it.trasbordos <= o.max_trasbordos
                        and max_tramo_andando(it) <= max_tramo and sustituible(it) is None), key=orden)
    # La 1.ª opción, sin las que se pasan de largo. Aquí no se quita ninguna: se decide en el paso 8, con
    # las del plan B, porque la que sustituye a otra tiene que estar en la lista definitiva
    primera = next(iter(quitar_pasadas_de_largo(mostrados, p, pasada_de_largo)[0]), None) if validas_b else None
    plan_b = rescatar_plan_b(mostrados, validas_b, p, usa_adicional, primera)
    if plan_b:
        # Cada línea con plan B sale desde una sola parada: sus otras rutas desde otra parada (o la
        # misma combinación) se cambian por estas, salvo las que llegan antes que todas ellas
        evitar = {t.linea for t in primera.guaguas}

        def cambiada(it: Itinerario) -> bool:
            """True si la ruta se cambia por las de plan B de su 1.ª línea."""
            g = it.guaguas
            suyas = [x for x in plan_b if g and x.guaguas[0].linea == g[0].linea]
            if not suyas or len(g) < 2 or any(t.linea in evitar for t in g):
                return False
            if any(combinacion(x) == combinacion(it) for x in suyas):
                return True
            return g[0].desde != suyas[0].guaguas[0].desde and it.llegada >= min(x.llegada for x in suyas)

        # La misma ruta (mismos viajes) que ya entra por el plan B no queda como descartada
        elegidas = {it.firma() for it in plan_b}
        desc = [d for d in desc if d.itinerario.firma() not in elegidas]
        fuera = [it for it in mostrados if cambiada(it)]
        mostrados = [it for it in mostrados if all(it is not x for x in fuera)]
        for it in fuera:
            if it.firma() in elegidas:
                continue
            mejor = next((x for x in plan_b if combinacion(x) == combinacion(it)
                          and x.guaguas[0].desde == it.guaguas[0].desde), None)
            if mejor is None:
                desc.append(Descartada(it, "otra_parada", "el plan B de su línea sale desde otra parada"))
            else:
                desc.append(Descartada(it, "combinacion", "misma combinación de líneas que otra ruta mejor", mejor))
        mostrados = sorted(mostrados + plan_b, key=orden)

    # 8. Las que se pasan de largo y vuelven
    mostrados, de_largo = quitar_pasadas_de_largo(mostrados, p, pasada_de_largo)
    desc += de_largo

    # 9. Tras la 1.ª opción, antes las que no dependen de sus líneas
    if mostrados:
        suyas = {t.linea for t in mostrados[0].guaguas}
        mostrados = mostrados[:1] + sorted(mostrados[1:], key=lambda it: any(t.linea in suyas for t in it.guaguas))

    return mostrados, desc


def buscar_lineas(red: Red, texto: str) -> list[int]:
    """Índices de línea que corresponden al texto de --explicar.

    Acepta "17" (la del operador principal si existe; si no, las demás), el nombre con la letra
    del operador delante ("M17") o los IDs con prefijo ("MUN:17").

    Parámetros:
        red: red de transporte.
        texto: nombre de línea escrito por el usuario.
    """
    t = texto.strip()
    if t in red.linea_ids:
        return [red.linea_ids.index(t)]
    operador = None
    # Los adicionales, antes que el principal (el primero de red.operadores)
    for op in reversed(red.operadores.values()):
        n = len(op.letra)
        if n and t[:n].upper() == op.letra.upper() and t[n:]:
            operador, t = op.id, t[n:]
            break
    encontradas = [l for l, n in enumerate(red.linea_nombres)
                   if n.lower() == t.lower() and (operador is None or red.linea_operador[l] == operador)]
    if operador is None:
        return [l for l in encontradas if red.linea_operador[l] == PRINCIPAL.id] or encontradas
    return encontradas


def explicar_linea(red: Red, plan: Plan, texto: str, p: Parametros, nombre_linea) -> list[str]:
    """Explica por qué una línea aparece o no en los resultados.

    Parámetros:
        red: red de transporte.
        plan: resultado de planificar().
        texto: línea pedida (ver buscar_lineas()).
        p: parámetros.
        nombre_linea: función (red, línea) -> nombre para mostrar.

    Devuelve las líneas de texto de la explicación.
    """
    lineas = buscar_lineas(red, texto)
    if not lineas:
        return [f"No existe ninguna línea '{texto}'."]
    c = plan.consulta
    salida = []
    for l in lineas:
        nombre = nombre_linea(red, l)
        salida.append(f"Línea {nombre} ({red.linea_largos[l]}):")
        usan = [i + 1 for i, it in enumerate(plan.itinerarios) if l in combinacion(it)]
        if usan:
            salida.append(f"  Aparece en las rutas {', '.join(map(str, usan))}.")
        vistos = set()
        for d in plan.descartadas:
            # "duplicada" = exactamente la misma ruta que otra: no aporta nada explicarla
            if d.motivo == "duplicada" or l not in combinacion(d.itinerario) or combinacion(d.itinerario) in vistos:
                continue
            vistos.add(combinacion(d.itinerario))
            ref = ""
            if d.frente_a is not None:
                n = plan.itinerarios.index(d.frente_a) + 1 if d.frente_a in plan.itinerarios else None
                ref = (f" frente a la ruta {n}" if n else " frente a") + \
                      f" ({' > '.join(nombre_linea(red, x) for x in combinacion(d.frente_a) if x != 'andando') or 'andando'})"
            combo = " > ".join(nombre_linea(red, x) for x in combinacion(d.itinerario))
            salida.append(f"  Descartada {combo} (sale {_hhmm(d.itinerario.salida)}, llega {_hhmm(d.itinerario.llegada)}): "
                          f"{d.detalle}{ref}.")
        if usan or vistos:
            continue

        # No aparece en ninguna ruta encontrada: diagnóstico
        rutas_l = [r for r in range(len(red.ruta_linea)) if red.ruta_linea[r] == l]
        if not any(c.rutas_permitidas[r] for r in rutas_l):
            salida.append("  Excluida por el filtro de operador.")
            continue
        paradas_l = {red.parada_de_ruta(r, q) for r in rutas_l for q in range(red.ruta_n_paradas[r])}
        acc = {s: seg for s, seg in c.accesos if seg <= c.max_tramo_andar}
        egr = {s: seg for s, seg in c.egresos if seg <= c.max_tramo_andar}
        en_origen, en_destino = paradas_l & set(acc), paradas_l & set(egr)
        if not en_origen:
            salida.append("  No pasa por el radio de origen" + _mas_cercana(red, paradas_l, plan.origen) + ".")
        if not en_destino:
            salida.append("  No pasa por el radio de destino" + _mas_cercana(red, paradas_l, plan.destino) + ".")
        circula = [any(c.servicios_activos[d][red.viaje_servicio[v]]
                       for v in range(red.ruta_viajes_ini[r], red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]))
                   for r in rutas_l for d in range(3)]
        if not any(circula):
            salida.append("  No circula ese día (ni la víspera ni el día siguiente).")
            continue
        if en_origen and en_destino:
            en_orden = False
            for r in rutas_l:
                pos = [red.parada_de_ruta(r, q) for q in range(red.ruta_n_paradas[r])]
                ia = [q for q, s in enumerate(pos) if s in en_origen]
                ib = [q for q, s in enumerate(pos) if s in en_destino]
                if ia and ib and min(ia) < max(ib):
                    en_orden = True
            if not en_orden:
                salida.append("  Pasa por el origen y por el destino, pero en sentido contrario.")
                continue
            # Directa posible: se prueba forzándola como 1ª y última guagua
            c.linea_forzada = c.linea_forzada_final = l
            try:
                its = ejecutar_raptor(red, c)
            finally:
                c.linea_forzada = c.linea_forzada_final = -1
            if not its:
                salida.append(f"  No hay ningún viaje que salga del origen en las próximas horas "
                              f"(o algún tramo andando supera {c.max_tramo_andar // 60} min).")
            else:
                it = its[0]
                salida.append(f"  Forzándola: sale {_hhmm(it.salida)}, llega {_hhmm(it.llegada)}; "
                              "no entró en la búsqueda (modo 'por separado'): avísame, puede ser un fallo.")
        elif not en_origen and not en_destino:
            salida.append("  Solo podría ser la guagua del medio de un trayecto de 3, y ninguna ruta encontrada la usa.")
        elif plan.modo == "por separado":
            salida.append("  Con tantas líneas no se prueban todas las parejas: solo se forzó como 1ª o como última "
                          "guagua, y ninguna ruta con ella pasó los filtros.")
        else:
            salida.append("  Se probó con todas las líneas del otro extremo y no hay ninguna combinación posible "
                          "a esa hora (o algún tramo andando supera el límite).")
    return salida


def _hhmm(seg: int) -> str:
    """Formatea segundos como HH:MM (con +1 si es del día siguiente).

    Parámetros:
        seg: segundos desde las 00:00 de la fecha de consulta.
    """
    dias, resto = divmod(seg, DIA)
    return f"{resto // 3600:02d}:{resto % 3600 // 60:02d}" + (f" (+{dias})" if dias else "")


def _mas_cercana(red: Red, paradas: set[int], lugar: Lugar) -> str:
    """Texto con la parada de la línea más cercana a un lugar y su distancia.

    Empate de distancia (p. ej. 2 andenes con las mismas coordenadas): gana el stop_id
    menor. Así el resultado no depende del orden en que se recorre el set, y el JS puede
    reproducirlo.

    Parámetros:
        red: red de transporte.
        paradas: paradas de la línea.
        lugar: origen o destino.
    """
    if not paradas:
        return ""
    s = min(paradas, key=lambda s: (haversine_m(lugar.lat, lugar.lon, red.stop_lat[s], red.stop_lon[s]),
                                    red.stop_ids[s]))
    d = haversine_m(lugar.lat, lugar.lon, red.stop_lat[s], red.stop_lon[s])
    return f" (su parada más cercana, {red.stop_nombres[s]}, está a {d:.0f} m en línea recta)"
