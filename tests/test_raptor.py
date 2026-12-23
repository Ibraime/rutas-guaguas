"""Tests del router de referencia con una red sintética de respuestas conocidas a mano.

Red (tests/datos/red_sintetica), días laborables (servicio LA):

    L1: A 08:00 -> B 08:05 -> C 08:10   (T1a)     L2: C 08:11 -> D 08:20 (T2a)
        A 08:08 -> B 08:13 -> C 08:18   (T1b)         C 08:20 -> D 08:29 (T2b)
    L3: A 08:02 -> D 08:50  (directa lenta)
    L4: A 08:01 -> F 08:06      L5: F 08:10 -> D 08:40
    L6: P 09:00 -> Q 09:05      (P y Q a ~294 m: andando se llega antes)
    L7: G 24:30 -> H 24:40      (nocturna, pasa de medianoche)
    Festivos (servicio FE): L1 A 10:00 -> C 10:10, L2 C 10:20 -> D 10:29.

Paradas separadas ~980 m (más que el radio de transbordo), salvo P-Q.
Martes 2026-11-24 es laborable; 2026-01-01 es festivo en calendar_dates y
2027-01-06 solo en festivos_extra.csv.
"""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest

from pipeline.casos_referencia import OTRO
from pipeline.operadores import PRINCIPAL
from pipeline.raptor_ref.datos import cargar_red, hora_a_segundos
from pipeline.raptor_ref.planificador import (
    LugarAmbiguo, LugarNoEncontrado, Opciones, Parametros, planificar, resolver_lugar,
)
from pipeline.raptor_ref.raptor import INF, Consulta, ejecutar_raptor

RED_DIR = Path(__file__).parent / "datos" / "red_sintetica"
MARTES = date(2026, 11, 24)
P = Parametros(velocidad_kmh=4.5, factor=1.3, radio_origen_m=600, radio_transbordo_m=500,
               trasbordo_min_s=120, max_tramo_s=20 * 60, horizonte_s=6 * 3600, ventana_s=30 * 60, max_parejas=80)


def h(texto: str) -> int:
    """Atajo: "08:29" -> segundos desde medianoche.

    Parámetros:
        texto: hora HH:MM.
    """
    return hora_a_segundos(texto + ":00")


@pytest.fixture(scope="module")
def red():
    """Red sintética cargada una sola vez para todo el módulo."""
    return cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, operadores=(PRINCIPAL, OTRO))


def red_empate_mercado():
    """Red sintética con M2 y M3 en el mismo punto (28.125, -15.40) y nombres distintos.

    Se usa también en los casos de referencia del JS (pipeline/casos_referencia.py).
    """
    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, operadores=(PRINCIPAL, OTRO))
    for sid, nombre in (("M2", "Mercado Dos"), ("M3", "Mercado Tres")):
        i = red.stop_ids.index(sid)
        red.stop_lat[i], red.stop_lon[i], red.stop_nombres[i] = 28.125, -15.40, nombre
    return red


def plan(red, origen, destino, fecha=MARTES, hora="07:55", **opciones):
    """Atajo para planificar entre 2 textos de lugar.

    Parámetros:
        red: red sintética.
        origen, destino: texto de lugar (stop_id, nombre o "lat,lon").
        fecha: fecha de la consulta.
        hora: hora HH:MM.
        opciones: campos de Opciones (max_trasbordos, max_tramo_andar_min, operador, orden).
    """
    o, d = resolver_lugar(red, origen, P), resolver_lugar(red, destino, P)
    return planificar(red, o, d, fecha, h(hora), P, Opciones(**opciones))


def lineas(red, it) -> list[str]:
    """Nombres de las líneas de un itinerario.

    Parámetros:
        red: red.
        it: itinerario.
    """
    return [red.linea_nombres[t.linea] for t in it.guaguas]


def con_bus(p) -> list:
    """Itinerarios del plan que usan alguna guagua.

    Parámetros:
        p: plan.
    """
    return [it for it in p.itinerarios if not it.solo_andando]


# ---------------------------------------------------------------- carga


def test_carga_descarta_viajes_y_paradas_invalidos(red):
    """Sin stop_times, con 1 parada, con servicio inexistente y paradas sin viajes: fuera."""
    assert "T7vacio" not in red.viaje_ids
    assert "T7corto" not in red.viaje_ids
    assert "T7sinservicio" not in red.viaje_ids
    assert "Z" not in red.stop_ids
    texto = " ".join(red.avisos)
    assert "sin stop_times" in texto and "menos de 2 paradas" in texto and "sin servicio" in texto


def test_horas_mayores_de_24_se_guardan_tal_cual(red):
    """24:30:00 se guarda como 88.200 s del día de servicio, sin restar 24 h."""
    v = red.viaje_ids.index("T7a")
    assert red.salida(v, 0) == 24 * 3600 + 30 * 60


