"""Análisis de trayectos GPS (pipeline/analizar_gps.py) con trayectos sintéticos.

Nunca con los trayectos reales del usuario (movil_gps/): son datos personales.

Calle recta de 4 km hacia el este con 7 paradas (S0..S6, cada 600 m) y 3 viajes del feed
(cabecera 08:00, 08:15 y 08:30; 2 min entre paradas). El trayecto: andando hasta S1, espera,
guagua de las 08:15 que para en S2, un semáforo a 1.500 m, pasa S3 sin parar, para en S4,
pasa S5 durante un hueco de señal y se baja en S6.
"""

from __future__ import annotations

import csv
import math
from datetime import date
from pathlib import Path

import numpy as np
import pytest

from pipeline.analizar_gps import (
    COLUMNAS, Nota, Parametros, Patron, PuntoGps, Trazado, Viaje, _a_metros, _reescribir, analizar, archivos_pendientes,
    cargar_patrones, cortes_por_notas, filas_csv, hms, horas_b2, informe_cortes, leer_gpx, leer_notas, lineas_del_nombre, tramos_por_cortes,
)
from pipeline.casos_referencia import OTRO
from pipeline.config import cargar_config
from pipeline.raptor_ref.datos import cargar_red

LAT0, LON0 = 28.10, -15.43
K_LON = 111320.0 * math.cos(math.radians(LAT0))
H8 = 8 * 3600


def ll(x: float, y: float = 0.0) -> tuple[float, float]:
    """(lat, lon) de un punto a x metros al este e y al norte del origen.

    Parámetros:
        x, y: metros.
    """
    return LAT0 + y / 110574.0, LON0 + x / K_LON


PARADAS_X = [0, 600, 1200, 1800, 2400, 3000, 3600]


def patron_recto(linea: str = "1", inverso: bool = False) -> Patron:
    """Patrón por la calle recta (o en sentido contrario) con 3 viajes.

    Parámetros:
        linea: nombre de la línea.
        inverso: si va de este a oeste.
    """
    xs = list(range(0, 4001, 100))
    paradas = [(f"S{i}", f"Parada {i}", float(x)) for i, x in enumerate(PARADAS_X)]
    if inverso:
        xs = xs[::-1]
        paradas = [(f"S{i}", f"Parada {i}", float(4000 - x)) for i, x in reversed(list(enumerate(PARADAS_X)))]
    viajes = [Viaje(f"V{c}", [H8 + c * 60 + 120 * k for k in range(7)]) for c in (0, 15, 30)]
    return Patron(linea, "Este" if not inverso else "Oeste", [ll(x) for x in xs], paradas, viajes)


def patron_que_gira() -> Patron:
    """Otra línea: comparte los primeros 1.800 m y luego gira al norte."""
    shape = [ll(x) for x in range(0, 1801, 100)] + [ll(1800, y) for y in range(100, 2001, 100)]
    paradas = [("S0", "Parada 0", 0.0), ("S1", "Parada 1", 600.0), ("S2", "Parada 2", 1200.0),
               ("S3", "Parada 3", 1800.0), ("N1", "Norte 1", 2400.0), ("N2", "Norte 2", 3000.0)]
    return Patron("2", "Norte", shape, paradas, [Viaje(f"W{c}", [H8 + c * 60 + 120 * k for k in range(6)]) for c in (0, 15, 30)])


