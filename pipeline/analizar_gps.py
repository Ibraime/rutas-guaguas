"""Horas reales de paso de las guaguas a partir de trayectos grabados con el GPS del móvil.

Procesa cada .gpx de [gps] carpeta (movil_gps/) que no se haya procesado antes (o que haya
cambiado) y acumula los resultados en datos/logs/:
    gps_paradas.csv       1 fila por parada y viaje: hora real (llegada y salida), hora del
                          feed y hora según B2, si paró y si el dato es fiable.
    gps_detenciones.csv   detenciones que no son paradas (semáforos, atascos).
    gps_procesados.json   archivos ya procesados y su SHA-256.

Pasos con cada trayecto:
    0. Si el .gpx lleva notas (waypoints, p. ej. "bajo de la 45"), se corta en tramos, uno por
       guagua (cortes_por_notas): cada tramo se analiza aparte (columna "tramo" de los CSV).
    1. Se descartan los tramos andando: solo cuenta el tramo que sigue el recorrido de una
       línea a velocidad de vehículo.
    2. Línea: el recorrido (shape + paradas) que más distancia cubre en marcha. Si varios
       cubren lo mismo (tramo compartido), decide la hora. Si el nombre del .gpx dice la
       línea ("línea 91 cabecera", "línea 45 + 11"), solo valen las líneas que dice; si otra
       encaja mejor, se avisa en vez de asignarla.
    3. Viaje: el del feed de ese recorrido y esa fecha con el desfase mediano más pequeño.
    4. En cada parada: llegada y salida si paró; si no, la hora de paso. Una parada con un
       hueco de señal alrededor se marca como no fiable.

PRIVACIDAD: los trayectos muestran dónde vive quien los graba. Ni los CSV ni la salida por
pantalla llevan coordenadas: solo paradas, horas y metros sobre el recorrido de la guagua.

B2 (hipótesis sin confirmar): en Municipales, el tiempo de cabecera a
final del feed se reparte por tramos según distancia / 20,5 km/h + 27 s por parada.

Uso: python -m pipeline.analizar_gps [--rehacer]
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import statistics
import sys
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from pipeline import operadores
from pipeline.config import cargar_config, ruta_proyecto

ZONA = ZoneInfo("Atlantic/Canary")
M_LAT = 110574.0
M_LON = 111320.0

COLUMNAS = ["archivo", "tramo", "fecha", "linea", "viaje", "destino", "pos", "n_paradas", "stop_id", "parada",
            "papel", "paro", "llegada_real", "salida_real", "hora_real", "espera_s", "hora_feed", "hora_b2",
            "dif_feed_s", "dif_b2_s", "fiable", "nota"]
COLUMNAS_DET = ["archivo", "tramo", "fecha", "linea", "viaje", "inicio", "fin", "segundos", "despues_de", "metros_despues", "antes_de"]


# ------------------------------------------------------------------ estructuras


@dataclass
class Parametros:
    """Umbrales del análisis ([gps] de config.toml)."""

    dist_recorrido_m: float = 35.0   # punto a más de esto del recorrido: no va en esa guagua
    v_guagua_ms: float = 4.0         # en marcha (andando no se llega)
    v_parado_ms: float = 1.0         # por debajo, parado
    min_parado_s: float = 3.0        # detención más corta que cuenta
    radio_parada_m: float = 40.0     # detención a menos de esto (sobre el recorrido) = en la parada
    fin_parado_m: float = 20.0       # la grabación acaba parada a menos de esto de la bajada: hora real
    hueco_s: float = 5.0             # sin puntos durante más de esto = hueco de señal
    max_fuera_s: float = 240.0       # en guagua, puntos fuera del recorrido como mucho este tiempo seguido
    margen_nota_s: float = 120.0     # el corte de una nota se busca hasta este tiempo antes o después
    max_desfase_s: float = 1800.0    # un viaje con más desfase mediano no es el que se cogió
    b2_velocidad_kmh: float = 20.5
    b2_segundos_parada: float = 27.0

    @classmethod
    def de_config(cls, config: dict[str, Any]) -> "Parametros":
        """Lee los parámetros de la sección [gps] (los que falten, por defecto).

        Parámetros:
            config: configuración cargada.
        """
        g = config.get("gps", {})
        return cls(**{k: float(g[k]) for k in cls.__dataclass_fields__ if k in g})


@dataclass
class PuntoGps:
    """Punto del trayecto: segundos desde las 00:00 locales, posición y velocidad (m/s o None)."""

    t: float
    lat: float
    lon: float
    v: float | None = None


@dataclass
class Nota:
    """Nota (waypoint) del .gpx: hora local en segundos, texto y posición."""

    t: float
    texto: str
    lat: float
    lon: float


@dataclass
class Corte:
    """Corte de un trayecto en una nota: la detención en parada que mejor le cuadra.

    La detención puede empezar en una parada (se baja de una guagua) y acabar en otra
    cercana (cruza a esperar la siguiente): por eso la parada del principio y la del final.
    Si no se encuentra ninguna, ini = fin = hora de la nota y sin paradas.
    """

    nota: Nota
    ini: float
    fin: float
    parada_ini: tuple[str, str] | None = None    # (stop_id, nombre) a la llegada
    parada_fin: tuple[str, str] | None = None    # (stop_id, nombre) a la salida
    lineas: list[str] = field(default_factory=list)


@dataclass
class Viaje:
    """Viaje del feed: id, horas del feed (salida en cada parada) y horas B2 (o None)."""

    id: str
    horas: list[int]
    b2: list[float] | None = None


@dataclass
class Patron:
    """Recorrido de una línea: trazado, paradas con su posición sobre él y viajes del día."""

    linea: str
    destino: str
    shape: list[tuple[float, float]]
    paradas: list[tuple[str, str, float | None]]   # (stop_id, nombre, metros sobre el trazado)
    viajes: list[Viaje] = field(default_factory=list)


@dataclass
class Detencion:
    """Intervalo parado sobre el recorrido."""

    ini: float
    fin: float
    s: float          # metros sobre el recorrido (mediana)
    i0: int
    i1: int


@dataclass
class FilaParada:
    """Resultado en una parada (las horas en segundos desde las 00:00, None = sin dato)."""

    pos: int
    stop_id: str
    nombre: str
    papel: str              # subida | intermedia | bajada
    paro: str               # si | no | n/d
    llegada: float | None
    salida: float | None
    fiable: bool
    nota: str = ""

    @property
    def hora(self) -> float | None:
        """Hora con la que se compara: la salida si se conoce; si no, la llegada."""
        return self.salida if self.salida is not None else self.llegada


@dataclass
class Resultado:
    """Análisis de un trayecto."""

    patron: Patron | None
    viaje: Viaje | None
    filas: list[FilaParada]
    detenciones: list[tuple[Detencion, int]]   # fuera de parada: (detención, parada anterior)
    desfase_feed_s: float | None = None
    avance_m: float = 0.0                       # metros recorridos en marcha sobre el recorrido
    alternativas: list[str] = field(default_factory=list)
    otro_viaje: tuple[Viaje, float] | None = None    # 2.º viaje que mejor cuadra (y su desfase)
    aviso: str = ""


# ------------------------------------------------------------------ lectura y geometría


def leer_gpx(ruta: Path) -> tuple[date, list[PuntoGps]]:
    """Lee los puntos de un .gpx (GPX 1.0 o 1.1) con la hora en la zona de Canarias.

    Parámetros:
        ruta: fichero .gpx.
    Devuelve:
        (fecha local del primer punto, puntos ordenados por hora).
    """
    raiz = ET.parse(ruta).getroot()
    crudos = []
    for p in raiz.iterfind(".//{*}trkpt"):
        t, v = p.find("{*}time"), p.find("{*}speed")
        if t is None or not t.text:
            continue
        crudos.append((datetime.fromisoformat(t.text.strip().replace("Z", "+00:00")).astimezone(ZONA),
                       float(p.get("lat")), float(p.get("lon")),
                       float(v.text) if v is not None and v.text else None))
    if not crudos:
        raise ValueError(f"{ruta.name}: sin puntos con hora")
    crudos.sort(key=lambda x: x[0])
    dia = crudos[0][0].date()
    medianoche = datetime(dia.year, dia.month, dia.day, tzinfo=ZONA)
    return dia, [PuntoGps((h - medianoche).total_seconds(), la, lo, v) for h, la, lo, v in crudos]


def leer_notas(ruta: Path, dia: date) -> list[Nota]:
    """Notas (wpt con hora) de un .gpx, en segundos desde las 00:00 locales de ese día.

    Parámetros:
        ruta: fichero .gpx.
        dia: fecha del trayecto (la de leer_gpx).
    """
    medianoche = datetime(dia.year, dia.month, dia.day, tzinfo=ZONA)
    notas = []
    for w in ET.parse(ruta).getroot().iterfind("{*}wpt"):
        t, n = w.find("{*}time"), w.find("{*}name")
        if t is None or not t.text:
            continue
        h = datetime.fromisoformat(t.text.strip().replace("Z", "+00:00")).astimezone(ZONA)
        notas.append(Nota((h - medianoche).total_seconds(), (n.text or "").strip() if n is not None else "",
                          float(w.get("lat")), float(w.get("lon"))))
    return sorted(notas, key=lambda x: x.t)


def _a_metros(lat: np.ndarray, lon: np.ndarray, lat0: float) -> np.ndarray:
    """(lat, lon) -> (x, y) en metros (proyección local; error despreciable en una isla).

    Parámetros:
        lat, lon: arrays de grados.
        lat0: latitud de referencia.
    """
    return np.column_stack((lon * M_LON * math.cos(math.radians(lat0)), lat * M_LAT))


def _distancias(p: np.ndarray, a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Distancia de cada punto a cada segmento y fracción t (0-1) de su proyección.

    Parámetros:
        p: (m, 2) puntos; a, b: (n, 2) extremos de los segmentos.
    Devuelve:
        (d, t) de forma (m, n).
    """
    ab = b - a
    l2 = np.maximum((ab ** 2).sum(1), 1e-9)
    ap = p[:, None, :] - a[None, :, :]
    t = np.clip((ap * ab[None]).sum(2) / l2[None], 0.0, 1.0)
    proy = a[None] + t[..., None] * ab[None]
    return np.hypot(*(p[:, None, :] - proy).transpose(2, 0, 1)), t