def test_transbordos_solo_entre_paradas_cercanas(red):
    """Solo P-Q (~294 m) y M1-M3 (~196 m) están por debajo de 500 m.
    El tiempo P-Q es 294 m x 1,3 / 1,25 m/s."""
    pares = set()
    for s in range(len(red.stop_ids)):
        for e in range(red.transb_ini[s], red.transb_ini[s] + red.transb_n[s]):
            pares.add((red.stop_ids[s], red.stop_ids[red.transb_destino[e]], red.transb_seg[e]))
    assert {(a, b) for a, b, _ in pares} == {("P", "Q"), ("Q", "P"), ("M1", "M3"), ("M3", "M1")}
    seg = next(s for a, b, s in pares if a == "P")
    assert 300 <= seg <= 312


def test_patrones_fifo_separados():
    """Un viaje que adelanta a otro en el mismo patrón va a otra ruta RAPTOR."""
    from pipeline.raptor_ref.datos import _partir_fifo

    lento = (0, [0, 600], [0, 600])      # sale 00:00, llega 00:10
    rapido = (1, [60, 300], [60, 300])   # sale 00:01, llega 00:05: adelanta
    normal = (2, [120, 720], [120, 720])
    grupos = _partir_fifo([lento, rapido, normal])
    assert [[v[0] for v in g] for g in grupos] == [[0, 2], [1]]


# ---------------------------------------------------------------- calendario


def test_mapeo_de_festivos_deducido(red):
    """De 2026-01-01 (LA quitado, FE añadido) se deduce: en festivo, FE sí y LA no."""
    m = red.calendario.mapeo
    assert m.activar == {"FE"} and m.desactivar == {"LA"}
    assert m.fechas_referencia == [date(2026, 1, 1)]


def test_festivos_extra_filtra_operador_y_duplicados(red):
    """2027-01-06 aplica; 2026-01-01 ya está en el GTFS; 2027-02-02 es solo de otro operador."""
    cal = red.calendario
    assert cal.es_festivo_extra(date(2027, 1, 6))
    assert not cal.es_festivo_extra(date(2026, 1, 1))
    assert not cal.es_festivo_extra(date(2027, 2, 2))
    la, fe = cal.indice["LA"], cal.indice["FE"]
    activos = cal.servicios_activos(date(2027, 1, 6))
    assert not activos[la] and activos[fe]
    assert cal.servicios_activos(date(2027, 2, 2))[la]  # martes normal para Municipales


@pytest.mark.parametrize("fecha", [date(2027, 1, 6), date(2026, 1, 1)])
def test_festivo_usa_horario_de_festivos(red, fecha):
    """En festivo (extra o del GTFS) no circulan L3 ni los LA: L1 10:00 + L2 llega 10:29."""
    p = plan(red, "A", "D", fecha=fecha)
    buses = con_bus(p)
    assert buses and all(it.llegada == h("10:29") for it in buses)
    assert lineas(red, buses[0]) == ["L1", "L2"]
    assert buses[0].salida == h("10:00")


# ---------------------------------------------------------------- RAPTOR


def test_trasbordo_forzado_respeta_minimo(red):
    """T1a llega a C 08:10; T2a sale 08:11 (< 2 min): se coge T2b y se llega 08:29."""
    p = plan(red, "A", "D")
    mejor = con_bus(p)[0]
    assert lineas(red, mejor) == ["L1", "L2"]
    assert mejor.llegada == h("08:29")
    assert mejor.trasbordos == 1
    assert red.viaje_ids[mejor.guaguas[1].viaje] == "T2b"


def test_ajuste_salida_mas_tardia(red):
    """RAPTOR sube a T1a (08:00), pero T1b (08:08) llega a C 08:18 y aún enlaza con T2b
    (08:20, justo los 2 min): se sale a las 08:08 con la misma llegada."""
    mejor = con_bus(plan(red, "A", "D"))[0]
    assert red.viaje_ids[mejor.guaguas[0].viaje] == "T1b"
    assert mejor.salida == h("08:08")


def test_un_resultado_por_cada_linea_de_origen(red):
    """L4+L5 (08:40, 1 trasbordo) está dominada por L1+L2 (08:29, 1 trasbordo): RAPTOR
    libre no la devuelve, pero la ejecución forzada por línea sí (y luego se descarta por
    dominada, y vuelve como plan B: la L4 para en el origen y no va directa)."""
    o, d = resolver_lugar(red, "A", P), resolver_lugar(red, "D", P)
    cal = red.calendario
    libre = ejecutar_raptor(red, Consulta(
        o.paradas, d.paradas, h("07:55"),
        [cal.servicios_activos(date(2026, 11, 23 + i)) for i in range(3)],
        3, INF, [True] * len(red.ruta_linea), 120,
    ))
    assert "L4" not in {red.linea_nombres[it.guaguas[0].linea] for it in libre}

    p = plan(red, "A", "D")
    assert {lineas(red, it)[0] for it in con_bus(p)} == {"L1", "L3", "L4"}
    l4 = next(it for it in con_bus(p) if lineas(red, it)[0] == "L4")
    assert lineas(red, l4) == ["L4", "L5"] and l4.llegada == h("08:40")


