"""Tests del script de actualización del móvil (pipeline/actualizar_movil.py): pasos y orden."""

from __future__ import annotations

from pathlib import Path

from pipeline import operadores
from pipeline.actualizar_movil import pasos
from pipeline.pruebas import casos_al_dia
from pipeline.pruebas import pasos as pasos_pruebas

RAIZ = Path(__file__).resolve().parent.parent


def _modulos(lista: list[tuple[str, list[str]]]) -> list[str]:
    """Módulos de los pasos, en orden.

    Args:
        lista: resultado de pasos().
    """
    return [m[0] for _, m in lista]


def test_orden_completo():
    """Descargas, después lo que depende de ellas, y la app al final (instalando)."""
    lista = pasos(sin_mapa=False, sin_instalar=False)
    propios = [m[0] for _, f in operadores.enganches("pasos_descarga") for _, m in f()]   # de los operadores adicionales
    assert _modulos(lista) == ["pipeline.fase0", *propios, "pipeline.descargar_osm",
                               "pipeline.fase2", "pipeline.exportar_sitios", "pipeline.extraer_mapa",
                               "pipeline.exportar_app", "pipeline.app_android"]
    assert lista[-1][1] == ["pipeline.app_android"]


def test_opciones():
    """--sin-mapa quita el fondo; --sin-instalar compila sin instalar."""
    lista = pasos(sin_mapa=True, sin_instalar=True)
    assert "pipeline.extraer_mapa" not in _modulos(lista)
    assert lista[-1][1] == ["pipeline.app_android", "--sin-instalar"]


def test_no_toca_lo_publicado():
    """Ningún paso lanza servir_app (datos/publicar es lo que sirve el puerto 8770)."""
    assert all("servir_app" not in m for m in _modulos(pasos(False, False)))


def test_bat_lanza_el_script():
    """actualizar_movil.bat (doble clic) lanza el módulo con el Python del entorno virtual."""
    bat = (RAIZ / "actualizar_movil.bat").read_text(encoding="utf-8")
    assert r'".venv\Scripts\python.exe" -m pipeline.actualizar_movil' in bat
    assert "pause" in bat  # la ventana no se cierra sin dejar leer el resumen


def test_sin_casos_de_referencia_y_la_suite_completa_los_regenera(tmp_path):
    """actualizar_movil no calcula los casos (5 min); la suite completa los regenera si son de otro paquete."""
    assert "pipeline.casos_referencia" not in _modulos(pasos(False, False))
    (tmp_path / "referencia").mkdir()
    assert casos_al_dia(tmp_path)  # sin paquete: nada que comparar
    (tmp_path / "red.json").write_text('{"sha256": "abc"}', encoding="utf-8")
    assert not casos_al_dia(tmp_path)  # paquete sin casos
    casos = tmp_path / "referencia" / "casos_reales.json"
    casos.write_text('{"paquete_sha256": "viejo"}', encoding="utf-8")
    assert not casos_al_dia(tmp_path)
    casos.write_text('{"paquete_sha256": "abc"}', encoding="utf-8")
    assert casos_al_dia(tmp_path)
    nombres = lambda l: [o[2] if len(o) > 2 else o[0] for _, o, _ in l]  # noqa: E731
    assert nombres(pasos_pruebas(True, True))[0] == "pipeline.casos_referencia"
    assert "pipeline.casos_referencia" not in nombres(pasos_pruebas(True, False)) + nombres(pasos_pruebas(False, True))