class Trazado:
    """Trazado de un patrón en metros, con su distancia acumulada."""

    def __init__(self, shape: list[tuple[float, float]], lat0: float):
        """Prepara los segmentos.

        Parámetros:
            shape: puntos (lat, lon) del trazado.
            lat0: latitud de referencia de la proyección.
        """
        xy = _a_metros(np.array([q[0] for q in shape]), np.array([q[1] for q in shape]), lat0)
        self.a, self.b = xy[:-1], xy[1:]
        self.largo = np.hypot(*(self.b - self.a).T)
        self.acum = np.concatenate(([0.0], np.cumsum(self.largo)))[:-1]

    def punto(self, s: float) -> np.ndarray:
        """(x, y) en metros del punto a s metros del inicio del trazado.

        Parámetros:
            s: metros sobre el trazado.
        """
        k = int(np.clip(np.searchsorted(self.acum, s, side="right") - 1, 0, len(self.a) - 1))
        f = 0.0 if self.largo[k] <= 0 else min(1.0, max(0.0, (s - self.acum[k]) / self.largo[k]))
        return self.a[k] + f * (self.b[k] - self.a[k])

    # Segmentos "igual de cercanos": la ida y la vuelta por la misma línea del trazado solo se
    # diferencian en el redondeo
    EMPATE_M = 1.0
    # Un punto del GPS puede caer hasta aquí por detrás del más avanzado sin que se haya vuelto atrás
    RETROCESO_M = 20.0
    # Lo que hay que moverse para saber hacia dónde se va
    AVANCE_M = 30.0

    def _elegir_pasada(self, d: np.ndarray, s: np.ndarray, tope: float) -> int:
        """Segmento al que va un punto: el más cercano y, si el recorrido pasa 2 veces por ahí con el
        mismo trazado (va y vuelve por la misma calle), el de la pasada que toca.

        Parámetros:
            d: distancia del punto a cada segmento candidato (m).
            s: metros sobre el trazado del punto en cada uno.
            tope: metros del punto más avanzado hasta ahora.
        """
        cerca = np.nonzero(d <= d.min() + self.EMPATE_M)[0]
        sin_retroceder = cerca[s[cerca] >= tope - self.RETROCESO_M]
        if not len(sin_retroceder):
            return int(np.argmin(d))
        # La primera pasada que no queda por detrás; dentro de ella, el segmento más cercano
        pasada = sin_retroceder[s[sin_retroceder] <= s[sin_retroceder].min() + self.RETROCESO_M]
        return int(pasada[np.argmin(d[pasada])])

    def _pasada_inicial(self, xy: np.ndarray, i: int, d: np.ndarray, segmentos: np.ndarray) -> int:
        """Segmento por el que se empieza: el más cercano y, si va y vuelve por la misma calle, el que
        va hacia donde se mueve el trayecto.

        Parámetros:
            xy: todos los puntos en metros.
            i: el punto por el que se empieza.
            d: su distancia a cada segmento candidato (m).
            segmentos: número de cada segmento candidato.
        """
        empatados = np.nonzero(d <= d.min() + self.EMPATE_M)[0]
        lejos = np.nonzero(np.hypot(*(xy[i:] - xy[i]).T) >= self.AVANCE_M)[0]
        if len(empatados) > 1 and len(lejos):
            rumbo = xy[i + lejos[0]] - xy[i]
            k = segmentos[empatados]
            a_favor = empatados[(self.b[k] - self.a[k]) @ rumbo > 0]
            if len(a_favor):
                return int(a_favor[0])
        return int(np.argmin(d))

    def proyectar(self, xy: np.ndarray, horas: np.ndarray, max_d: float, v_max: float = 35.0) -> np.ndarray:
        """Metros sobre el trazado de cada punto (NaN si está a más de max_d).

        Avanza hacia delante: entre los segmentos cercanos que no están por detrás del punto
        anterior ni más adelante de lo que permite v_max, el más cercano (así un recorrido
        que pasa 2 veces por la misma calle no salta a la otra pasada). Cerca del punto donde
        da la vuelta valen las 2 pasadas: decide _elegir_pasada(). Si durante
        60 s ningún punto encaja así (p. ej. el primero era un punto andando cerca de otra
        parte del recorrido), se vuelve a empezar por el segmento más cercano (_pasada_inicial()).

        Parámetros:
            xy: (m, 2) puntos en metros.
            horas: hora de cada punto (s).
            max_d: distancia máxima al trazado.
            v_max: velocidad máxima creíble (m/s).
        """
        d, t = _distancias(xy, self.a, self.b)
        s_todos = self.acum[None] + t * self.largo[None]
        salida = np.full(len(xy), np.nan)
        previo = t_previo = tope = None
        for i in range(len(xy)):
            cerca = np.nonzero(d[i] <= max_d)[0]
            if not len(cerca):
                continue
            ss = s_todos[i, cerca]
            if previo is not None:
                limite = previo + 150 + v_max * (horas[i] - t_previo)
                delante = np.nonzero((ss >= previo - max_d) & (ss <= limite))[0]
                if len(delante):
                    # El más cercano de la ventana (no el de menos metros: el final de un
                    # segmento ya pasado también queda cerca y retrasaría la posición)
                    k = int(delante[self._elegir_pasada(d[i, cerca][delante], ss[delante], tope)])
                elif horas[i] - t_previo > 60:
                    k = self._pasada_inicial(xy, i, d[i, cerca], cerca)
                    tope = None
                else:
                    continue
            else:
                k = self._pasada_inicial(xy, i, d[i, cerca], cerca)
            salida[i] = previo = float(ss[k])
            tope = previo if tope is None else max(tope, previo)
            t_previo = horas[i]
        return salida


