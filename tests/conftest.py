"""Fixtures compartidas entre los archivos de tests."""

import pytest

from pipeline.config import cargar_config, ruta_proyecto


@pytest.fixture(scope="session")
def red_unificada():
    """Red del GTFS unificado real, cargada una sola vez por ejecución (unos 3 s cada carga).

    Es de solo lectura: ningún test ni exportar() la modifican (solo raptor_ref/datos.py la
    construye). Salta el test si no hay GTFS unificado (python -m pipeline.fase2).
    """
    from pipeline.raptor_ref.planificador import cargar_red_desde_config

    config = cargar_config()
    if not (ruta_proyecto(config["rutas"]["gtfs"]) / "unificado" / "stop_times.txt").exists():
        pytest.skip("sin GTFS unificado: ejecuta python -m pipeline.fase2")
    return cargar_red_desde_config(config, "unificado")
