"""Los casos de referencia del router en JS (tests/datos/referencia) están al día con Python.

Si este test falla después de cambiar el router de Python (pipeline/raptor_ref), regenera
los casos con: python -m pipeline.casos_referencia
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

import pytest

from pipeline.casos_referencia import DIR_REFERENCIA, casos_sinteticos


@pytest.fixture(scope="module")
def regenerados(tmp_path_factory) -> Path:
    """Casos sintéticos generados de nuevo en una carpeta temporal."""
    d = tmp_path_factory.mktemp("referencia")
    casos_sinteticos(d)
    return d


@pytest.mark.parametrize("paquete", ["sintetica", "sintetica_margenes", "sintetica_empate", "sintetica_accesos",
                                     "sintetica_peatonal", "sintetica_operadores", "sintetica_vuelta"])
def test_casos_sinteticos_al_dia(regenerados, paquete):
    """Mismo binario (y mismo grafo peatonal, si lo hay) y mismos casos que los guardados en el repo."""
    assert (regenerados / paquete / "red.bin").read_bytes() == (DIR_REFERENCIA / paquete / "red.bin").read_bytes()
    pea = DIR_REFERENCIA / paquete / "peatonal.bin.gz"
    if pea.exists():
        assert gzip.decompress((regenerados / paquete / "peatonal.bin.gz").read_bytes()) == gzip.decompress(pea.read_bytes())
    nuevo = json.loads((regenerados / paquete / "casos.json").read_text(encoding="utf-8"))
    guardado = json.loads((DIR_REFERENCIA / paquete / "casos.json").read_text(encoding="utf-8"))
    assert nuevo == guardado, "casos desfasados: ejecuta python -m pipeline.casos_referencia"


def test_casos_cubren_todos_los_descartes():
    """Entre todos los casos sintéticos aparecen los 10 motivos de descarte."""
    motivos = set()
    for paquete in ("sintetica", "sintetica_margenes", "sintetica_empate", "sintetica_accesos"):
        datos = json.loads((DIR_REFERENCIA / paquete / "casos.json").read_text(encoding="utf-8"))
        for c in datos["casos"]:
            motivos |= {d["motivo"] for d in c["esperado"].get("descartadas", [])}
    assert motivos == {"horizonte", "trasbordos", "andar", "sustituible", "duplicada", "combinacion", "absurda", "dominada",
                       "ventana", "otra_parada"}


@pytest.mark.datos_reales
def test_casos_reales_corresponden_al_paquete():
    """Los casos reales se calcularon con el paquete que hay en datos/app (mismo SHA-256)."""
    from pipeline.config import cargar_config, ruta_proyecto

    app = ruta_proyecto(cargar_config()["rutas"]["app"])
    casos = app / "referencia" / "casos_reales.json"
    if not casos.exists():
        pytest.skip("sin casos reales: ejecuta python -m pipeline.casos_referencia")
    sha = json.loads((app / "red.json").read_text(encoding="utf-8"))["sha256"]
    assert json.loads(casos.read_text(encoding="utf-8"))["paquete_sha256"] == sha


def test_regenerar_sin_cambios_no_toca_el_red_json(tmp_path):
    """Si el red.json nuevo solo cambia en la fecha de generación, se deja el anterior (sin git checkout)."""
    from pipeline.casos_referencia import conservar_si_solo_cambia_la_fecha

    m = tmp_path / "red.json"
    anterior = '{"formato": 1, "generado": "2026-12-02T20:08:29+00:00", "sha256": "abc"}'
    m.write_text('{"formato":1,"generado":"2026-12-06T10:00:00+00:00","sha256":"abc"}', encoding="utf-8")
    assert conservar_si_solo_cambia_la_fecha(m, anterior) and m.read_text(encoding="utf-8") == anterior
    # Con otro cambio (aquí, el binario), se queda el nuevo
    nuevo = '{"formato":1,"generado":"2026-12-06T10:00:00+00:00","sha256":"def"}'
    m.write_text(nuevo, encoding="utf-8")
    assert not conservar_si_solo_cambia_la_fecha(m, anterior) and m.read_text(encoding="utf-8") == nuevo
    assert not conservar_si_solo_cambia_la_fecha(m, None)