def test_linea_forzada_no_se_salta_desde_el_acceso(red):
    """Regresión: forzar una línea que no pasa por el origen (L6) no debe devolver rutas
    que empiecen por otra línea subiendo en la ronda 2 desde el acceso andando."""
    o, d = resolver_lugar(red, "A", P), resolver_lugar(red, "D", P)
    cal = red.calendario
    c = Consulta(
        o.paradas, d.paradas, h("07:55"),
        [cal.servicios_activos(date(2026, 11, 23 + i)) for i in range(3)],
        3, INF, [True] * len(red.ruta_linea), 120, linea_forzada=red.linea_ids.index("L6"),
    )
    assert ejecutar_raptor(red, c) == []


def test_orden_por_llegada_sin_todo_andando(red):
    """Por llegada: L1+L2 08:29, L4+L5 08:40 (plan B) y L3 08:50. Andando
    serían 51 min en un solo tramo (2.943 m x 1,3 a 4,5 km/h), más que el máximo de 20 min
    por tramo: no sale."""
    p = plan(red, "A", "D")
    assert [("andando" if it.solo_andando else "+".join(lineas(red, it))) for it in p.itinerarios] == \
        ["L1+L2", "L4+L5", "L3"]
    andando = next(d for d in p.descartadas if d.itinerario.solo_andando)
    assert andando.motivo == "andar"


def test_ruta_mejor_andando_y_directa_lenta(red):
    """P -> Q: andando ~5 min (llega ~08:05). La L6 directa llega 09:05, más de 30 min después
    de la mejor: sale igual, detrás (la rapidez ordena las directas, no las quita)."""
    p = plan(red, "P", "Q", hora="08:00")
    assert [it.solo_andando for it in p.itinerarios] == [True, False]
    assert p.itinerarios[0].llegada < h("08:06")
    assert lineas(red, p.itinerarios[1]) == ["L6"] and p.itinerarios[1].llegada == h("09:05")


def test_viaje_que_pasa_de_medianoche(red):
    """Martes 00:10: el viaje del lunes a las 24:30 sale a las 00:30 y llega 00:40."""
    p = plan(red, "G", "H", hora="00:10")
    bus = con_bus(p)
    assert len(bus) == 1
    assert (bus[0].salida, bus[0].llegada) == (h("00:30"), h("00:40"))
    assert bus[0].guaguas[0].dia == -1


def test_medianoche_sin_servicio_el_dia_anterior(red):
    """Domingo 00:10: el sábado no hay servicio LA, así que no hay nocturna."""
    p = plan(red, "G", "H", fecha=date(2026, 11, 29), hora="00:10")
    assert con_bus(p) == []


def test_horizonte_descarta_salidas_lejanas(red):
    """Lunes 01:00: la nocturna del lunes (24:30 = martes 00:30) sale a +23 h: fuera."""
    p = plan(red, "G", "H", fecha=date(2026, 11, 23), hora="01:00")
    assert con_bus(p) == []
    assert any(d.motivo == "horizonte" and lineas(red, d.itinerario) == ["L7"] for d in p.descartadas)


# ---------------------------------------------------------------- filtros


def test_filtro_max_trasbordos(red):
    """Con 0 trasbordos solo queda L3 directa; las de L1 y L4 necesitan trasbordo."""
    p = plan(red, "A", "D", max_trasbordos=0)
    assert [lineas(red, it) for it in p.itinerarios] == [["L3"]]


def test_filtro_max_andando_por_tramo(red):
    """Origen a ~294 m al oeste de A (~5 min andando): con 3 min por tramo no hay nada;
    con 10, sí (y cada tramo dura <= 10 min)."""
    from pipeline.raptor_ref.planificador import max_tramo_andando

    origen = "28.1000,-15.4030"
    assert plan(red, origen, "D", max_tramo_andar_min=3).itinerarios == []
    p = plan(red, origen, "D", max_tramo_andar_min=10)
    assert con_bus(p) and all(max_tramo_andando(it) <= 600 for it in p.itinerarios)


def test_filtro_operador(red):
    """Con el otro operador no hay líneas permitidas y andando es demasiado: nada."""
    p = plan(red, "A", "D", operador="otro")
    assert p.itinerarios == []


