"""Tests del exportador de la PWA (fase 4, paso 1): paquete binario + manifiesto.

Con la red sintética (tests/datos/red_sintetica) y, si existe, con el GTFS unificado real.
"""

from __future__ import annotations

import gzip
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path

import pytest

from pipeline.casos_referencia import OTRO
from pipeline.exportar_app import (
    AVISO_FESTIVO, AVISO_FESTIVO_DEDUCIDO, AVISO_FESTIVOS_LOCALES, AVISO_VACACIONES_PROVISIONALES,
    ErrorExportacion, escribir_paquete, exportar_red, leer_paquete, textos_aviso,
)
from pipeline.operadores import PRINCIPAL
from pipeline.raptor_ref.datos import cargar_red
from pipeline.raptor_ref.geo import haversine_m
from pipeline.raptor_ref.planificador import agrupar_paradas

RED_DIR = Path(__file__).parent / "datos" / "red_sintetica"
DESDE, HASTA = date(2027, 1, 4), date(2027, 1, 8)   # lunes a viernes, con el festivo del 6
VACACIONES = [{"inicio": "2027-01-07", "fin": "2027-01-07", "descripcion": "prueba", "provisional": True}]
# El texto del aviso de vacaciones lo pone el operador que las tiene
CON_VACACIONES = replace(OTRO, textos={"vacaciones_provisionales": "Vacaciones de Otra sin confirmar."})


@pytest.fixture(scope="module")
def paquete(tmp_path_factory):
    """Red sintética exportada y leída de vuelta: (red, manifiesto, arrays, resultado, carpeta)."""
    red = cargar_red(RED_DIR, RED_DIR / "festivos_extra.csv", 500, 4.5, 1.3, operadores=(PRINCIPAL, CON_VACACIONES))
    carpeta = tmp_path_factory.mktemp("app")
    res = exportar_red(red, carpeta, {"ventana_s": 1800}, DESDE, HASTA, [], VACACIONES, {}, 600)
    manifiesto, arrays = leer_paquete(carpeta)
    return red, manifiesto, arrays, res, carpeta


def test_arrays_iguales_a_la_red(paquete):
    """Los arrays leídos del binario son los de la Red de Python (salidas = llegada + diferencia)."""
    red, m, a, _, _ = paquete
    for nombre in ("ruta_linea", "ruta_paradas_ini", "ruta_n_paradas", "ruta_paradas", "ruta_estimada",
                   "ruta_margen", "ruta_margen_llegada", "ruta_viajes_ini", "ruta_n_viajes", "viaje_servicio",
                   "viaje_horas_ini", "llegadas", "parada_rutas_ini", "parada_rutas_n", "parada_rutas_ruta",
                   "parada_rutas_pos", "transb_ini", "transb_n", "transb_destino", "transb_seg"):
        assert a[nombre] == list(getattr(red, nombre)), nombre
    assert [l + d for l, d in zip(a["llegadas"], a["salida_menos_llegada"])] == red.salidas
    assert [m["destinos"][i] for i in a["viaje_destino"]] == red.viaje_destino
    assert m["paradas"]["ids"] == red.stop_ids and m["lineas"]["nombres"] == red.linea_nombres
    assert a["stop_lat"] == red.stop_lat and a["stop_lon"] == red.stop_lon   # exactas (Float64)
    assert [m["operadores"][i] for i in a["linea_operador"]] == red.linea_operador