# ------------------------------------------------------------------ detección


def _velocidades(t: np.ndarray, xy: np.ndarray, v: list[float | None]) -> np.ndarray:
    """Velocidad de cada punto: la del GPS o, si falta, la calculada con los vecinos.

    Parámetros:
        t: horas (s); xy: posiciones (m); v: velocidades del GPS (m/s) o None.
    """
    calc = np.zeros(len(t))
    for i in range(len(t)):
        a, b = max(0, i - 1), min(len(t) - 1, i + 1)
        if t[b] > t[a]:
            calc[i] = math.dist(xy[a], xy[b]) / (t[b] - t[a])
    return np.array([calc[i] if x is None else x for i, x in enumerate(v)])


def _sostenido(mask: np.ndarray, n: int = 3) -> np.ndarray:
    """True solo en los tramos de al menos n valores True seguidos.

    Parámetros:
        mask: array booleano.
        n: longitud mínima.
    """
    salida = np.zeros_like(mask)
    i = 0
    while i < len(mask):
        if mask[i]:
            j = i
            while j < len(mask) and mask[j]:
                j += 1
            if j - i >= n:
                salida[i:j] = True
            i = j
        else:
            i += 1
    return salida


def tramo_en_guagua(t: np.ndarray, s: np.ndarray, v: np.ndarray, p: Parametros) -> tuple[int, int, int, int, float] | None:
    """Tramo del trayecto que va sobre el recorrido, y en él, de la 1.ª a la última marcha.

    Parámetros:
        t: horas (s); s: metros sobre el trazado (NaN = fuera); v: velocidades (m/s).
        p: parámetros.
    Devuelve:
        (primer punto del bloque, primer punto en marcha, último en marcha, último del bloque,
        metros recorridos en marcha) o None. El bloque incluye las esperas de antes y después.
    """
    marcha = _sostenido((v >= p.v_guagua_ms) & ~np.isnan(s))
    dentro = np.nonzero(~np.isnan(s))[0]
    if not marcha.any():
        return None
    # Bloques seguidos sobre el recorrido, parados o no (semáforos, paradas): se toleran
    # tramos fuera del recorrido (GPS entre edificios, una calle desviada) de hasta
    # max_fuera_s y retrocesos de ruido
    bloques, ini, ultimo = [], dentro[0], dentro[0]
    for k in list(dentro[1:]) + [None]:
        # Ni hacia atrás (salvo ruido) ni más deprisa que un vehículo (un salto a otra parte del recorrido)
        if (k is not None and t[k] - t[ultimo] <= p.max_fuera_s and s[k] >= s[ultimo] - 50
                and s[k] <= s[ultimo] + 150 + 35 * (t[k] - t[ultimo])):
            ultimo = k
            continue
        bloques.append((ini, ultimo))
        if k is not None:
            ini = ultimo = k
    mejor = None
    for a, b in bloques:
        idx = a + np.nonzero(marcha[a:b + 1])[0]
        if not len(idx):
            continue
        avance = float(s[idx[-1]] - s[idx[0]])
        if mejor is None or avance > mejor[4]:
            mejor = (int(a), int(idx[0]), int(idx[-1]), int(b), avance)
    return mejor


def _fuera_cerca(t: np.ndarray, s: np.ndarray, hora: float, margen: float = 20.0) -> bool:
    """True si cerca de esa hora (±margen s) algún punto está fuera del recorrido.

    Parámetros:
        t, s: horas y metros sobre el trazado (NaN = fuera).
        hora: hora a comprobar.
        margen: segundos alrededor.
    """
    a, b = np.searchsorted(t, hora - margen), np.searchsorted(t, hora + margen)
    return bool(np.isnan(s[a:b]).any())


def detenciones(t: np.ndarray, s: np.ndarray, v: np.ndarray, i0: int, i1: int, p: Parametros) -> list[Detencion]:
    """Intervalos parado entre i0 e i1 (incluye las esperas pegadas a ambos extremos).

    Parámetros:
        t, s, v: horas, metros sobre el trazado y velocidades.
        i0, i1: primer y último punto a mirar.
        p: parámetros.
    """
    salida = []
    i = i0
    while i <= i1:
        if v[i] < p.v_parado_ms and not np.isnan(s[i]):
            j = i
            while j + 1 <= i1 and v[j + 1] < p.v_parado_ms:
                j += 1
            # Unir con la anterior si las separa un instante en marcha (p. ej. avanzar en cola)
            if salida and t[i] - salida[-1].fin < p.min_parado_s:
                d = salida.pop()
                i_ini = d.i0
            else:
                i_ini = i
            ss = s[i_ini:j + 1]
            salida.append(Detencion(float(t[i_ini]), float(t[j]), float(np.nanmedian(ss)), i_ini, j))
            i = j + 1
        else:
            i += 1
    return [d for d in salida if d.fin - d.ini >= p.min_parado_s]