def test_orden_trasbordos_y_andar(red):
    """Menos trasbordos: primero L3 (0). Menos andar (todas 0): por llegada."""
    p = plan(red, "A", "D", orden="trasbordos")
    assert [it.trasbordos for it in p.itinerarios] == [0, 1, 1]
    p = plan(red, "A", "D", orden="andar")
    assert ["+".join(lineas(red, it)) for it in p.itinerarios] == ["L1+L2", "L4+L5", "L3"]


def test_ultima_guagua_forzada_no_la_tapa_otra_linea(red):
    """Forzando que la última guagua sea L5, sale L4+L5 (08:40) aunque L2 llegue antes
    a D (08:29) y su etiqueta "tape" esa parada."""
    o, d = resolver_lugar(red, "A", P), resolver_lugar(red, "D", P)
    cal = red.calendario
    c = Consulta(o.paradas, d.paradas, h("07:55"),
                 [cal.servicios_activos(date(2026, 11, 23 + i)) for i in range(3)],
                 3, INF, [True] * len(red.ruta_linea), 120, linea_forzada_final=red.linea_ids.index("L5"))
    res = ejecutar_raptor(red, c)
    assert res and all(lineas(red, it)[-1] == "L5" for it in res)
    assert res[0].llegada == h("08:40")


def test_explicar_linea_que_no_pasa(red):
    """--explicar de una línea lejana dice que no pasa por el origen ni por el destino."""
    from pipeline.raptor_ref.planificador import explicar_linea

    texto = " ".join(explicar_linea(red, plan(red, "A", "D"), "L7", P, lambda r, l: r.linea_nombres[l]))
    assert "No pasa por el radio de origen" in texto and "No pasa por el radio de destino" in texto


def test_explicar_parada_mas_cercana_desempata_por_stop_id():
    """M3 y M2 (línea L8) en el mismo punto, más cerca del origen que M1: empatan en
    distancia y gana el stop_id menor ("M2"), aunque M3 vaya antes en la red (índice menor)."""
    from pipeline.raptor_ref.planificador import explicar_linea

    red = red_empate_mercado()
    m2, m3 = red.stop_ids.index("M2"), red.stop_ids.index("M3")
    assert m3 < m2  # sin desempate explícito saldría M3, la primera que se recorre
    texto = " ".join(explicar_linea(red, plan(red, "A", "D"), "L8", P, lambda r, l: r.linea_nombres[l]))
    assert "su parada más cercana, Mercado Dos," in texto
    assert "Mercado Tres" not in texto


# ---------------------------------------------------------------- lugares


def test_buscar_por_nombre_sin_tildes(red):
    """"plaza angel" encuentra "Plaza Ángel"; "plaza" es ambiguo; "xyz" no existe."""
    assert resolver_lugar(red, "plaza angel", P).paradas_propias == [red.stop_ids.index("A")]
    with pytest.raises(LugarAmbiguo):
        resolver_lugar(red, "plaza", P)
    with pytest.raises(LugarNoEncontrado):
        resolver_lugar(red, "xyz", P)


def test_mismo_nombre_en_zonas_distintas_se_lista_por_grupos(red):
    """3 paradas "Mercado": M1 y M3 a ~196 m (1 grupo) y M2 a ~2 km (otro grupo).
    No se juntan en un solo origen: se ofrecen los 2 grupos con su referencia."""
    with pytest.raises(LugarAmbiguo) as exc:
        resolver_lugar(red, "mercado", P)
    grupos = exc.value.grupos
    assert sorted(sorted(g.stop_ids) for g in grupos) == [["M1", "M3"], ["M2"]]
    assert all(g.referencia.startswith("cerca de ") and g.lineas == ["L8"] for g in grupos)
    # Con el stop_id se resuelve sin ambigüedad
    assert resolver_lugar(red, "M2", P).paradas_propias == [red.stop_ids.index("M2")]


def test_mismo_nombre_cercanas_se_juntan(red):
    """Si todas las coincidencias están a <= 600 m entre sí, forman 1 solo origen."""
    from pipeline.raptor_ref.planificador import agrupar_paradas
    from pipeline.raptor_ref.geo import normalizar

    nombres = [normalizar(n) for n in red.stop_nombres]
    m1, m3 = red.stop_ids.index("M1"), red.stop_ids.index("M3")
    assert agrupar_paradas(red, [m1, m3], nombres, 600) == [[m1, m3]]


def test_coordenadas_incluyen_paradas_del_radio(red):
    """Desde un punto entre P y Q (a ~147 m de cada una) salen ambas, con su tiempo andando."""
    lugar = resolver_lugar(red, "28.1300,-15.3985", P)
    assert {red.stop_ids[s] for s, _ in lugar.paradas} == {"P", "Q"}
    assert all(140 <= seg <= 160 for _, seg in lugar.paradas)


