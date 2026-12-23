"""Tests sin red ni Java del módulo pipeline.validar."""

from __future__ import annotations

import pytest

from pipeline import validar


@pytest.mark.parametrize(
    "salida, esperado",
    [
        ('java version "1.8.0_511"\nJava(TM) SE Runtime Environment', 8),
        ('openjdk version "17.0.12" 2024-07-16', 17),
        ('openjdk version "21" 2023-09-19', 21),
        ('openjdk version "25.0.1" 2025-10-21 LTS', 25),
        ("comando no encontrado", None),
    ],
)
def test_version_java(salida, esperado):
    """Interpreta los formatos antiguo (1.x) y moderno de `java -version`."""
    assert validar.version_java(salida) == esperado


def test_resumir_informe_cuenta_y_ordena():
    """Suma totalNotices por severidad y ordena ERROR > WARNING > INFO, luego por total."""
    informe = {
        "notices": [
            {"code": "unused_shape", "severity": "WARNING", "totalNotices": 3},
            {"code": "missing_feed_info", "severity": "INFO", "totalNotices": 1},
            {"code": "fast_travel", "severity": "WARNING", "totalNotices": 40},
            {"code": "duplicate_key", "severity": "ERROR", "totalNotices": 2},
        ]
    }
    por_sev, codigos = validar.resumir_informe(informe)
    assert (por_sev["ERROR"], por_sev["WARNING"], por_sev["INFO"]) == (2, 43, 1)
    assert [c[1] for c in codigos] == ["duplicate_key", "fast_travel", "unused_shape", "missing_feed_info"]


def test_resumir_informe_vacio():
    """Un informe sin avisos da contadores a cero."""
    por_sev, codigos = validar.resumir_informe({"notices": []})
    assert por_sev["ERROR"] == 0 and codigos == []


def test_validar_pendiente_sin_java_ni_jar(tmp_path, monkeypatch):
    """Sin Java válido ni .jar devuelve "pendiente" con instrucciones, sin ejecutar nada."""
    monkeypatch.setattr(validar, "buscar_java", lambda config: (None, [validar.JavaEncontrado("java.exe", 8)]))
    config = {"validador": {"jar": str(tmp_path / "no_existe.jar"), "java_version_minima": 17, "pais": "es", "timeout_s": 1}}
    r = validar.validar_gtfs(config, tmp_path, tmp_path / "out")
    assert r.estado == "pendiente"
    assert "winget install" in r.mensaje and "--descargar-jar" in r.mensaje