def trayecto(cortar_al_final: bool = False, parar_antes_m: float | None = None) -> tuple[list[PuntoGps], dict[str, float]]:
    """Trayecto sintético (1 punto por segundo) y las horas que deben salir.

    Parámetros:
        cortar_al_final: si se pierde la señal en marcha entre S4 y S5.
        parar_antes_m: si se da, la guagua se para a esos metros antes de S6 y la grabación
            acaba 2 s después, con la guagua aún parada.
    """
    pts: list[PuntoGps] = []
    t = H8 + 13 * 60.0
    esperado = {}

    def punto(x: float, y: float, v: float) -> None:
        """Añade un punto en la hora actual."""
        la, lo = ll(x, y)
        pts.append(PuntoGps(t, la, lo, v))

    # Andando desde 200 m al norte hasta S1 (fuera del recorrido casi todo el rato)
    for y in range(200, 0, -2):
        punto(600, y, 1.3)
        t += 1.5
    while t < H8 + 17 * 60:                       # esperando en S1 hasta las 08:17:00
        punto(600 + (t % 3) - 1, 2, 0.1)
        t += 1
    esperado["S1_salida"] = t - 1
    x = 600.0

    def marcha(hasta: float, v: float = 8.0) -> None:
        """Avanza a velocidad v hasta x = hasta."""
        nonlocal x, t
        while x < hasta:
            x = min(hasta, x + v)
            t += 1
            punto(x, 0, v)

    def parada(segundos: int) -> None:
        """Parado en el sitio."""
        nonlocal t
        for _ in range(segundos):
            t += 1
            punto(x, 0, 0.0)

    marcha(1200)
    esperado["S2_llegada"] = t
    parada(20)
    esperado["S2_salida"] = t
    marcha(1500)
    esperado["semaforo"] = t
    parada(30)
    marcha(1800)
    esperado["S3_paso"] = t
    marcha(2400)
    esperado["S4_llegada"] = t
    parada(15)
    marcha(2952)
    if cortar_al_final:
        return pts, esperado
    hueco_ini = t
    marcha(3048)
    esperado["S5_paso"] = hueco_ini + 6
    pts = [q for q in pts if not (hueco_ini < q.t < hueco_ini + 12)]   # 11 s sin señal al pasar S5
    if parar_antes_m is not None:
        marcha(3600 - parar_antes_m)
        esperado["S6_parado"] = t + 1          # primer punto ya parado
        parada(2)                              # menos que min_parado_s: no es una detención
        return pts, esperado
    marcha(3600)
    esperado["S6_llegada"] = t
    parada(10)
    for y in range(2, 200, 2):                    # se baja y se va andando
        t += 1.5
        punto(3600, y, 1.3)
    return pts, esperado


P = Parametros()


def fila(r, sid):
    """Fila de una parada en el resultado (o None)."""
    return next((f for f in r.filas if f.stop_id == sid), None)


def test_identifica_linea_viaje_y_horas():
    pts, e = trayecto()
    r = analizar(pts, [patron_recto("1", inverso=True), patron_que_gira(), patron_recto("1")], P)
    assert r.patron.linea == "1" and r.patron.destino == "Este"
    assert r.viaje.id == "V15"
    assert [f.stop_id for f in r.filas] == ["S1", "S2", "S3", "S4", "S5", "S6"]   # nada de S0 (andando)
    s1, s2, s3, s4, s5, s6 = (fila(r, f"S{i}") for i in range(1, 7))
    assert s1.papel == "subida" and s1.llegada is None and abs(s1.salida - e["S1_salida"]) <= 2
    assert s2.paro == "si" and abs(s2.llegada - e["S2_llegada"]) <= 2 and abs(s2.salida - e["S2_salida"]) <= 2
    assert s3.paro == "no" and abs(s3.hora - e["S3_paso"]) <= 2 and s3.fiable
    assert s4.paro == "si" and abs(s4.llegada - e["S4_llegada"]) <= 2
    assert not s5.fiable and "hueco" in s5.nota
    assert s6.papel == "bajada" and abs(s6.llegada - e["S6_llegada"]) <= 2 and s6.salida is None
    # El semáforo, como detención fuera de parada, después de S2
    assert len(r.detenciones) == 1
    d, previa = r.detenciones[0]
    assert abs(d.ini - e["semaforo"]) <= 2 and 27 <= d.fin - d.ini <= 31 and r.patron.paradas[previa][0] == "S2"


def test_senal_perdida_en_marcha():
    pts, _ = trayecto(cortar_al_final=True)
    r = analizar(pts, [patron_recto("1")], P)
    assert r.viaje.id == "V15" and "señal" in r.aviso
    ultima = r.filas[-1]
    assert ultima.papel == "bajada" and ultima.hora is None and not ultima.fiable


@pytest.mark.parametrize("metros,con_hora", [(8, True), (19, True), (30, False)])
def test_grabacion_acaba_parada_junto_a_la_bajada(metros, con_hora):
    pts, e = trayecto(parar_antes_m=metros)
    r = analizar(pts, [patron_recto("1")], P)
    s6 = r.filas[-1]
    assert s6.stop_id == "S6" and s6.papel == "bajada" and not r.aviso
    if con_hora:
        # La hora del primer punto parado, no la del último de la grabación, y fiable
        assert s6.llegada == e["S6_parado"] and s6.paro == "si" and s6.fiable and pts[-1].t > s6.llegada
    else:
        assert s6.hora is None and not s6.fiable