def test_detalle_de_tramos(red):
    """El itinerario L1+L2 tiene 2 tramos en guagua con subida/bajada y horas correctas."""
    mejor = con_bus(plan(red, "A", "D"))[0]
    t1, t2 = mejor.guaguas
    assert (red.stop_ids[t1.desde], red.stop_ids[t1.hasta]) == ("A", "C")
    assert (red.stop_ids[t2.desde], red.stop_ids[t2.hasta]) == ("C", "D")
    assert (t1.salida, t1.llegada, t2.salida, t2.llegada) == (h("08:08"), h("08:18"), h("08:20"), h("08:29"))


# ---------------------------------------------------------------- arreglos C, E1, E2


def test_ajustar_salida_respeta_margen_extra():
    """Con 60 s de margen extra al subir a L2 en C, T1b (llega 08:18) ya no enlaza con
    T2b (08:20): 08:18 + 2 min + 1 min = 08:21. Se mantiene T1a y la salida 08:00."""
    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, operadores=(PRINCIPAL, OTRO))
    for r in range(len(red.ruta_linea)):
        if red.linea_nombres[red.ruta_linea[r]] == "L2":
            red.ruta_margen[red.ruta_paradas_ini[r]] = 60  # posición 0 = parada C
    mejor = con_bus(plan(red, "A", "D"))[0]
    assert lineas(red, mejor) == ["L1", "L2"]
    assert red.viaje_ids[mejor.guaguas[0].viaje] == "T1a"
    assert mejor.salida == h("08:00") and mejor.llegada == h("08:29")


def _it(viajes: list[int], salida: int, llegada: int, andar: int = 0, forzada: int = -1):
    """Itinerario de prueba: guaguas consecutivas con esos índices de viaje.

    Parámetros:
        viajes: índice de viaje de cada guagua (la línea se toma igual al viaje).
        salida, llegada: horas de inicio y fin (s).
        andar: segundos de un tramo andando inicial.
        forzada: línea forzada (-1 = libre).
    """
    from pipeline.raptor_ref.raptor import Itinerario, Tramo

    tramos = [Tramo("andar", -1, 0, salida, salida + andar)] if andar else []
    t = salida + andar
    paso = (llegada - t) // len(viajes)
    for i, v in enumerate(viajes):
        fin = llegada if i == len(viajes) - 1 else t + paso
        tramos.append(Tramo("guagua", 0, 0, t, fin, linea=v, viaje=v))
        t = fin
    return Itinerario(tramos, linea_forzada=forzada)


def test_ruta_absurda_se_descarta():
    """"13 > 12 > 44" frente a "12 > 44" (menos guaguas, misma llegada, anda igual o menos): absurda."""
    from pipeline.raptor_ref.planificador import es_absurda

    r = _it([12, 44], h("09:38"), h("09:59"))
    absurda = _it([13, 12, 44], h("09:35"), h("09:59"), andar=60)
    assert es_absurda(absurda, r) and not es_absurda(r, absurda)


def test_ruta_con_mas_guaguas_pero_menos_andar_no_es_absurda():
    """Si la de más guaguas anda menos, no es absurda: sigue en la lista."""
    from pipeline.raptor_ref.planificador import es_absurda

    r = _it([12, 44], h("09:30"), h("09:59"), andar=300)
    f = _it([13, 12, 44], h("09:35"), h("09:59"))
    assert not es_absurda(f, r)


def test_rutas_dominadas():
    """Dominada: otra sale igual o más tarde, llega igual o antes, sin más trasbordos ni más andar,
    y es mejor en algo. Las 3 mejores (llegada, trasbordos, andar) nunca se descartan."""
    from pipeline.raptor_ref.planificador import Opciones, Parametros, domina, seleccionar

    a = _it([12, 25], h("09:30"), h("09:59"), andar=120)    # sale antes, anda más y con trasbordo
    b = _it([31, 44], h("09:35"), h("09:59"), andar=60)
    c = _it([40, 41], h("09:40"), h("09:55"), andar=300)     # llega antes, pero con trasbordo y más andar
    assert domina(b, a) and not domina(a, b)
    assert not domina(b, c) and not domina(c, b)
    assert not domina(b, b)                                  # igual en todo: no domina
    p = Parametros(velocidad_kmh=4.5, factor=1.3, radio_origen_m=500, radio_transbordo_m=300, trasbordo_min_s=60)
    mostrados, desc = seleccionar([a, b, c], h("09:25"), p, Opciones(), p.max_tramo_s)
    assert mostrados == [c, b]
    assert [(d.itinerario, d.motivo, d.frente_a) for d in desc] == [(a, "dominada", b)]