def _hueco_cerca(t: np.ndarray, hora: float, p: Parametros) -> bool:
    """True si alrededor de esa hora (±hueco) falta señal.

    Parámetros:
        t: horas de los puntos.
        hora: hora a comprobar.
        p: parámetros.
    """
    k = int(np.searchsorted(t, hora))
    if k == 0 or k >= len(t):
        return True
    a = max(0, k - 1)
    while a > 0 and t[a] > hora - p.hueco_s:
        a -= 1
    b = min(len(t) - 1, k)
    while b < len(t) - 1 and t[b] < hora + p.hueco_s:
        b += 1
    return bool(np.any(np.diff(t[a:b + 1]) > p.hueco_s))


def _paso(t: np.ndarray, s: np.ndarray, i0: int, i1: int, objetivo: float) -> float | None:
    """Hora (interpolada) en que el recorrido alcanza `objetivo` metros, entre i0 e i1.

    Parámetros:
        t, s: horas y metros (s se hace no decreciente para quitar el ruido).
        i0, i1: rango de puntos.
        objetivo: metros sobre el trazado.
    """
    ss = np.fmax.accumulate(np.where(np.isnan(s[i0:i1 + 1]), -np.inf, s[i0:i1 + 1]))
    k = int(np.searchsorted(ss, objetivo))
    if k == 0 or k >= len(ss):
        return None
    a, b = i0 + k - 1, i0 + k
    f = (objetivo - ss[k - 1]) / max(ss[k] - ss[k - 1], 1e-9)
    return float(t[a] + f * (t[b] - t[a]))


def horas_b2(posiciones: list[float], salida: float, llegada: float, v_kmh: float, s_parada: float) -> list[float]:
    """Horas B2: el tiempo de cabecera a final repartido por distancia / v + s por parada.

    Parámetros:
        posiciones: metros de cada parada sobre el trazado (no decrecientes).
        salida: hora de salida de la cabecera (s).
        llegada: hora de llegada a la última parada (s).
        v_kmh: velocidad de marcha; s_parada: segundos por parada.
    """
    v = v_kmh / 3.6
    acum = [0.0]
    for a, b in zip(posiciones, posiciones[1:]):
        acum.append(acum[-1] + (b - a) / v + s_parada)
    return [salida + (llegada - salida) * x / acum[-1] for x in acum] if acum[-1] > 0 else [salida] * len(acum)


def _ajuste(patron: Patron, filas: list[FilaParada]) -> list[tuple[Viaje, float]]:
    """Viajes del patrón, el más probable primero, con su desfase mediano (real - feed).

    Se ordenan por el desfase en la PRIMERA parada medida: el retraso se acumula por el
    camino (un atasco puede sumar 10 min), así que el principio es el mejor ancla. Con el
    desfase mediano, un viaje muy retrasado se confundiría con el siguiente.

    Parámetros:
        patron: patrón con sus viajes del día.
        filas: paradas medidas.
    """
    medidas = [(f.pos, f.hora) for f in filas if f.hora is not None and f.fiable] or \
              [(f.pos, f.hora) for f in filas if f.hora is not None]
    if not medidas:
        return []
    q0, h0 = medidas[0]
    orden = sorted(patron.viajes, key=lambda vj: abs(h0 - vj.horas[q0]))
    return [(vj, statistics.median(h - vj.horas[q] for q, h in medidas)) for vj in orden]


def analizar_patron(patron: Patron, puntos: list[PuntoGps], p: Parametros) -> Resultado | None:
    """Analiza el trayecto suponiendo que va en este patrón (None si no lo sigue en marcha).

    Parámetros:
        patron: recorrido candidato.
        puntos: trayecto (horas locales).
        p: parámetros.
    """
    lat0 = puntos[0].lat
    t = np.array([q.t for q in puntos])
    xy = _a_metros(np.array([q.lat for q in puntos]), np.array([q.lon for q in puntos]), lat0)
    tz = Trazado(patron.shape, lat0)
    s = tz.proyectar(xy, t, p.dist_recorrido_m)
    v = _velocidades(t, xy, [q.v for q in puntos])
    tr = tramo_en_guagua(t, s, v, p)
    if tr is None:
        return None
    # a-b: el bloque entero, con las esperas de la subida y la bajada; ib-ie: en marcha
    a, ib, ie, b, avance = tr
    dets = detenciones(t, s, v, a, b, p)
    pos = [x[2] for x in patron.paradas]
    validas = [q for q, x in enumerate(pos) if x is not None]
    # Parada de subida: la última (con posición) antes de echar a andar; bajada: la siguiente al final
    # Subida: la última parada antes de echar a andar con una espera a su lado; si no hay
    # ninguna (se empezó a grabar ya en marcha), la última por la que ha pasado
    con_espera = [q for q in validas if pos[q] <= s[ib] + p.radio_parada_m
                  and any(abs(d.s - pos[q]) <= p.radio_parada_m and d.ini <= t[ib] for d in dets)]
    k_sub = max(con_espera, default=max((q for q in validas if pos[q] <= s[ib] + 10), default=None))
    # Señal perdida en marcha: el bloque llega al último punto y no acaba parado
    fin_con_senal = b < len(t) - 1 or v[ie] < p.v_guagua_ms or v[b] < p.v_parado_ms
    k_baj = min((q for q in validas if pos[q] >= s[ie] - 10), default=None)
    if k_sub is None or k_baj is None or k_baj <= k_sub:
        return None
    usadas: set[int] = set()
    filas = []
    for q in range(k_sub, k_baj + 1):
        sid, nombre, x = patron.paradas[q]
        papel = "subida" if q == k_sub else "bajada" if q == k_baj else "intermedia"
        if x is None:
            filas.append(FilaParada(q, sid, nombre, papel, "n/d", None, None, False, "parada lejos del recorrido"))
            continue
        cerca = [k for k, d in enumerate(dets) if abs(d.s - x) <= p.radio_parada_m and k not in usadas]
        if papel == "subida":
            antes = [k for k in cerca if dets[k].ini <= t[ib]]
            if antes:
                k = antes[-1]
                usadas.add(k)
                filas.append(FilaParada(q, sid, nombre, papel, "si", None, dets[k].fin,
                                        not _hueco_cerca(t, dets[k].fin, p), "llegada sin medir (esperando en la parada)"))
            else:
                h = _paso(t, s, a, b, x)
                filas.append(FilaParada(q, sid, nombre, papel, "n/d", None, h, h is not None and not _hueco_cerca(t, h, p),
                                        "sin espera en la parada: hora de paso"))
            continue
        if papel == "bajada":
            despues = [k for k in cerca if dets[k].fin >= t[ie]]
            if despues:
                k = despues[0]
                usadas.add(k)
                filas.append(FilaParada(q, sid, nombre, papel, "si", dets[k].ini, None,
                                        not _hueco_cerca(t, dets[k].ini, p), "salida sin medir (ya fuera de la guagua)"))
            elif b == len(t) - 1 and v[b] < p.v_parado_ms and abs(s[b] - x) <= p.fin_parado_m:
                # La grabación acaba con la guagua ya parada junto a la parada (se paró al bajarse):
                # la llegada es el primer punto de esa detención, aunque dure menos de min_parado_s
                i = b
                while i > ie and v[i - 1] < p.v_parado_ms:
                    i -= 1
                filas.append(FilaParada(q, sid, nombre, papel, "si", float(t[i]), None, not _hueco_cerca(t, float(t[i]), p),
                                        f"fin de la grabación parada en la parada (a {abs(s[b] - x):.0f} m)"))
            elif not fin_con_senal and abs(s[b] - x) <= p.radio_parada_m and v[b] < p.v_guagua_ms:
                filas.append(FilaParada(q, sid, nombre, papel, "n/d", float(t[b]), None, False,
                                        f"fin de la grabación llegando a la parada (a {abs(s[b] - x):.0f} m): hora aproximada"))
            elif not fin_con_senal:
                filas.append(FilaParada(q, sid, nombre, papel, "n/d", None, None, False, "señal perdida antes de llegar"))
            else:
                h = _paso(t, s, a, b, x)
                filas.append(FilaParada(q, sid, nombre, papel, "n/d", h, None, h is not None and not _hueco_cerca(t, h, p),
                                        "bajada sin detención clara"))
            continue
        if cerca:
            k = min(cerca, key=lambda k: abs(dets[k].s - x))
            usadas.add(k)
            d = dets[k]
            fiable = not (_hueco_cerca(t, d.ini, p) or _hueco_cerca(t, d.fin, p))
            filas.append(FilaParada(q, sid, nombre, papel, "si", d.ini, d.fin, fiable))
        else:
            h = _paso(t, s, ib, ie, x)
            filas.append(FilaParada(q, sid, nombre, papel, "no" if h is not None else "n/d", h, h,
                                    h is not None and not _hueco_cerca(t, h, p), "" if h is not None else "sin datos"))
    for f in filas:
        if f.fiable and any(h is not None and _fuera_cerca(t, s, h) for h in (f.llegada, f.salida)):
            f.fiable = False
            f.nota = (f.nota + "; " if f.nota else "") + "puntos fuera del recorrido alrededor"
        if not f.fiable and not f.nota:
            f.nota = "hueco de señal"
    fuera = []
    for k, d in enumerate(dets):
        if k in usadas or d.fin < t[ib] or d.ini > t[ie]:
            continue
        previa = max((q for q in validas if pos[q] <= d.s), default=validas[0])
        fuera.append((d, previa))
    orden = _ajuste(patron, filas)
    vj, desfase = orden[0] if orden else (None, None)
    return Resultado(patron, vj, filas, fuera, desfase, avance_m=avance, otro_viaje=orden[1] if len(orden) > 1 else None,
                     aviso="" if fin_con_senal else "la señal se pierde con la guagua en marcha")