def test_sin_tramo_en_guagua():
    pts = [PuntoGps(H8 + i, *ll(600, 200 - i), 1.3) for i in range(100)]
    r = analizar(pts, [patron_recto("1")], P)
    assert r.patron is None and r.aviso


def test_horas_b2():
    # Tramos iguales: reparto a partes iguales
    assert horas_b2([0, 1000, 2000], 0, 600, 20.5, 27) == pytest.approx([0, 300, 600])
    # Un tramo largo se lleva más tiempo, y los extremos son los del feed
    h = horas_b2([0, 200, 2200], 100, 700, 20.5, 27)
    assert h[0] == 100 and h[-1] == pytest.approx(700) and (h[1] - h[0]) < (h[2] - h[1])
    pesos = [200 / (20.5 / 3.6) + 27, 2000 / (20.5 / 3.6) + 27]
    assert h[1] == pytest.approx(100 + 600 * pesos[0] / sum(pesos))


def test_csv_sin_coordenadas_y_con_diferencias():
    pts, _ = trayecto()
    r = analizar(pts, [patron_recto("1")], P)
    r.viaje.b2 = [float(h) for h in r.viaje.horas]
    paradas, dets = filas_csv("x.gpx", date(2026, 12, 3), r)
    assert list(paradas[0]) == COLUMNAS and len(paradas) == 6 and len(dets) == 1
    texto = " ".join(str(v) for f in paradas + dets for v in f.values())
    assert f"{LAT0:.2f}" not in texto and "15.4" not in texto and "lat" not in " ".join(COLUMNAS)
    s2 = next(f for f in paradas if f["stop_id"] == "S2")
    assert s2["hora_feed"] == "08:19:00" and s2["dif_feed_s"] == s2["dif_b2_s"]


GPX = """<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.0" xmlns="http://www.topografix.com/GPX/1/0"><trk><trkseg>
<trkpt lat="28.1" lon="-15.43"><time>{fecha}T08:00:05Z</time><speed>1.5</speed></trkpt>
<trkpt lat="28.1" lon="-15.43"><time>{fecha}T08:00:00Z</time></trkpt>
</trkseg></trk></gpx>"""


@pytest.mark.parametrize("fecha, hora_local", [("2026-12-03", 8 * 3600), ("2027-07-01", 9 * 3600)])
def test_leer_gpx_hora_de_canarias(tmp_path, fecha, hora_local):
    """UTC -> hora de Canarias (igual en invierno, +1 h en verano), puntos ordenados."""
    f = tmp_path / "t.gpx"
    f.write_text(GPX.format(fecha=fecha), encoding="utf-8")
    dia, pts = leer_gpx(f)
    assert dia == date.fromisoformat(fecha)
    assert [p.t for p in pts] == [hora_local, hora_local + 5]
    assert pts[0].v is None and pts[1].v == 1.5


def test_solo_se_procesan_los_nuevos_o_cambiados(tmp_path):
    (tmp_path / "a.gpx").write_text("a", encoding="utf-8")
    (tmp_path / "b.gpx").write_text("b", encoding="utf-8")
    (tmp_path / "a.kml").write_text("k", encoding="utf-8")
    todos = archivos_pendientes(tmp_path, {})
    assert [f.name for f, _ in todos] == ["a.gpx", "b.gpx"]
    estado = {f.name: h for f, h in todos}
    assert archivos_pendientes(tmp_path, estado) == []
    (tmp_path / "b.gpx").write_text("b2", encoding="utf-8")
    assert [f.name for f, _ in archivos_pendientes(tmp_path, estado)] == ["b.gpx"]


# ------------------------------------------------------------------ cortes por notas


def patron_norte() -> Patron:
    """Línea 3: sale de un poste pegado a S3 (otro stop_id, T0) hacia el norte, 3 paradas cada 600 m."""
    shape = [ll(1800, y) for y in range(0, 2001, 100)]
    paradas = [("T0", "Poste de S3", 0.0), ("T1", "Norte 1", 600.0), ("T2", "Norte 2", 1200.0)]
    return Patron("3", "Norte", shape, paradas, [Viaje(f"N{c}", [H8 + c * 60 + 120 * k for k in range(3)]) for c in (25, 40)])


