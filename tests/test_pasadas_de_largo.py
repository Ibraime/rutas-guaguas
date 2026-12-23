"""Rutas que se pasan de largo y vuelven, como "12 + 2" (bajarse_antes y quitar_pasadas_de_largo de
planificador.py). Los mismos casos, en app/tests/pasadas_de_largo.test.mjs.

Red de casos_referencia.red_de_vuelta(): la L1 va de A (8:00) a C (8:10) por B (8:05) y la L9 vuelve de C a
N, entre B y C. El destino está en N o en un punto junto a ella, a 2 min andando de B. Por la tarde
(15:00), lo mismo con un plan B: la L10, que llega junto a C, y la L9 siguiente.
"""

from __future__ import annotations

from dataclasses import replace
from datetime import date

import pytest

from pipeline.casos_referencia import _params_sinteticos, red_de_vuelta
from pipeline.raptor_ref.planificador import (
    Opciones, bajarse_antes, lugar_de_coordenadas, lugar_de_paradas, planificar, quitar_pasadas_de_largo, segundos_al_destino, seleccionar,
)
from pipeline.raptor_ref.raptor import DIA, Itinerario, Tramo

PUNTO_N = (28.1001, -15.3886)
T_A, T_B, T_C = (8 * 3600 + 300 * i for i in range(3))
MARTES = date(2026, 11, 24)


def _destino(red, punto: bool = True):
    """Lugar de destino: el punto junto a N, o la parada N.

    Parámetros:
        red: de red_de_vuelta().
        punto: True para el punto.
    """
    return lugar_de_coordenadas(red, *PUNTO_N, "punto", _params_sinteticos()) if punto else lugar_de_paradas(red, [red.stop_ids.index("N")], "N")


def _andando(red) -> tuple[int, int]:
    """Segundos andando desde B y desde N hasta el punto. red: de red_de_vuelta()."""
    al_destino = segundos_al_destino(red, _destino(red))
    return al_destino(red.stop_ids.index("B")), al_destino(red.stop_ids.index("N"))


def _bajarse_antes(red, llega_n: int, punto: bool = True, max_tramo: int = 1200, viaje: int = 0, dia: int = 0,
                   sube: int = 0, baja: int = 2, **params) -> str | None:
    """bajarse_antes() de la ruta A -L1-> C -L9-> N y andando hasta el destino.

    Parámetros:
        red: de red_de_vuelta().
        llega_n: hora a la que la L9 llega a N (s).
        punto: destino en el punto (si no, en la parada N, sin andar al final).
        max_tramo: máximo andando del usuario (s).
        viaje, dia: viaje de la L1 (0 = 8:00, 1 = 8:08, 4 = 24:20) y su día (-1 = el anterior).
        sube, baja: posiciones en las que se sube y se baja de la L1.
        params: campos de Parametros que cambian (sust_*).
    """
    ruta = next(r for r, l in enumerate(red.ruta_linea) if red.linea_nombres[l] == "L1")
    v, C, N = red.ruta_viajes_ini[ruta] + viaje, red.stop_ids.index("C"), red.stop_ids.index("N")
    sal, lleg = red.salida(v, sube) + dia * DIA, red.llegada(v, baja) + dia * DIA
    tramos = [Tramo("guagua", red.parada_de_ruta(ruta, sube), red.parada_de_ruta(ruta, baja), sal, lleg, ruta=ruta,
                    linea=red.ruta_linea[ruta], viaje=v, dia=dia, pos_subida=sube, pos_bajada=baja),
              Tramo("guagua", C, N, lleg, llega_n, linea=red.linea_nombres.index("L9"))]
    if punto:
        tramos.append(Tramo("andar", N, -1, llega_n, llega_n + _andando(red)[1]))
    return bajarse_antes(red, segundos_al_destino(red, _destino(red, punto)), Itinerario(tramos),
                         replace(_params_sinteticos(), **params), max_tramo)