def _seleccion(candidatos: list, plan_b=(), usa_adicional=lambda it: False):
    """Combinaciones de líneas mostradas por seleccionar() y motivos de lo descartado.

    Parámetros:
        candidatos: itinerarios de _it().
        plan_b: candidatas a plan B (como candidatos_b de seleccionar()).
        usa_adicional: como en seleccionar().
    """
    from pipeline.raptor_ref.planificador import Opciones, combinacion, seleccionar

    mostrados, desc = seleccionar(candidatos, h("10:10"), P, Opciones(), P.max_tramo_s, candidatos_b=list(plan_b),
                                  usa_adicional=usa_adicional)
    return [combinacion(it) for it in mostrados], {combinacion(d.itinerario): d.motivo for d in desc}


def test_directa_lenta_sale_siempre():
    """Fallo de una directa lenta: la 1 sale a la vez que la 12 y llega 10 min más tarde. Salía como
    dominada; una directa que llega fuera de la ventana de 30 min también tiene que salir."""
    vistas, _ = _seleccion([_it([12], h("10:16"), h("10:31")), _it([1], h("10:16"), h("10:41")),
                            _it([13], h("10:11"), h("11:21"))])
    assert vistas == [(12,), (1,), (13,)]


def test_plan_b_de_una_linea_que_no_va_directa():
    """Fallo de una línea que no va directa: 45+17 y 45+25 llegan después que la 44 directa y con más
    guaguas (absurdas), pero son lo que queda si se pierde la 44. 45+44 depende de ella: fuera."""
    def rutas():
        """Lista nueva de candidatos (seleccionar los ordena in situ)."""
        return [_it([44], h("10:31"), h("10:40")), _it([45, 17], h("10:36"), h("11:06")),
                _it([45, 25], h("10:46"), h("11:20")), _it([45, 44], h("10:26"), h("10:40")),
                _it([45, 11, 17], h("10:36"), h("11:05")), _it([45, 99], h("10:36"), h("11:46"))]
    vistas, motivos = _seleccion(rutas(), plan_b=rutas()[1:])
    assert vistas == [(44,), (45, 17), (45, 25)]
    assert motivos[(45, 44)] == "absurda"      # misma 44: no es un plan B
    assert (45, 11, 17) in motivos             # con más guaguas de las necesarias
    assert (45, 99) in motivos                 # más de 60 min después de la mejor
    # Sin candidatas de plan B, la regla de trasbordos absurdos sigue igual
    assert _seleccion(rutas())[0] == [(44,)]


def test_plan_b_no_necesita_salir_de_la_busqueda_general():
    """Las rutas de plan B se buscan aparte: entran aunque la búsqueda general no las tenga."""
    vistas, _ = _seleccion([_it([44], h("10:31"), h("10:40"))], plan_b=[_it([12, 17], h("10:36"), h("11:06"))])
    assert vistas == [(44,), (12, 17)]


def test_la_ruta_que_entra_por_el_plan_b_no_queda_descartada():
    """La misma ruta hallada por las 2 búsquedas salía en la lista y a la vez como descartada."""
    misma = lambda: _it([45, 17], h("10:16"), h("10:45"))  # noqa: E731
    vistas, motivos = _seleccion([_it([44], h("10:31"), h("10:40"), andar=300), misma()], plan_b=[misma()])
    assert vistas == [(44,), (45, 17)] and (45, 17) not in motivos


def test_operador_adicional_no_tapa_un_plan_b_de_municipales():
    """Un trasbordo con otro operador que llega mucho antes y anda menos no quita al de Municipales; uno
    de Municipales igual de bueno sí."""
    base = lambda: [_it([44], h("10:31"), h("10:40"))]  # noqa: E731
    b = lambda: [_it([45, 210], h("10:16"), h("10:45")), _it([45, 17], h("10:16"), h("11:21"), andar=15 * 60)]  # noqa: E731
    es_210 = lambda it: any(t.linea == 210 for t in it.guaguas)  # noqa: E731
    assert _seleccion(base(), plan_b=b(), usa_adicional=es_210)[0] == [(44,), (45, 210), (45, 17)]
    assert _seleccion(base(), plan_b=b())[0] == [(44,), (45, 210)]


def test_las_que_no_dependen_de_la_primera_van_antes():
    """Tras la 1.ª opción (44), primero las que no usan la 44 aunque lleguen más tarde."""
    vistas, _ = _seleccion([_it([44], h("10:31"), h("10:40"), andar=300), _it([46, 44], h("10:32"), h("10:41")),
                            _it([13], h("10:25"), h("10:55"))])
    assert vistas == [(44,), (13,), (46, 44)]