def trayecto_con_trasbordo() -> list[PuntoGps]:
    """Espera en S1, línea 1 hasta S3 (llega 08:19:30), espera hasta las 08:25 y línea 3 hasta T2."""
    pts: list[PuntoGps] = []
    t = H8 + 16 * 60.0
    while t < H8 + 17 * 60:
        pts.append(PuntoGps(t, *ll(600), 0.0))
        t += 1
    x = 600.0
    while x < 1800:
        x += 8
        pts.append(PuntoGps(t, *ll(x), 8.0))
        t += 1
    while t < H8 + 25 * 60:                       # se baja en S3 y espera la 3 en el mismo poste
        pts.append(PuntoGps(t, *ll(1800), 0.0))
        t += 1
    y = 0.0
    while y < 1200:
        y += 8
        pts.append(PuntoGps(t, *ll(1800, y), 8.0))
        t += 1
    for _ in range(20):
        pts.append(PuntoGps(t, *ll(1800, 1200), 0.0))
        t += 1
    return pts


def test_cortes_por_notas_en_la_detencion_de_la_parada():
    """La nota de bajar va 30 s antes y 240 m atrás; la de subir, 10 s antes de arrancar: mismo corte."""
    pts = trayecto_con_trasbordo()
    pats = [patron_recto("1"), patron_norte()]
    notas = [Nota(H8 + 19 * 60, "bajo de la 1", *ll(1560)), Nota(H8 + 24 * 60 + 50, "subo a la 3", *ll(1800, 5))]
    cortes = cortes_por_notas(pts, notas, pats, P)
    assert len(cortes) == 2
    for c in cortes:
        assert abs(c.ini - (H8 + 19 * 60 + 30)) <= 2 and abs(c.fin - (H8 + 25 * 60)) <= 2
        assert c.parada_ini[0] in ("S3", "T0") and c.parada_fin[0] in ("S3", "T0")
    trozos = tramos_por_cortes(pts, cortes)
    assert len(trozos) == 2                       # 2 notas en la misma detención: 1 solo corte
    r1, r3 = (analizar(tr, pats, P) for tr in trozos)
    assert r1.patron.linea == "1" and r1.filas[-1].stop_id == "S3" and r1.filas[-1].papel == "bajada"
    assert abs(r1.filas[-1].llegada - (H8 + 19 * 60 + 30)) <= 2 and not r1.aviso
    assert r3.patron.linea == "3" and r3.viaje.id == "N25" and r3.filas[0].stop_id == "T0"
    assert abs(r3.filas[0].salida - (H8 + 25 * 60)) <= 2
    texto = informe_cortes(cortes, sorted({(c.ini, c.fin) for c in cortes}), [r1, r3])
    assert "bajada de la 1 en S3" in texto[0] and "subida a la 3 en T0" in texto[0]
    assert "28." not in " ".join(texto)          # sin coordenadas


def test_nota_sin_detencion_cerca_corta_a_su_hora():
    """Una nota en plena marcha, sin parar en ninguna parada a ±2 min: se corta a la hora de la nota."""
    pts = trayecto_con_trasbordo()
    nota = Nota(H8 + 25 * 60 + 75, "voy por aquí", *ll(1800, 600))
    # Con 30 s de margen no llega a la espera en S3 (acaba a las 08:25:00) ni a la llegada a T2 (08:27:30)
    c = cortes_por_notas(pts, [nota], [patron_norte()], Parametros(margen_nota_s=30))[0]
    assert c.parada_ini is None and c.parada_fin is None and c.ini == c.fin == nota.t
    assert "sin detención" in informe_cortes([c], [(c.ini, c.fin)], [None, None])[0]


def test_sin_notas_un_solo_trozo():
    pts = trayecto_con_trasbordo()
    assert cortes_por_notas(pts, [], [patron_recto("1")], P) == []
    assert tramos_por_cortes(pts, []) == [pts]


def test_leer_notas(tmp_path):
    f = tmp_path / "t.gpx"
    f.write_text(GPX.format(fecha="2026-12-03").replace(
        "<trk>", '<wpt lat="28.1" lon="-15.43"><time>2026-12-03T08:00:03Z</time><name>bajo de la 1</name></wpt><trk>'),
        encoding="utf-8")
    dia, _ = leer_gpx(f)
    notas = leer_notas(f, dia)
    assert [(n.t, n.texto) for n in notas] == [(H8 + 3, "bajo de la 1")]