def _paradas_quieto(t: np.ndarray, v: np.ndarray, p: Parametros) -> list[tuple[int, int]]:
    """Intervalos (primer y último punto) parado, sin mirar ningún recorrido.

    Une 2 intervalos separados por menos de min_parado_s en marcha (avanzar en cola) y
    descarta los de menos de min_parado_s.

    Parámetros:
        t: horas (s); v: velocidades (m/s).
        p: parámetros.
    """
    salida: list[tuple[int, int]] = []
    i = 0
    while i < len(t):
        if v[i] >= p.v_parado_ms:
            i += 1
            continue
        j = i
        while j + 1 < len(t) and v[j + 1] < p.v_parado_ms:
            j += 1
        if salida and t[i] - t[salida[-1][1]] < p.min_parado_s:
            salida[-1] = (salida[-1][0], j)
        else:
            salida.append((i, j))
        i = j + 1
    return [(a, b) for a, b in salida if t[b] - t[a] >= p.min_parado_s]


def cortes_por_notas(puntos: list[PuntoGps], notas: list[Nota], patrones: list[Patron], p: Parametros) -> list[Corte]:
    """Dónde cortar el trayecto en cada nota: la detención en una parada de las líneas más cercanas.

    La nota es aproximada (se escribe con la guagua aún en marcha o ya andando): se miran
    las detenciones que se solapan con ±margen_nota_s alrededor de su hora y, de ellas, las
    que quedan a menos de radio_parada_m de una parada de las líneas cuyo trazado pasa más
    cerca de la nota (la más cercana y las que van por la misma calle, a menos de
    dist_recorrido_m más). Gana la más cercana en el tiempo a la nota (0 si la nota cae
    dentro) y, a igualdad, la más pegada a la parada.

    Parámetros:
        puntos: trayecto entero.
        notas: notas del .gpx.
        patrones: candidatos (los del día).
        p: parámetros.
    """
    if not notas or not puntos:
        return []
    lat0 = puntos[0].lat
    t = np.array([q.t for q in puntos])
    xy = _a_metros(np.array([q.lat for q in puntos]), np.array([q.lon for q in puntos]), lat0)
    v = _velocidades(t, xy, [q.v for q in puntos])
    quietos = _paradas_quieto(t, v, p)
    trazados = [(pt, Trazado(pt.shape, lat0)) for pt in patrones]
    salida = []
    for n in notas:
        pn = _a_metros(np.array([n.lat]), np.array([n.lon]), lat0)
        dist = [float(_distancias(pn, tz.a, tz.b)[0].min()) for _, tz in trazados]
        corte = Corte(n, n.t, n.t)
        if dist:
            minimo = min(dist)
            cerca = [(pt, tz) for (pt, tz), d in zip(trazados, dist) if d <= minimo + p.dist_recorrido_m]
            paradas: dict[str, tuple[str, np.ndarray, set[str]]] = {}
            for pt, tz in cerca:
                for sid, nombre, s in pt.paradas:
                    if s is not None:
                        paradas.setdefault(sid, (nombre, tz.punto(s), set()))[2].add(pt.linea)
            mejor = None
            for a, b in quietos:
                if t[b] < n.t - p.margen_nota_s or t[a] > n.t + p.margen_nota_s:
                    continue
                # Posición al llegar y al irse: mediana de los 5 primeros y 5 últimos puntos
                extremos = []
                for trozo in (xy[a:min(b, a + 4) + 1], xy[max(a, b - 4):b + 1]):
                    centro = np.median(trozo, axis=0)
                    extremos.append(min(((float(np.hypot(*(centro - q[1]))), sid) for sid, q in paradas.items()),
                                        default=(math.inf, "")))
                d_par = min(e[0] for e in extremos)
                if d_par > p.radio_parada_m:
                    continue
                clave = (max(0.0, t[a] - n.t, n.t - t[b]), d_par)
                if mejor is None or clave < mejor[0]:
                    mejor = (clave, a, b, extremos)
            if mejor is not None:
                _, a, b, extremos = mejor
                ends = [(sid, paradas[sid][0]) if d <= p.radio_parada_m else None for d, sid in extremos]
                lineas = sorted(set().union(*(paradas[e[0]][2] for e in ends if e)))
                corte = Corte(n, float(t[a]), float(t[b]), ends[0], ends[1], lineas)
        salida.append(corte)
    return salida