def test_empate_va_primero_la_que_sale_mas_tarde():
    """Misma llegada, trasbordos y andar: primero la que sale más tarde (menos duración)."""
    from pipeline.raptor_ref.planificador import _clave_orden

    temprana = _it([12, 44], h("09:38"), h("09:59"))
    tardia = _it([9, 44], h("09:43"), h("09:59"))
    for orden in ("llegada", "trasbordos", "andar"):
        assert sorted([temprana, tardia], key=_clave_orden(orden)) == [tardia, temprana]


def test_margen_por_llegada_estimada():
    """60 s de margen al BAJARSE de L1 en C (hora estimada): T1b llega 08:18 y ya no enlaza
    con T2b (08:20): 08:18 + 2 min + 1 min = 08:21. Se queda T1a (también al retrasar la salida)."""
    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, operadores=(PRINCIPAL, OTRO))
    for r in range(len(red.ruta_linea)):
        if red.linea_nombres[red.ruta_linea[r]] == "L1":
            red.ruta_margen_llegada[red.ruta_paradas_ini[r] + 2] = 60  # posición 2 = parada C
    mejor = con_bus(plan(red, "A", "D"))[0]
    assert red.viaje_ids[mejor.guaguas[0].viaje] == "T1a"
    assert mejor.llegada == h("08:29")


def test_correcciones_de_destinos(tmp_path):
    """El CSV de correcciones cambia el trip_headsign al cargar."""
    csv = tmp_path / "correcciones.csv"
    csv.write_text("original,corregido,nota\nCruce,Cruce (corregido),test\n", encoding="utf-8")
    red = cargar_red(RED_DIR, None, 500, 4.5, 1.3, ruta_correcciones_destinos=csv)
    assert red.viaje_destino[red.viaje_ids.index("T1a")] == "Cruce (corregido)"
    assert red.viaje_destino[red.viaje_ids.index("T2a")] == "Destino"


def _ruta_que_empieza_andando(estimada: bool, margen_estimada: int):
    """Red e itinerario mínimos: andar de 08:50 a 09:00 y subir a una guagua a las 09:00.

    Parámetros:
        estimada: si la hora de la guagua en esa parada es estimada (≈).
        margen_estimada: margen de subida con hora estimada (s) de esa posición.
    """
    from types import SimpleNamespace

    red = SimpleNamespace(es_estimada=lambda r, pos: estimada, margen_subida=lambda r, pos: margen_estimada)
    andar = SimpleNamespace(tipo="andar", salida=8 * 3600 + 50 * 60, llegada=9 * 3600)
    bus = SimpleNamespace(tipo="guagua", salida=9 * 3600, ruta=0, pos_subida=3)
    it = SimpleNamespace(tramos=[andar, bus], guaguas=[bus], solo_andando=False)
    return red, it


def test_salida_con_margen_y_vas_justo():
    """"Sal a las" con 2 min si la hora es publicada y con el margen de su línea si es estimada;
    "Vas justo: sal ya" si esa hora ya ha pasado; nada si la ruta no empieza andando."""
    from types import SimpleNamespace

    from pipeline.raptor_ref.cli import texto_salida
    from pipeline.raptor_ref.planificador import Parametros, salida_con_margen

    p = Parametros(velocidad_kmh=4.5, factor=1.3, radio_origen_m=600, radio_transbordo_m=500, trasbordo_min_s=120)
    assert p.margen_salida_s == 120
    red, it = _ruta_que_empieza_andando(False, 0)
    s = salida_con_margen(red, it, 8 * 3600 + 40 * 60, p)
    assert s == (8 * 3600 + 48 * 60, 120, False) and texto_salida(s) == "Sal a las 08:48"
    s = salida_con_margen(red, it, 8 * 3600 + 49 * 60, p)           # consulta a las 08:49: ya ha pasado
    assert s[2] and texto_salida(s) == "Vas justo: sal ya"
    red, it = _ruta_que_empieza_andando(True, 300)                    # hora estimada: 5 min
    assert texto_salida(salida_con_margen(red, it, 8 * 3600, p)) == "Sal a las 08:45"
    bus = it.guaguas[0]
    assert salida_con_margen(red, SimpleNamespace(tramos=[bus], guaguas=[bus], solo_andando=False), 0, p) is None


# ---------------------------------------------------------------- margen de trasbordo con hora estimada