@pytest.mark.parametrize("nombre, lineas", [
    ("20260101-120000 - línea 91 cabecera.gpx", {"91"}),
    ("20260101-120000 - línea35vuelta.gpx", {"35"}),
    ("20260101-120000 - línea 45 + 11.gpx", {"45", "11"}),
    ("20260101-120000 - 48-apagado-tarde-caminando.gpx", {"48"}),
    ("20260101-120000 - L2 noche.gpx", {"L2"}),
    ("20260101-120000 - ida al trabajo.gpx", set()),
])
def test_lineas_del_nombre(nombre, lineas):
    assert lineas_del_nombre(nombre) == lineas


def _misma_calle_otra_hora() -> Patron:
    """Línea X7, de un operador adicional de prefijo X, por la misma calle, con los viajes 2 min más tarde que la 1."""
    pt = patron_recto("X7")
    pt.viajes = [Viaje(f"X{c}", [H8 + c * 60 + 120 + 120 * k for k in range(7)]) for c in (0, 15, 30)]
    return pt


def test_nombre_con_la_linea_que_mejor_encaja():
    pts, _ = trayecto()
    r = analizar(pts, [patron_recto("1"), _misma_calle_otra_hora()], P, {"1"})
    assert r.patron.linea == "1" and r.viaje.id == "V15" and "encaja mejor" not in r.aviso


def test_nombre_con_otra_linea_asigna_la_del_nombre_y_avisa(monkeypatch):
    monkeypatch.setattr("pipeline.operadores.adicionales", lambda: (OTRO,))
    pts, _ = trayecto()
    # Sin nombre decide la hora: la 1 (desfase ~0 s); el nombre dice la 7 (X7, ~-120 s)
    assert analizar(pts, [patron_recto("1"), _misma_calle_otra_hora()], P).patron.linea == "1"
    r = analizar(pts, [patron_recto("1"), _misma_calle_otra_hora()], P, {"7"})
    assert r.patron.linea == "X7"
    assert "encaja mejor la 1 hacia Este" in r.aviso and "revísalo" in r.aviso


def test_nombre_con_una_linea_que_no_encaja_no_asigna():
    pts, _ = trayecto()
    r = analizar(pts, [patron_recto("1"), patron_que_gira()], P, {"91"})
    assert r.patron is None and "el nombre dice la 91" in r.aviso and "la 1 hacia Este" in r.aviso


# ------------------------------------------------------------------ recorridos que se pisan


def patron_ida_y_vuelta(giro: float = 2400) -> Patron:
    """Línea 9: va por la calle recta hasta `giro` metros y vuelve por la misma calle.

    Parámetros:
        giro: metros de la parada del fondo, donde da la vuelta.
    """
    xs = list(range(0, int(giro) + 1, 100))
    paradas = [("I1", "Ida 1", 0.0), ("I2", "Ida 2", 600.0), ("I3", "Ida 3", 1200.0), ("F", "Fondo", giro),
               ("V3", "Vuelta 3", 2 * giro - 1200), ("V2", "Vuelta 2", 2 * giro - 600), ("V1", "Vuelta 1", 2 * giro)]
    viajes = [Viaje(f"V{c}", [H8 + c * 60 + 120 * k for k in range(7)]) for c in (0, 15, 30)]
    return Patron("9", "Vuelta", [ll(x) for x in xs + xs[-2::-1]], paradas, viajes)


def trayecto_ida_y_vuelta(desde: float, hasta: float, t: float) -> list[PuntoGps]:
    """Trayecto en la línea 9 entre 2 de sus paradas, a 8 m/s y con 15 s en cada parada.

    Parámetros:
        desde, hasta: metros sobre el recorrido de la subida y la bajada.
        t: hora del primer punto (40 s antes de salir).
    """
    paradas = {x[2] for x in patron_ida_y_vuelta().paradas}
    pts: list[PuntoGps] = []

    def punto(s: float, v: float) -> None:
        """Añade un punto a s metros del principio del recorrido."""
        nonlocal t
        pts.append(PuntoGps(t, *ll(s if s <= 2400 else 4800 - s), v))
        t += 1

    for _ in range(40):
        punto(desde, 0.0)
    s = desde
    while s < hasta:
        s = min(hasta, s + 8)
        punto(s, 8.0)
        for _ in range(15 if s in paradas else 0):
            punto(s, 0.0)
    return pts


