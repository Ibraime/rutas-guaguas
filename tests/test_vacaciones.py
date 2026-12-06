"""Tests del calendario escolar (periodos con y sin fecha de fin)."""

from __future__ import annotations

from datetime import date

from pipeline.vacaciones import comprobar_vacaciones, leer_vacaciones


def _csv(tmp_path, filas: str):
    """Escribe un CSV de vacaciones con cabecera y las filas dadas.

    Parámetros:
        tmp_path: carpeta temporal.
        filas: líneas CSV sin cabecera.
    """
    ruta = tmp_path / "vacaciones.csv"
    ruta.write_text("# comentario\nfecha_inicio,fecha_fin,descripcion,fuente\n" + filas, encoding="utf-8")
    return ruta


def test_periodo_sin_fin_es_provisional_y_avisa(tmp_path):
    """El verano sin fecha de fin se aplica hasta el 31/08 y genera aviso."""
    ruta = _csv(tmp_path, "2026-12-23,2027-01-08,Navidad,x\n2027-06-24,,Verano,x\n")
    periodos = leer_vacaciones(ruta, "08-31")
    assert [(p.inicio, p.fin, p.provisional) for p in periodos] == [
        (date(2026, 12, 23), date(2027, 1, 8), False), (date(2027, 6, 24), date(2027, 8, 31), True)]
    avisos = comprobar_vacaciones(ruta, date(2026, 11, 25))
    assert len(avisos) == 1 and "SIN fecha de fin" in avisos[0]


def test_sin_vacaciones_futuras_avisa(tmp_path):
    """Si todos los periodos ya pasaron, falta el calendario del curso siguiente."""
    ruta = _csv(tmp_path, "2026-12-23,2027-01-08,Navidad,x\n")
    assert any("curso siguiente" in a for a in comprobar_vacaciones(ruta, date(2027, 2, 1)))
    assert comprobar_vacaciones(ruta, date(2026, 11, 25)) == []


def test_csv_real_del_proyecto_se_lee():
    """El datos/vacaciones_escolares.csv del proyecto tiene Navidad, Semana Santa y verano pendiente."""
    from pathlib import Path

    periodos = leer_vacaciones(Path(__file__).parent.parent / "datos" / "vacaciones_escolares.csv")
    assert [p.descripcion.split(" ")[0] for p in periodos] == ["Navidad", "Semana", "Verano"]
    assert periodos[-1].provisional