def _plan(red, punto: bool, fecha: date, hora: int, **opciones):
    """Consulta completa de A al destino.

    Parámetros:
        red: de red_de_vuelta().
        punto: destino en el punto (si no, en N).
        fecha, hora: de la consulta (hora en segundos).
        opciones: de Opciones.
    """
    return planificar(red, lugar_de_paradas(red, [red.stop_ids.index("A")], "A"), _destino(red, punto), fecha, hora,
                      _params_sinteticos(), Opciones(**opciones))


def _lineas(red, its) -> list[str]:
    """Líneas de cada ruta ("L1 > L9"). red: red; its: itinerarios."""
    return [" > ".join(red.linea_nombres[t.linea] for t in it.guaguas) for it in its]


@pytest.mark.parametrize("punto", [True, False])
def test_se_quita_y_sale_la_que_la_sustituye(punto):
    """Con destino en un punto y en una parada: sale la L1 bajándose en B y no la L1 > L9."""
    red = red_de_vuelta()
    plan = _plan(red, punto, MARTES, T_A - 300)
    assert _lineas(red, plan.itinerarios) == ["L1"]
    fuera = [d for d in plan.descartadas if d.motivo == "sustituible"]
    assert _lineas(red, [d.itinerario for d in fuera]) == ["L1 > L9"]
    assert fuera[0].frente_a is plan.itinerarios[0]
    assert red.stop_ids[plan.itinerarios[0].guaguas[0].hasta] == "B"
    assert fuera[0].detalle == ("la L9 sobra: bajándose antes de la L1, en Plaza Bravo, se llega andando 2 min, "
                                "11 min antes y 2 min más de andar")


def test_no_se_quita_fuera_de_los_limites():
    """Cada límite, en su último segundo: llegar 2 min más tarde, 3 min más de andar y el máximo andando
    (el de la regla y el del usuario)."""
    red = red_de_vuelta()
    de_b, de_n = _andando(red)
    assert 0 < de_b - de_n <= 180
    justo = T_B + de_b - de_n - 120   # la L9 llega 2 min antes que bajándose en B
    assert _bajarse_antes(red, justo) and _bajarse_antes(red, justo - 1) is None
    assert _bajarse_antes(red, T_C + 480, sust_extra_s=de_b - de_n)
    assert _bajarse_antes(red, T_C + 480, sust_extra_s=de_b - de_n - 1) is None
    assert _bajarse_antes(red, T_C + 480, max_tramo=de_b) and _bajarse_antes(red, T_C + 480, max_tramo=de_b - 1) is None
    assert _bajarse_antes(red, T_C + 480, sust_max_s=de_b) and _bajarse_antes(red, T_C + 480, sust_max_s=de_b - 1) is None


def test_la_linea_recta_no_cuenta():
    """Sin un camino real de B al destino (B fuera del grafo, sin grafo, o sin camino entre paradas) no se quita."""
    red = red_de_vuelta(con_camino=False)
    assert _bajarse_antes(red, T_C + 480) and _bajarse_antes(red, T_C + 480, punto=False) is None
    assert "L1 > L9" in _lineas(red, _plan(red, False, MARTES, T_A - 300).itinerarios)
    red.peatonal_nodo[red.stop_ids.index("B")] = -1
    assert _bajarse_antes(red, T_C + 480) is None


def test_solo_paradas_entre_la_subida_y_la_bajada():
    """B no sirve si es donde se sube a la L1, ni si es donde se baja."""
    red = red_de_vuelta()
    assert _bajarse_antes(red, T_C + 480, punto=False)
    assert _bajarse_antes(red, T_C + 480, punto=False, sube=1) is None
    assert _bajarse_antes(red, T_C + 480, punto=False, baja=1) is None