def _mejor_llegada(carpeta: Path, viajes: list[tuple]) -> int:
    """Mejor hora de llegada de A a D, saliendo a las 9:55, en una red con esos viajes. Trasbordo de
    2 min; en las líneas del otro operador, las horas de todas las paradas menos la cabecera son estimadas,
    con 5 min de margen al subir y al bajar.

    Parámetros:
        carpeta: dónde escribir el GTFS.
        viajes: (línea "MUN:x" o "OTR:x", parada, hora, parada, hora, ...).
    """
    lineas_gtfs = list(dict.fromkeys(v[0] for v in viajes))
    op = {l: l.split(":")[0] for l in lineas_gtfs}
    paradas = sorted({s for v in viajes for s in v[1::2]})
    ficheros = {
        "calendar.txt": ["service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
                         *(f"{o}:S,1,1,1,1,1,1,1,20260101,20271231" for o in sorted(set(op.values())))],
        "calendar_dates.txt": ["service_id,date,exception_type"],
        "routes.txt": ["route_id,route_short_name", *(f"{l},{l[4:]}" for l in lineas_gtfs)],
        "trips.txt": ["route_id,service_id,trip_id,trip_headsign", *(f"{v[0]},{op[v[0]]}:S,T{i},{v[-2]}" for i, v in enumerate(viajes))],
        "stops.txt": ["stop_id,stop_name,stop_lat,stop_lon", *(f"{s},{s},28.1,{-15.4 + i * 0.05:.2f}" for i, s in enumerate(paradas))],
        "stop_times.txt": ["trip_id,arrival_time,departure_time,stop_id,stop_sequence,x_estimada,x_min_cabecera",
                           *(f"T{i},{hora}:00,{hora}:00,{s},{pos},{int(pos > 0 and op[v[0]] == 'OTR')},{9 * pos}"
                             for i, v in enumerate(viajes) for pos, (s, hora) in enumerate(zip(v[1::2], v[2::2])))],
    }
    carpeta.mkdir()
    for nombre, filas in ficheros.items():
        (carpeta / nombre).write_text("\n".join(filas) + "\n", encoding="utf-8")
    red = cargar_red(carpeta, None, 500, 4.5, 1.3, umbrales_margen=[(0, 300)], umbrales_margen_llegada=[(0, 300)],
                     operadores=(PRINCIPAL, OTRO))
    return min(it.llegada for it in plan(red, "A", "D", hora="09:55").itinerarios)


def _llegada_con(carpeta: Path, medias: tuple[str, ...]) -> int:
    """Mejor llegada de A a D con A -> X (L1), X -> Y (las líneas de `medias`) e Y -> D (L3).

    M llega a Y a las 10:30 y permite coger la L3 de las 10:33. G, del otro operador, llega 1 min antes con
    5 min de margen: solo permite la de las 11:33. El mismo caso, en app/tests/raptor.test.mjs.

    Parámetros:
        carpeta: dónde escribir el GTFS.
        medias: "MUN:M", "OTR:G" o las 2.
    """
    viajes = [("MUN:L1", "A", "10:00", "X", "10:10"), ("MUN:M", "X", "10:20", "Y", "10:30"), ("OTR:G", "X", "10:20", "Y", "10:29"),
              ("MUN:L3", "Y", "10:33", "D", "10:55"), ("MUN:L3", "Y", "11:33", "D", "11:55")]
    return _mejor_llegada(carpeta, [v for v in viajes if v[0] in ("MUN:L1", "MUN:L3", *medias)])


@pytest.mark.parametrize("linea, llegada", [("MUN:M", "10:30"), ("OTR:G", "11:30")])
def test_margen_al_subir_a_una_guagua_con_hora_estimada_a_mitad_de_linea(tmp_path, linea, llegada):
    """Se llega a X a las 10:10 y la siguiente pasa a las 10:14: con hora publicada se coge; con
    hora estimada (viene de C), no hay margen y toca la de 1 hora después."""
    assert _mejor_llegada(tmp_path / "s", [
        ("MUN:L1", "A", "10:00", "X", "10:10"), (linea, "C", "10:04", "X", "10:14", "D", "10:30"),
        (linea, "C", "11:04", "X", "11:14", "D", "11:30")]) == h(llegada)


def test_margen_estimado_pierde_el_enlace_justo(tmp_path):
    """Solo con la línea de hora estimada se pierde la L3 de las 10:33; solo con la de hora publicada, no."""
    assert _llegada_con(tmp_path / "g", ("OTR:G",)) == h("11:55")
    assert _llegada_con(tmp_path / "m", ("MUN:M",)) == h("10:55")


@pytest.mark.xfail(strict=True, raises=AssertionError,
                   reason="Fallo conocido B11: RAPTOR guarda solo la llegada más temprana, sin contar el margen de trasbordo")
def test_linea_estimada_en_el_medio_no_tapa_un_enlace_mejor(tmp_path):
    """Con las 2 líneas se tiene que llegar igual de pronto que sin la de hora estimada."""
    assert _llegada_con(tmp_path / "2", ("MUN:M", "OTR:G")) == h("10:55")
