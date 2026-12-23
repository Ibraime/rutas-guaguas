"""Tests del calendario: mapeo de festivos por día de la semana y festivos en domingo."""

from __future__ import annotations

from datetime import date, timedelta

import pytest

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.raptor_ref.calendario import Calendario


def fila(sid: str, dias: str) -> dict[str, str]:
    """Fila de calendar.txt para 2026-2027.

    Parámetros:
        sid: service_id.
        dias: 7 caracteres 0/1 de lunes a domingo, p. ej. "1111100".
    """
    nombres = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    f = {n: d for n, d in zip(nombres, dias)}
    f.update(service_id=sid, start_date="20260101", end_date="20271231")
    return f


@pytest.fixture
def cal():
    """Calendario parecido al de Municipales.

    LA laborables, SA sábados, FE domingos, TD todos los días.
    Festivos de referencia: jueves 2026-01-01 (quita LA y TD, añade FE) y sábado
    2026-08-15 (quita SA y TD, añade FE). Festivos extra: domingo 2027-05-30,
    jueves 2027-03-25 y miércoles 2027-01-06 (sin precedentes en miércoles).
    """
    filas = [fila("LA", "1111100"), fila("SA", "0000010"), fila("FE", "0000001"), fila("TD", "1111111")]
    exc = [
        {"service_id": "LA", "date": "20260101", "exception_type": "2"},
        {"service_id": "TD", "date": "20260101", "exception_type": "2"},
        {"service_id": "FE", "date": "20260101", "exception_type": "1"},
        {"service_id": "SA", "date": "20260815", "exception_type": "2"},
        {"service_id": "TD", "date": "20260815", "exception_type": "2"},
        {"service_id": "FE", "date": "20260815", "exception_type": "1"},
    ]
    return Calendario(filas, exc, [date(2027, 5, 30), date(2027, 3, 25), date(2027, 1, 6)])


def activos(cal: Calendario, dia: date) -> set[str]:
    """Conjunto de service_id activos un día.

    Parámetros:
        cal: calendario.
        dia: día de servicio.
    """
    return {s for s, a in zip(cal.service_ids, cal.servicios_activos(dia)) if a}


def test_festivo_en_domingo_no_quita_servicios_dominicales(cal):
    """Domingo 2027-05-30 sin precedentes en domingo: TD sigue (igual que un domingo normal)."""
    assert activos(cal, date(2027, 5, 30)) == activos(cal, date(2027, 5, 23)) == {"FE", "TD"}
    assert "domingo" in cal.mapeo_para(date(2027, 5, 30))[1]


def test_festivo_en_jueves_usa_precedente_del_jueves(cal):
    """Jueves 2027-03-25: se aplica lo del jueves 2026-01-01 (fuera LA y TD, entra FE)."""
    assert activos(cal, date(2027, 3, 25)) == {"FE"}
    assert "mismo día" in cal.mapeo_para(date(2027, 3, 25))[1]


def test_festivo_sin_precedentes_usa_mapeo_general(cal):
    """Miércoles 2027-01-06: sin festivos en miércoles en el GTFS, se usa el mapeo general."""
    assert activos(cal, date(2027, 1, 6)) == {"FE"}
    assert "general" in cal.mapeo_para(date(2027, 1, 6))[1]


RUTA_REAL = ruta_proyecto(cargar_config()["rutas"]["gtfs"]) / "municipales"


@pytest.mark.datos_reales
@pytest.mark.skipif(not (RUTA_REAL / "calendar.txt").exists(), reason="sin GTFS de Municipales")
def test_dia_de_canarias_2027_en_domingo_con_datos_reales():
    """Con el GTFS real, el domingo 2027-05-30 circula al menos lo de un domingo normal."""
    from pipeline.raptor_ref.datos import _leer_csv

    cal = Calendario(
        _leer_csv(RUTA_REAL / "calendar.txt"),
        _leer_csv(RUTA_REAL / "calendar_dates.txt"),
        [date(2027, 5, 30)],
    )
    festivo = activos(cal, date(2027, 5, 30))
    domingo_normal = activos(cal, date(2027, 5, 30) - timedelta(days=7))
    assert domingo_normal <= festivo
    assert {"DJ", "TD", "FE"} <= festivo