def test_hora_de_ese_viaje_en_esa_parada():
    """La hora en B es la del viaje de la ruta, también en uno del día anterior pasada la medianoche."""
    red = red_de_vuelta()
    # Bajándose en B se llega 118 s después: como mucho 2 min más tarde que la ruta
    for viaje, dia, en_b in ((0, 0, T_B), (1, 0, T_B + 480), (4, 0, DIA + 1500), (4, -1, 1500)):
        justo = en_b + 118 - 120
        assert _bajarse_antes(red, justo, punto=False, viaje=viaje, dia=dia), (viaje, dia)
        assert _bajarse_antes(red, justo - 1, punto=False, viaje=viaje, dia=dia) is None, (viaje, dia)
    for fecha, hora in ((MARTES, 86_100), (date(2026, 11, 25), 600)):   # a las 23:55 y a las 0:10
        plan = _plan(red, False, fecha, hora)
        assert [x for x in _lineas(red, plan.itinerarios) if x] == ["L1"]
        assert any("Plaza Bravo, se llega andando 2 min, 12 min antes" in d.detalle for d in plan.descartadas)


def _it(lineas: list[int], llegada: int, andar: int) -> Itinerario:
    """Ruta inventada que sale a las 8:00 (sin red).

    Parámetros:
        lineas: líneas, en orden.
        llegada: hora de llegada (s).
        andar: segundos andando al final.
    """
    n = len(lineas)
    tramos = [Tramo("guagua", i, i + 1, T_A + i, T_A + i + 1 if i + 1 < n else llegada - andar, linea=l) for i, l in enumerate(lineas)]
    return Itinerario(tramos + [Tramo("andar", n, -1, llegada - andar, llegada)])


def test_solo_se_quita_si_sale_la_que_la_sustituye():
    """La sustituta tiene que salir en la lista, con las primeras líneas de la ruta y dentro de los límites."""
    p = _params_sinteticos()

    def quitar(*its):
        """Posiciones de las rutas que se quitan de la lista. its: rutas, en orden."""
        quedan, desc = quitar_pasadas_de_largo(list(its), p, lambda it: "sobra")
        fuera = [d.itinerario for d in desc]
        assert [x for x in its if not any(x is f for f in fuera)] == quedan
        return [i for i, x in enumerate(its) if any(x is f for f in fuera)]
    primera, vuelta = _it([5], T_C, 60), _it([12, 2], T_C + 300, 60)
    assert quitar(primera, vuelta, _it([12], T_C + 420, 240)) == [1]
    assert quitar(primera, vuelta) == []
    assert quitar(primera, vuelta, _it([12], T_C + 421, 240)) == []     # llega 1 s más tarde del límite
    assert quitar(primera, vuelta, _it([12], T_C + 420, 241)) == []     # anda 1 s más del límite
    assert quitar(primera, vuelta, _it([2], T_C + 300, 60), _it([25], T_C + 300, 60)) == []   # otras líneas
    # Todo andando no es una sustituta
    assert quitar(primera, vuelta, Itinerario([Tramo("andar", -1, -1, T_A, T_C)], solo_andando=True)) == []
    # Lo que diga bajarse_antes() también hace falta
    assert quitar_pasadas_de_largo([primera, vuelta, _it([12], T_C, 60)], p, lambda it: None)[1] == []


def test_la_unica_que_llega_antes_no_se_quita():
    """La única que llega antes no se quita, aunque la sustituta llegue solo 1 s más tarde, ni la 1.ª ni después."""
    p, sobra = _params_sinteticos(), lambda it: "sobra"
    vuelta, directa, otra = _it([12, 2], T_C, 60), _it([12], T_C + 1, 60), _it([5], T_C + 60, 30)
    assert quitar_pasadas_de_largo([vuelta, directa], p, sobra)[1] == []
    assert quitar_pasadas_de_largo([otra, vuelta, directa], p, sobra)[1] == []
    assert len(quitar_pasadas_de_largo([_it([5], T_C, 90), vuelta, directa], p, sobra)[1]) == 1
    assert len(quitar_pasadas_de_largo([otra, vuelta, _it([12], T_C, 60)], p, sobra)[1]) == 1


def test_la_primera_opcion_se_quita():
    """La 1.ª opción se quita como las demás: con la que la sustituye en la lista, y pasa a ser la 1.ª la siguiente."""
    p, sobra = _params_sinteticos(), lambda it: "sobra"
    vuelta, directa, otra = _it([12, 2], T_C, 60), _it([12], T_C, 120), _it([5], T_C + 60, 90)
    quedan, desc = quitar_pasadas_de_largo([vuelta, otra, directa], p, sobra)
    assert quedan == [otra, directa] and [(d.itinerario, d.frente_a) for d in desc] == [(vuelta, directa)]
    assert quitar_pasadas_de_largo([vuelta, otra], p, sobra)[1] == []                        # sin sustituta
    assert quitar_pasadas_de_largo([vuelta, otra, directa], p, lambda it: None)[1] == []