def tramos_por_cortes(puntos: list[PuntoGps], cortes: list[Corte]) -> list[list[PuntoGps]]:
    """Trozos del trayecto entre cortes; la detención del corte va en los 2 trozos que separa.

    Así el de antes conserva la llegada a la parada de bajada y el de después la espera en
    la de subida. 2 notas en la misma detención (bajo de una y subo a otra en la misma
    parada) dan un solo corte.

    Parámetros:
        puntos: trayecto entero.
        cortes: cortes (en cualquier orden).
    """
    limites = [(-math.inf, -math.inf)] + sorted({(c.ini, c.fin) for c in cortes}) + [(math.inf, math.inf)]
    return [[q for q in puntos if a[0] <= q.t <= b[1]] for a, b in zip(limites, limites[1:])]


def lineas_del_nombre(nombre: str) -> set[str]:
    """Líneas que dice el nombre de un .gpx ("20260101-120000 - línea 91 cabecera.gpx" -> {"91"}).

    Cuenta cada número de 1 a 3 cifras de la parte descriptiva (sin la fecha y la hora del
    principio); con una letra mayúscula pegada delante, con ella ("L2", no "2"). Vacío si no dice ninguna.

    Parámetros:
        nombre: nombre del fichero.
    """
    desc = re.sub(r"^\d{8}-\d{6}\s*-?\s*", "", Path(nombre).stem)
    lineas = set(re.findall(r"(?<![\dA-Z])(\d{1,3})(?!\d)", desc))
    lineas |= set(re.findall(r"(?<![A-Za-z0-9])([A-Z]\d{1,3})(?!\d)", desc))
    return lineas


def _es_de(linea: str, lineas: set[str]) -> bool:
    """True si la línea (nombre del feed: "24", "L2") es una de las que dice el nombre.

    Las de un operador adicional valen también sin su prefijo.

    Parámetros:
        linea: nombre de la línea del patrón.
        lineas: resultado de lineas_del_nombre.
    """
    return linea in lineas or any(linea.startswith(o.prefijo) and linea[len(o.prefijo):] in lineas for o in operadores.adicionales())


def _elegir(analisis: list[Resultado]) -> Resultado:
    """El análisis que más metros cubre; si varios cubren lo mismo (±150 m: un tramo compartido),
    el viaje que mejor cuadra con la hora. Anota las otras líneas empatadas.

    Parámetros:
        analisis: candidatos (no vacío, todos con viaje y desfase).
    """
    maximo = max(r.avance_m for r in analisis)
    empatados = sorted((r for r in analisis if r.avance_m >= maximo - 150), key=lambda r: abs(r.desfase_feed_s))
    mejor = empatados[0]
    mejor.alternativas = sorted({f"{r.patron.linea} hacia {r.patron.destino}" for r in empatados[1:]
                                 if r.patron.linea != mejor.patron.linea})
    return mejor


def analizar(puntos: list[PuntoGps], patrones: list[Patron], p: Parametros, lineas: set[str] | None = None) -> Resultado:
    """Elige el patrón y el viaje que mejor explican el trayecto y devuelve su análisis.

    Parámetros:
        puntos: trayecto.
        patrones: candidatos (con los viajes del día).
        p: parámetros.
        lineas: líneas que dice el nombre del .gpx (lineas_del_nombre); si hay, solo se asigna
            una de ellas y, si otra encaja mejor, se avisa.
    """
    lat0 = puntos[0].lat
    t = np.array([q.t for q in puntos])
    xy = _a_metros(np.array([q.lat for q in puntos]), np.array([q.lon for q in puntos]), lat0)
    v = _velocidades(t, xy, [q.v for q in puntos])
    muestra = xy[v >= p.v_guagua_ms][::3]
    if not len(muestra):
        return Resultado(None, None, [], [], aviso="no hay tramos a velocidad de guagua")
    # Criba rápida: proporción de puntos en marcha cerca de cada trazado
    candidatos = []
    for pt in patrones:
        tz = Trazado(pt.shape, lat0)
        d, _ = _distancias(muestra, tz.a, tz.b)
        cerca = float((d.min(1) <= p.dist_recorrido_m).mean())
        if cerca > 0.3:
            candidatos.append((cerca, pt))
    candidatos.sort(key=lambda x: -x[0])
    analisis = []
    # Las 40 primeras y, aunque queden más abajo, las que dice el nombre
    for _, pt in candidatos[:40] + [c for c in candidatos[40:] if lineas and _es_de(c[1].linea, lineas)]:
        r = analizar_patron(pt, puntos, p)
        if r is not None and r.viaje is not None:
            analisis.append(r)
    # Un recorrido que coincide en calles pero cuyo viaje más cercano va a horas de distancia (p. ej.
    # una nocturna sobre una línea de día) no es el que se cogió, aunque cubra más metros
    analisis = [r for r in analisis if r.desfase_feed_s is not None and abs(r.desfase_feed_s) <= p.max_desfase_s]
    if not analisis:
        return Resultado(None, None, [], [], aviso="ningún recorrido del feed encaja con el trayecto")
    mejor = _elegir(analisis)
    if not lineas or _es_de(mejor.patron.linea, lineas):
        return mejor
    # El nombre dice otra línea: se asigna la del nombre (si encaja) y se avisa de la que encaja mejor
    dichas = ", ".join(sorted(lineas))
    otra = (f"la {mejor.patron.linea} hacia {mejor.patron.destino} (desfase {mejor.desfase_feed_s:+.0f} s, "
            f"{mejor.avance_m:.0f} m)")
    propios = [r for r in analisis if _es_de(r.patron.linea, lineas)]
    if not propios:
        return Resultado(None, None, [], [], aviso=f"el nombre dice la {dichas}, pero ningún recorrido suyo encaja; "
                                                   f"el que mejor encaja es {otra}: sin asignar")
    elegido = _elegir([*propios])
    elegido.aviso = "; ".join(filter(None, [elegido.aviso, f"encaja mejor {otra} que la {elegido.patron.linea} del nombre (desfase "
                     f"{elegido.desfase_feed_s:+.0f} s, {elegido.avance_m:.0f} m): revísalo"]))
    return elegido


# ------------------------------------------------------------------ datos del feed