def test_ida_y_vuelta_por_la_misma_calle_solo_la_ida():
    """Mientras no llega al giro, la vuelta por la misma calle no estorba."""
    r = analizar(trayecto_ida_y_vuelta(600, 2400, H8 + 16 * 60), [patron_ida_y_vuelta()], P)
    assert r.viaje.id == "V15" and [f.stop_id for f in r.filas] == ["I2", "I3", "F"]


def test_ida_y_vuelta_por_la_misma_calle_pasando_el_giro():
    """Al dar la vuelta, la posición sigue avanzando por el recorrido (la vuelta), no retrocede por la ida."""
    r = analizar(trayecto_ida_y_vuelta(600, 4200, H8 + 16 * 60), [patron_ida_y_vuelta()], P)
    assert r.viaje is not None, r.aviso
    assert r.viaje.id == "V15" and [f.stop_id for f in r.filas] == ["I2", "I3", "F", "V3", "V2"]
    horas = [f.hora for f in r.filas]
    assert None not in horas and horas == sorted(horas)


def test_ida_y_vuelta_empezando_ya_en_la_vuelta():
    """Se sube después del giro: el sentido de la marcha dice que es la vuelta."""
    r = analizar(trayecto_ida_y_vuelta(3600, 4800, H8 + 23 * 60), [patron_ida_y_vuelta()], P)
    assert r.viaje is not None, r.aviso
    assert r.viaje.id == "V15" and [f.stop_id for f in r.filas] == ["V3", "V2", "V1"]


@pytest.mark.parametrize("semilla", range(12))
def test_ida_y_vuelta_con_el_ruido_de_un_gps(semilla):
    """Con un error de unos 5 m que cambia poco a poco, como el de un GPS: mismas paradas, y la hora de
    cada una a 15 s o menos de la que sale sin ruido."""
    import random

    azar = random.Random(semilla)
    limpio = trayecto_ida_y_vuelta(600, 4200, H8 + 16 * 60)
    ruidoso, este, norte = [], 0.0, 0.0
    for q in limpio:
        este, norte = 0.95 * este + azar.gauss(0, 1.6), 0.95 * norte + azar.gauss(0, 1.6)
        ruidoso.append(PuntoGps(q.t, q.lat + norte / 110574.0, q.lon + este / K_LON, q.v))
    a, b = (analizar(x, [patron_ida_y_vuelta()], P) for x in (limpio, ruidoso))
    assert b.viaje is not None, b.aviso
    # Hasta la bajada, sin mirar si sale después V1: con más de 10 m de error al pararse en V2, la
    # bajada pasa a ser la parada siguiente (con o sin giro)
    assert (b.viaje.id, [f.stop_id for f in b.filas][:5]) == ("V15", ["I2", "I3", "F", "V3", "V2"])
    assert all(abs(x.hora - y.hora) <= 15 for x, y in zip(a.filas, b.filas))


def test_parado_cerca_del_giro_no_salta_a_la_vuelta():
    """Una parada a 40 m del giro (la vuelta pasa por el mismo sitio 80 m después): esperando en ella
    con el GPS bailando 15 m, la posición sigue en la ida."""
    pt = patron_ida_y_vuelta()
    tz = Trazado(pt.shape, ll(0)[0])
    metros = [*range(2000, 2361, 8), *[2360 + d for d in (0, 8, 15, 5, -4, 3, 12, 0) for _ in range(5)], *range(2360, 2401, 8)]
    lat0 = ll(0)[0]
    xy = _a_metros(np.array([ll(m)[0] for m in metros]), np.array([ll(m)[1] for m in metros]), lat0)
    s = tz.proyectar(xy, np.arange(len(metros), dtype=float), P.dist_recorrido_m)
    assert np.abs(s - np.array(metros)).max() < 5


# ------------------------------------------------------------------ datos del feed y CSV


RED_SINTETICA = Path(__file__).parent / "datos" / "red_sintetica"