@pytest.mark.parametrize("orden", ["andar", "llegada", "trasbordos"])
def test_el_plan_b_parte_de_la_primera_que_queda(orden):
    """L1 > L9 es la que menos anda: se quita, sale primera la L1 y la L10 > L9 entra como plan B (con la
    L1 > L9 de 1.ª opción no entraría, por la L9)."""
    red = red_de_vuelta()
    plan = _plan(red, False, MARTES, 15 * 3600 - 300, orden=orden)
    assert _lineas(red, [it for it in plan.itinerarios if it.guaguas]) == ["L1", "L10 > L9"]
    assert plan.itinerarios[0].guaguas
    fuera = next(d for d in plan.descartadas if "bajándose antes" in d.detalle)
    assert _lineas(red, [fuera.itinerario]) == ["L1 > L9"] and fuera.frente_a is plan.itinerarios[0]
    # Con un máximo andando de 1 min no hay sustituta: se queda la 1.ª y su plan B no lleva la L9
    plan = _plan(red, False, MARTES, 15 * 3600 - 300, orden=orden, max_tramo_andar_min=1)
    assert _lineas(red, plan.itinerarios) == ["L1 > L9"]


def test_seleccionar_con_plan_b_y_la_primera_que_sobra():
    """seleccionar(): el plan B no lleva líneas de la 1.ª que queda, y puede llevar las de la que se quita. Si la
    que sobra es la única que llega antes, se queda la 1.ª y el plan B es el de ella."""
    p, o = _params_sinteticos(), Opciones(orden="andar")

    def elegir(llega: int) -> list[tuple[int, ...]]:
        """Líneas de las rutas elegidas si la 12 directa llega a esa hora. llega: segundos."""
        its = [_it([12, 2], T_C, 60), _it([12], llega, 120)]
        plan_b = [_it([45, 2], T_C + 600, 200), _it([45, 12], T_C + 600, 210), _it([45, 17], T_C + 600, 220)]
        mostrados = seleccionar(its, T_A, p, o, 1200, candidatos_b=plan_b,
                                pasada_de_largo=lambda it: "sobra" if it.guaguas[0].linea == 12 else None)[0]
        return [tuple(t.linea for t in it.guaguas) for it in mostrados]
    assert elegir(T_C) == [(12,), (45, 2), (45, 17)]
    assert elegir(T_C + 1) == [(12, 2), (45, 17), (12,)]


def test_una_sustituta_no_se_quita_despues():
    """De menos a más guaguas: si a la de 2 la sustituye la de 1, la de 3 solo se quita si la de 1 le vale."""
    p, sobra = _params_sinteticos(), lambda it: "sobra"
    una, dos, tres = _it([1], T_C, 60), _it([1, 2], T_C + 60, 60), _it([1, 2, 3], T_C + 120, 60)
    quedan, desc = quitar_pasadas_de_largo([una, tres, dos], p, sobra)
    assert quedan == [una] and [d.itinerario for d in desc] == [dos, tres] and all(d.frente_a is una for d in desc)
    # Si la de 2 se queda (aquí, por lo que dice bajarse_antes()), la sustituta de la de 3 es ella
    desc = quitar_pasadas_de_largo([dos, una, tres], p, lambda it: None if it is dos else "sobra")[1]
    assert [(d.itinerario, d.frente_a) for d in desc] == [(tres, dos)]
    corta = _it([1, 2, 3], T_C + 120, 0)   # anda 1 min menos que la de 2: con la de 1 andaría 4 min más
    una = _it([1], T_C, 240)
    quedan, desc = quitar_pasadas_de_largo([una, _it([1, 2], T_C + 60, 60), corta], p, sobra)
    assert quedan == [una, corta] and len(desc) == 1