def cargar_patrones(config: dict[str, Any], dia: date, p: Parametros):
    """Patrones de la red unificada con los viajes activos ese día (con horas B2 en Municipales) y los
    del día anterior que acaban pasada la medianoche, con sus horas contadas desde las 00:00 de `dia`
    (negativas las de antes de medianoche).

    Parámetros:
        config: configuración cargada.
        dia: fecha del trayecto.
        p: parámetros.
    """
    from pipeline.exportar_trazos import leer_shapes
    from pipeline.raptor_ref.planificador import cargar_red_desde_config, nombre_linea
    from pipeline.trazados import distancias_en_shape

    red = cargar_red_desde_config(config)
    uni = ruta_proyecto(config["rutas"]["gtfs"]) / "unificado"
    shapes = leer_shapes(uni / "shapes.txt")
    with open(uni / "trips.txt", encoding="utf-8-sig", newline="") as f:
        shape_de = {r["trip_id"]: r.get("shape_id") or "" for r in csv.DictReader(f)}
    # (servicios activos, segundos que se restan) de ese día y del anterior
    dias = [(red.calendario.servicios_activos(dia), 0), (red.calendario.servicios_activos(dia - timedelta(days=1)), 86400)]
    max_d = config["osm"]["trazados"]["dist_parada_shape_max_m"]
    patrones: dict[tuple[int, str], Patron] = {}
    for r in range(len(red.ruta_linea)):
        n = red.ruta_n_paradas[r]
        paradas = [red.parada_de_ruta(r, q) for q in range(n)]
        for vj in range(red.ruta_viajes_ini[r], red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]):
            restas = [resta for activos, resta in dias if activos[red.viaje_servicio[vj]] and red.llegada(vj, n - 1) > resta]
            if not restas:
                continue
            sid = shape_de.get(red.viaje_ids[vj], "")
            if sid not in shapes or len(shapes[sid][0]) < 2:
                continue
            clave = (r, sid)
            if clave not in patrones:
                puntos = shapes[sid][0]
                pos = distancias_en_shape(puntos, [(red.stop_lat[x], red.stop_lon[x]) for x in paradas], max_d)
                patrones[clave] = Patron(nombre_linea(red, red.ruta_linea[r]), red.viaje_destino[vj], puntos,
                                         [(red.stop_ids[x], red.stop_nombres[x], pos[q]) for q, x in enumerate(paradas)])
            pt = patrones[clave]
            horas = [red.salida(vj, q) for q in range(n)]
            b2 = None
            pos = [x[2] for x in pt.paradas]
            if red.linea_operador[red.ruta_linea[r]] == "municipales" and all(x is not None for x in pos):
                b2 = horas_b2(pos, red.salida(vj, 0), red.llegada(vj, n - 1), p.b2_velocidad_kmh, p.b2_segundos_parada)
            for resta in restas:
                pt.viajes.append(Viaje(red.viaje_ids[vj], [h - resta for h in horas], [h - resta for h in b2] if b2 else None))
    return list(patrones.values())


# ------------------------------------------------------------------ salida


def hms(seg: float | None) -> str:
    """Segundos -> "HH:MM:SS" ("" si no hay dato; "-HH:MM:SS" si es de antes de las 00:00).

    Parámetros:
        seg: segundos desde las 00:00.
    """
    if seg is None:
        return ""
    s = round(seg)
    if s < 0:
        return f"-{hms(-s)}"
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def filas_csv(archivo: str, dia: date, r: Resultado, tramo: int = 1) -> tuple[list[dict], list[dict]]:
    """Filas de gps_paradas.csv y gps_detenciones.csv de un trayecto (sin coordenadas).

    Parámetros:
        archivo: nombre del .gpx.
        dia: fecha.
        r: análisis.
        tramo: número del trozo del .gpx (1 si no se ha cortado por notas).
    """
    if r.patron is None or r.viaje is None:
        return [], []
    pt, vj = r.patron, r.viaje
    paradas = []
    for f in r.filas:
        feed = vj.horas[f.pos]
        b2 = vj.b2[f.pos] if vj.b2 else None
        h = f.hora
        espera = f.salida - f.llegada if f.salida is not None and f.llegada is not None else None
        paradas.append({
            "archivo": archivo, "tramo": tramo, "fecha": dia.isoformat(), "linea": pt.linea, "viaje": vj.id, "destino": pt.destino,
            "pos": f.pos + 1, "n_paradas": len(pt.paradas), "stop_id": f.stop_id, "parada": f.nombre, "papel": f.papel,
            "paro": f.paro, "llegada_real": hms(f.llegada), "salida_real": hms(f.salida), "hora_real": hms(h),
            "espera_s": "" if espera is None else round(espera), "hora_feed": hms(feed), "hora_b2": hms(b2),
            "dif_feed_s": "" if h is None else round(h - feed), "dif_b2_s": "" if h is None or b2 is None else round(h - b2),
            "fiable": int(f.fiable), "nota": f.nota})
    pos = [x[2] for x in pt.paradas]
    dets = []
    for d, q in r.detenciones:
        siguiente = next((k for k in range(q + 1, len(pos)) if pos[k] is not None), None)
        dets.append({"archivo": archivo, "tramo": tramo, "fecha": dia.isoformat(), "linea": pt.linea, "viaje": vj.id,
                     "inicio": hms(d.ini), "fin": hms(d.fin), "segundos": round(d.fin - d.ini),
                     "despues_de": pt.paradas[q][1], "metros_despues": round(d.s - pos[q]),
                     "antes_de": pt.paradas[siguiente][1] if siguiente is not None else ""})
    return paradas, dets


def _reescribir(ruta: Path, columnas: list[str], quitar: set[str], nuevas: list[dict]) -> None:
    """Añade filas a un CSV acumulado, quitando antes las de los archivos que se rehacen.

    Parámetros:
        ruta: CSV.
        columnas: cabecera.
        quitar: archivos cuyas filas se sustituyen.
        nuevas: filas nuevas.
    """
    viejas = []
    if ruta.exists():
        with open(ruta, encoding="utf-8-sig", newline="") as f:
            viejas = [x for x in csv.DictReader(f) if x["archivo"] not in quitar]
    for x in viejas:
        x.setdefault("tramo", "1")   # CSV de antes de cortar por notas
    with open(ruta, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, columnas, extrasaction="ignore")
        w.writeheader()
        w.writerows(viejas + nuevas)