@pytest.fixture
def config_feed(tmp_path, monkeypatch):
    """Configuración con la red sintética y un shape para T1a, T1f y T7a (nocturna: sale a las 24:30)."""
    uni = tmp_path / "unificado"
    uni.mkdir()
    (uni / "shapes.txt").write_text(
        "shape_id,shape_pt_sequence,shape_pt_lat,shape_pt_lon\ns1,1,28.1,-15.4\ns1,2,28.1,-15.38\n"
        "s7,1,28.12,-15.4\ns7,2,28.12,-15.39\n", encoding="utf-8")
    (uni / "trips.txt").write_text("trip_id,shape_id\nT1a,s1\nT1f,s1\nT7a,s7\nT2a,\n", encoding="utf-8")
    red = cargar_red(RED_SINTETICA, RED_SINTETICA / "festivos_extra.csv", 500, 4.5, 1.3)
    monkeypatch.setattr("pipeline.raptor_ref.planificador.cargar_red_desde_config", lambda *a, **k: red)
    config = cargar_config()
    return {**config, "rutas": {**config["rutas"], "gtfs": str(tmp_path)}, "red": red}


def _viajes_del_dia(config: dict, dia: date) -> dict[str, list[int]]:
    """trip_id -> horas de los viajes candidatos de un día.

    Parámetros:
        config: configuración.
        dia: fecha del trayecto.
    """
    return {v.id: v.horas for pt in cargar_patrones(config, dia, P) for v in pt.viajes}


def test_cargar_patrones_solo_los_viajes_de_ese_dia(config_feed):
    """Un martes, los laborables; un domingo, el festivo. Los viajes sin shape no son candidatos."""
    martes = _viajes_del_dia(config_feed, date(2026, 11, 24))
    assert set(martes) == {"T1a", "T7a"} and martes["T1a"] == [H8, H8 + 300, H8 + 600]
    assert set(_viajes_del_dia(config_feed, date(2026, 11, 22))) == {"T1f"}


def test_cargar_patrones_viajes_del_dia_anterior_pasada_la_medianoche(config_feed):
    """Un trayecto que empieza el sábado a las 00:28 va en el viaje de las 24:30 del viernes: es
    candidato, con sus horas contadas desde las 00:00 del sábado. Los que acaban antes, no."""
    sabado = _viajes_del_dia(config_feed, date(2026, 11, 28))
    assert sabado == {"T7a": [30 * 60, 40 * 60]}


def test_cargar_patrones_un_viaje_de_hoy_y_de_ayer(config_feed):
    """El martes, el nocturno sale 2 veces: el de esa noche (24:30) y el del lunes (0:30), y al empezar a
    las 00:28 se elige el del lunes."""
    patrones = cargar_patrones(config_feed, date(2026, 11, 24), P)
    horas = sorted(v.horas for pt in patrones for v in pt.viajes if v.id == "T7a")
    assert horas == [[30 * 60, 40 * 60], [86400 + 30 * 60, 86400 + 40 * 60]]


def test_viaje_que_sale_antes_de_medianoche(config_feed, monkeypatch):
    """Un viaje de las 23:58 a las 24:06 visto desde el día siguiente empieza en negativo, y se escribe con su signo."""
    red = config_feed["red"]
    v = next(i for i, x in enumerate(red.viaje_ids) if x == "T7a")
    monkeypatch.setattr(type(red), "salida", lambda self, vj, q, de=type(red).salida: de(self, vj, q) - (1920 if vj == v else 0))
    sabado = _viajes_del_dia(config_feed, date(2026, 11, 28))
    assert sabado["T7a"][0] == -120
    assert [hms(x) for x in (-120, -0.4, 0, 3661, -3661.4, None)] == ["-00:02:00", "00:00:00", "00:00:00", "01:01:01", "-01:01:01", ""]


def test_reescribir_sustituye_solo_lo_que_se_rehace(tmp_path):
    """Al rehacer un .gpx se cambian sus filas (sin repetirlas) y se conservan las de los demás,
    también las de un CSV antiguo, sin la columna "tramo"."""
    ruta, columnas = tmp_path / "gps.csv", ["archivo", "tramo", "hora"]
    ruta.write_text("archivo,hora\na.gpx,1\nb.gpx,2\na.gpx,3\n", encoding="utf-8-sig")
    for _ in range(2):
        _reescribir(ruta, columnas, {"a.gpx"}, [{"archivo": "a.gpx", "tramo": 2, "hora": "9"}])
        with open(ruta, encoding="utf-8-sig", newline="") as f:
            assert list(csv.reader(f)) == [columnas, ["b.gpx", "1", "2"], ["a.gpx", "2", "9"]]