def _activos(m, a, dia: date) -> list[bool]:
    """Servicios activos de un día según el mapa de bits del paquete.

    Parámetros:
        m: manifiesto.
        a: arrays.
        dia: fecha.
    """
    c = m["calendario"]
    fila = (dia - date.fromisoformat(c["primer_dia"])).days
    b = a["servicios_por_dia"][fila * c["bytes_por_dia"]:(fila + 1) * c["bytes_por_dia"]]
    return [bool(b[s // 8] >> (s % 8) & 1) for s in range(len(c["service_ids"]))]


def test_calendario_por_fecha_igual_al_de_python(paquete):
    """El día anterior al rango, todos los del rango y el siguiente coinciden con Calendario."""
    red, m, a, res, _ = paquete
    assert m["calendario"]["primer_dia"] == "2027-01-03" and m["calendario"]["dias"] == 7 == res.dias
    d = DESDE - timedelta(days=1)
    while d <= HASTA + timedelta(days=1):
        assert _activos(m, a, d) == red.calendario.servicios_activos(d), d
        d += timedelta(days=1)
    # El festivo del miércoles 6 (deducido): LA no circula y FE sí
    assert _activos(m, a, date(2027, 1, 6)) == [False, True]


def test_avisos_por_fecha(paquete):
    """Festivo deducido, festivos locales sin confirmar y vacaciones provisionales."""
    _, m, a, _, _ = paquete
    primero = date.fromisoformat(m["calendario"]["primer_dia"])

    def aviso(d):
        """Bits de aviso de un día."""
        return a["avisos_fecha"][(d - primero).days]

    assert aviso(date(2027, 1, 5)) == AVISO_FESTIVOS_LOCALES   # después de la última excepción (2026-01-01)
    assert aviso(date(2027, 1, 6)) == AVISO_FESTIVO | AVISO_FESTIVO_DEDUCIDO | AVISO_FESTIVOS_LOCALES
    assert aviso(date(2027, 1, 7)) == AVISO_FESTIVOS_LOCALES | AVISO_VACACIONES_PROVISIONALES
    assert set(m["avisos_fecha"]) == {"1", "2", "4", "8"} and m["avisos_fecha"]["8"] == "Vacaciones de Otra sin confirmar."


def test_sin_operador_con_vacaciones_no_hay_texto_de_ese_aviso():
    """Con un solo operador, el manifiesto no lleva el aviso de las vacaciones escolares."""
    red = cargar_red(RED_DIR, None, 500, 4.5, 1.3, operadores=(PRINCIPAL,))
    assert set(textos_aviso(red)) == {"1", "2", "4"}


def test_vecindad_y_agrupacion_como_python(paquete):
    """La vecindad a 600 m es exacta y agrupar con ella da los mismos grupos que agrupar_paradas."""
    red, _, a, _, _ = paquete
    n = len(red.stop_ids)
    vecinos = [set(a["lugar_vecinos"][a["lugar_vecinos_ini"][i]:a["lugar_vecinos_ini"][i] + a["lugar_vecinos_n"][i]])
               for i in range(n)]
    for i in range(n):
        esperados = {j for j in range(n) if j != i and haversine_m(red.stop_lat[i], red.stop_lon[i],
                                                                     red.stop_lat[j], red.stop_lon[j]) <= 600}
        assert vecinos[i] == esperados

    def agrupar(paradas):
        """Enlace completo con la vecindad precalculada (lo que hará el JS)."""
        grupos = []
        for s in paradas:
            for g in grupos:
                if all(t in vecinos[s] for t in g):
                    g.append(s)
                    break
            else:
                grupos.append([s])
        return grupos

    todas = list(range(n))
    assert agrupar(todas) == agrupar_paradas(red, todas, [], 600)


def test_paquete_determinista_y_comprimido(paquete, tmp_path):
    """La misma red da el mismo binario (y el mismo .gz); el .gz descomprime al .bin."""
    red, m, _, res, carpeta = paquete
    exportar_red(red, tmp_path, {"ventana_s": 1800}, DESDE, HASTA, [], VACACIONES, {}, 600)
    assert (tmp_path / "red.bin").read_bytes() == (carpeta / "red.bin").read_bytes()
    assert (tmp_path / "red.bin.gz").read_bytes() == (carpeta / "red.bin.gz").read_bytes()
    assert gzip.decompress((carpeta / "red.bin.gz").read_bytes()) == (carpeta / "red.bin").read_bytes()
    assert all(x["desplazamiento"] % 8 == 0 for x in m["arrays"])
    assert res.bytes_bin == len((carpeta / "red.bin").read_bytes())


def test_aviso_datos_opcional(paquete, tmp_path):
    """El aviso para actualizar los datos solo va en el manifiesto si se pasa."""
    red, m, _, _, _ = paquete
    assert "aviso_datos" not in m
    exportar_red(red, tmp_path, {"ventana_s": 1800}, DESDE, HASTA, [], VACACIONES, {}, 600,
                 aviso_datos={"antiguos_dias": 30, "fin_dias": 14})
    assert leer_paquete(tmp_path)[0]["aviso_datos"] == {"antiguos_dias": 30, "fin_dias": 14}


def test_valor_fuera_de_rango_y_binario_alterado(tmp_path):
    """Un valor que no cabe en su tipo da error; un binario modificado no pasa el SHA-256."""
    with pytest.raises(ErrorExportacion, match="fuera de u8"):
        escribir_paquete(tmp_path, [("x", "u8", [1, 256])], [], {})
    escribir_paquete(tmp_path, [("x", "u16", [1, 2, 3])], [], {})
    assert leer_paquete(tmp_path)[1]["x"] == [1, 2, 3]
    datos = bytearray((tmp_path / "red.bin").read_bytes())
    datos[0] ^= 1
    (tmp_path / "red.bin").write_bytes(bytes(datos))
    with pytest.raises(ErrorExportacion, match="SHA-256"):
        leer_paquete(tmp_path)


@pytest.mark.datos_reales
def test_exportacion_real(tmp_path, red_unificada):
    """Con el GTFS unificado real: el paquete se lee, su calendario coincide y ocupa poco."""
    from pipeline.config import cargar_config
    from pipeline.exportar_app import exportar

    config = cargar_config()
    config = dict(config, rutas=dict(config["rutas"], app=str(tmp_path)))
    red = red_unificada  # la misma red que cargaría exportar() (fixture de sesión, conftest.py)
    res = exportar(config, hoy=date(2026, 12, 1), red=red)
    m, a = leer_paquete(tmp_path)
    assert res.bytes_gz + res.bytes_json_gz < 1.5 * 1024 * 1024
    assert len(a["llegadas"]) == res.recuentos["horas"] > 100_000 * len(m["operadores"])
    # Días del aviso para actualizar los datos, de [app] de config.toml (solo presentación)
    assert m["aviso_datos"] == {"antiguos_dias": config["app"]["aviso_antiguos_dias"], "fin_dias": config["app"]["aviso_fin_dias"]}
    for d in (date(2026, 12, 8), date(2026, 12, 25), date(2027, 1, 6), date(2027, 7, 15)):
        assert _activos(m, a, d) == red.calendario.servicios_activos(d), d
    # Exportar otro día solo cambia el rango de consulta: mismo binario, y las fechas fijas de
    # los casos de referencia (aunque ya hayan pasado) siguen en el calendario
    exportar(config, hoy=date(2027, 2, 1), red=red)
    m2, a2 = leer_paquete(tmp_path)
    assert m2["rango"]["desde"] == "2027-02-01" and m2["sha256"] == m["sha256"]
    assert _activos(m2, a2, date(2026, 12, 3)) == red.calendario.servicios_activos(date(2026, 12, 3))
