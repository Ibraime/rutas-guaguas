"""Tests del GTFS unificado (prefijos MUN:/GLB:) y de la carga multioperador en el router."""

from __future__ import annotations

import csv
import shutil
from pathlib import Path

from pipeline.raptor_ref.datos import cargar_red
from pipeline.unificar import unificar

RED = Path(__file__).parent / "datos" / "red_sintetica"


# El router admite varios operadores: se prueba con 2 sintéticos (la versión pública solo usa Municipales)
DOS_OPERADORES = [("municipales", "MUN"), ("global", "GLB")]

def _filas(ruta: Path) -> list[dict[str, str]]:
    """Filas de un CSV.

    Parámetros:
        ruta: fichero.
    """
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def _preparar(tmp_path: Path) -> dict:
    """Crea gtfs/municipales (red sintética) y gtfs/global (1 línea con parada "A" repetida).

    Parámetros:
        tmp_path: carpeta temporal.
    """
    gtfs = tmp_path / "gtfs"
    shutil.copytree(RED, gtfs / "municipales")
    g = gtfs / "global"
    g.mkdir()
    (g / "agency.txt").write_text("agency_id,agency_name,agency_url,agency_timezone\nGLB,Global,https://guaguasglobal.com,Atlantic/Canary\n", encoding="utf-8")
    (g / "stops.txt").write_text("stop_id,stop_name,stop_lat,stop_lon\nA,Parada A de Global,28.1001,-15.4001\nX,Lejos,28.1001,-15.3701\n", encoding="utf-8")
    (g / "routes.txt").write_text("route_id,agency_id,route_short_name,route_long_name,route_type\n1,GLB,1,A - X,3\n", encoding="utf-8")
    (g / "trips.txt").write_text("route_id,service_id,trip_id,trip_headsign\n1,LAB,t1,Lejos\n", encoding="utf-8")
    (g / "stop_times.txt").write_text(
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence,timepoint,x_estimada,x_min_cabecera\n"
        "t1,08:30:00,08:30:00,A,1,1,0,0\nt1,08:40:00,08:40:00,X,2,0,1,40\n", encoding="utf-8")
    (g / "calendar.txt").write_text(
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
        "LAB,1,1,1,1,1,0,0,20260101,20271231\n", encoding="utf-8")
    (g / "calendar_dates.txt").write_text("service_id,date,exception_type\nLAB,20270106,2\n", encoding="utf-8")
    (gtfs / "unificado").mkdir()
    (gtfs / "unificado" / "viejo.txt").write_text("x", encoding="utf-8")
    return {"rutas": {"gtfs": str(gtfs)}}


def test_prefijos_y_columnas_extra(tmp_path):
    """La parada "A" existe en los 2 operadores: queda MUN:A y GLB:A. Las columnas x_*
    de Global aparecen (vacías en Municipales) y no queda ningún fichero antiguo."""
    unificar(_preparar(tmp_path), DOS_OPERADORES)
    u = tmp_path / "gtfs" / "unificado"
    ids = {f["stop_id"] for f in _filas(u / "stops.txt")}
    assert {"MUN:A", "GLB:A"} <= ids
    st = _filas(u / "stop_times.txt")
    assert {f["trip_id"] for f in st if f["x_estimada"] == "1"} == {"GLB:t1"}
    assert any(f["trip_id"] == "MUN:T1a" and f["x_estimada"] == "" for f in st)
    assert {f["agency_id"] for f in _filas(u / "routes.txt")} == {"MUN:P", "GLB:GLB"}
    assert not (u / "viejo.txt").exists()


def test_router_con_unificado_operadores_y_margen(tmp_path):
    """El router separa operadores por prefijo, marca horas estimadas y aplica el margen."""
    unificar(_preparar(tmp_path), DOS_OPERADORES)
    red = cargar_red(tmp_path / "gtfs" / "unificado", None, 500, 4.5, 1.3,
                     umbrales_margen=[(0, 120), (30, 300), (60, 480)])
    l_glb = red.linea_ids.index("GLB:1")
    assert red.linea_operador[l_glb] == "global"
    assert red.linea_operador[red.linea_ids.index("MUN:L1")] == "municipales"
    r = red.ruta_linea.index(l_glb)
    assert not red.es_estimada(r, 0) and red.es_estimada(r, 1)
    assert red.margen_subida(r, 0) == 0          # cabecera: hora publicada, sin margen
    assert red.margen_subida(r, 1) == 300        # 40 min desde cabecera -> 5 min
    # Calendario por operador: la excepción de Global del 6/1/2027 no afecta a Municipales
    cal = red.calendario
    assert {op for op, _ in cal.partes} == {"municipales", "global"}
