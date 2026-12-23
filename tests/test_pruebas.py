"""Pasos de las suites de tests (pipeline/pruebas.py)."""

from pipeline.pruebas import pasos


def test_suite_rapida_sin_datos_reales_ni_paquete_real():
    """La rápida quita la marca datos_reales y pide a node --test que salte el paquete real."""
    p = pasos(False)
    assert [n for n, _, _ in p] == ["pytest (sin datos_reales)", "node --test (sin paquete real)"]
    assert p[0][1][-2:] == ["-m", "not datos_reales"]
    assert p[1][2] == {"PRUEBAS_RAPIDAS": "1"}


def test_suite_completa_con_todo_y_chrome():
    """La completa lanza todo, sin filtros, y las pruebas de Chrome."""
    p = pasos(True)
    assert all(not extra for _, _, extra in p)
    assert "not datos_reales" not in p[0][1]
    assert p[2][1] == ["node", "app/herramientas/probar_todo.mjs"]