def resumen(r: Resultado) -> list[str]:
    """Líneas de texto con el resumen de un trayecto (para la consola).

    Parámetros:
        r: análisis.
    """
    if r.patron is None:
        return [f"  sin resultado: {r.aviso}"]
    vj = r.viaje
    out = [f"  línea {r.patron.linea} hacia {r.patron.destino}, viaje {vj.id} "
           f"(cabecera {hms(vj.horas[0])}), desfase mediano con el feed {r.desfase_feed_s:+.0f} s"]
    if r.alternativas:
        out.append("  también encaja (mismo tramo): " + ", ".join(r.alternativas))
    if r.otro_viaje:
        o, d = r.otro_viaje
        out.append(f"  2.º viaje posible: {o.id} (cabecera {hms(o.horas[0])}), desfase mediano {d:+.0f} s")
    if r.aviso:
        out.append(f"  aviso: {r.aviso}")
    for nombre, idx in (("feed", None), ("B2", "b2")):
        if idx and not vj.b2:
            continue
        modelo = vj.horas if idx is None else vj.b2
        e = [f.hora - modelo[f.pos] for f in r.filas if f.hora is not None and f.fiable]
        if len(e) >= 2:
            m = statistics.median(e)
            out.append(f"  {nombre}: error medio {statistics.mean(map(abs, e)):.0f} s, máximo {max(map(abs, e)):.0f} s; "
                       f"quitando un desfase constante de {m:+.0f} s: medio {statistics.mean(abs(x - m) for x in e):.0f} s, "
                       f"máximo {max(abs(x - m) for x in e):.0f} s ({len(e)} paradas fiables)")
    out.append(f"  {sum(f.paro == 'si' for f in r.filas)} paradas con detención, {sum(f.paro == 'no' for f in r.filas)} sin parar, "
               f"{sum(not f.fiable for f in r.filas)} no fiables, {len(r.detenciones)} detenciones fuera de parada")
    return out


def informe_cortes(cortes: list[Corte], unicos: list[tuple[float, float]],
                   resultados: list[Resultado | None]) -> list[str]:
    """Líneas de texto con cada nota y su corte real: bajada del tramo de antes y subida del de después.

    La parada del corte sale del análisis de cada tramo (su parada de bajada o de subida),
    no de la detención: 2 líneas pueden tener paradas distintas en el mismo poste.

    Parámetros:
        cortes: cortes de las notas.
        unicos: intervalos (ini, fin) distintos de los cortes, en orden (el trozo j va entre el j-1 y el j).
        resultados: análisis de cada trozo (None si no va en guagua).
    """
    out = []
    for c in cortes:
        if not (c.parada_ini or c.parada_fin):
            out.append(f"  nota «{c.nota.texto}» a las {hms(c.nota.t)}: sin detención en parada a ±2 min, "
                       "se corta a la hora de la nota")
            continue
        j = unicos.index((c.ini, c.fin))
        antes = next((r for r in reversed(resultados[:j + 1]) if r is not None), None)
        despues = next((r for r in resultados[j + 1:] if r is not None), None)
        partes = [f"detención de {hms(c.ini)} a {hms(c.fin)}"]
        if antes is not None and antes.filas and antes.filas[-1].papel == "bajada":
            b = antes.filas[-1]
            partes.append(f"bajada de la {antes.patron.linea} en {b.stop_id} {b.nombre} a las {hms(b.hora)}")
        if despues is not None and despues.filas and despues.filas[0].papel == "subida":
            s = despues.filas[0]
            partes.append(f"subida a la {despues.patron.linea} en {s.stop_id} {s.nombre} a las {hms(s.hora)}")
        if len(partes) == 1:
            partes.append(f"cerca de {_txt_parada(c.parada_ini)} / {_txt_parada(c.parada_fin)}")
        out.append(f"  nota «{c.nota.texto}» a las {hms(c.nota.t)}: " + "; ".join(partes))
    return out


def _txt_parada(par: tuple[str, str] | None) -> str:
    """Texto de una parada de un corte ("stop_id nombre" o "fuera de parada").

    Parámetros:
        par: (stop_id, nombre) o None.
    """
    return f"{par[0]} {par[1]}" if par else "fuera de parada"


def archivos_pendientes(carpeta: Path, estado: dict[str, str]) -> list[tuple[Path, str]]:
    """.gpx de la carpeta que no se han procesado o que han cambiado desde entonces.

    Parámetros:
        carpeta: carpeta de los trayectos.
        estado: nombre -> SHA-256 de los ya procesados.
    Devuelve:
        [(fichero, SHA-256)], por nombre.
    """
    pendientes = []
    for f in sorted(carpeta.glob("*.gpx")):
        h = hashlib.sha256(f.read_bytes()).hexdigest()
        if estado.get(f.name) != h:
            pendientes.append((f, h))
    return pendientes


def main() -> int:
    """Procesa los .gpx nuevos o cambiados de [gps] carpeta y acumula los resultados."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--rehacer", action="store_true", help="vuelve a procesar todos los .gpx")
    a = ap.parse_args()
    config = cargar_config()
    p = Parametros.de_config(config)
    g = config.get("gps", {})
    carpeta = ruta_proyecto(g.get("carpeta", "movil_gps"))
    salida = ruta_proyecto(g.get("salida", "datos/logs"))
    salida.mkdir(parents=True, exist_ok=True)
    estado_ruta = salida / "gps_procesados.json"
    estado = json.loads(estado_ruta.read_text(encoding="utf-8")) if estado_ruta.exists() and not a.rehacer else {}
    pendientes = archivos_pendientes(carpeta, estado)
    if not pendientes:
        print(f"Nada nuevo en {carpeta.name}/ ({len(estado)} trayectos ya procesados).")
        return 0
    por_dia: dict[date, list] = {}
    nuevas, nuevas_det = [], []
    for f, h in pendientes:
        dia, puntos = leer_gpx(f)
        if dia not in por_dia:
            por_dia[dia] = cargar_patrones(config, dia, p)
        lineas = lineas_del_nombre(f.name)
        print(f"{f.name} ({dia.isoformat()})" + (f", líneas del nombre: {', '.join(sorted(lineas))}:" if lineas else ":"))
        cortes = cortes_por_notas(puntos, leer_notas(f, dia), por_dia[dia], p)
        unicos = sorted({(c.ini, c.fin) for c in cortes})
        resultados: list[Resultado | None] = []      # uno por trozo; None si no va en guagua
        k = 0
        for trozo in tramos_por_cortes(puntos, cortes):
            r = analizar(trozo, por_dia[dia], p, lineas) if len(trozo) >= 2 or not cortes else None
            if cortes and (r is None or r.patron is None):
                if r is not None and r.aviso.startswith("el nombre dice"):
                    print(f" tramo sin asignar ({hms(trozo[0].t)}-{hms(trozo[-1].t)}): {r.aviso}")
                resultados.append(None)       # trozo andando o esperando entre 2 notas
                continue
            resultados.append(r)
            k += 1
            if cortes:
                print(f" tramo {k} ({hms(trozo[0].t)}-{hms(trozo[-1].t)}):")
            for linea in resumen(r):
                print(linea)
            fp, fd = filas_csv(f.name, dia, r, k)
            nuevas += fp
            nuevas_det += fd
        for linea in informe_cortes(cortes, unicos, resultados):
            print(linea)
        estado[f.name] = h
    hechos = {f.name for f, _ in pendientes}
    _reescribir(salida / "gps_paradas.csv", COLUMNAS, hechos, nuevas)
    _reescribir(salida / "gps_detenciones.csv", COLUMNAS_DET, hechos, nuevas_det)
    estado_ruta.write_text(json.dumps(estado, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Guardado en {salida}: gps_paradas.csv, gps_detenciones.csv")
    return 0


if __name__ == "__main__":
    sys.exit(main())
