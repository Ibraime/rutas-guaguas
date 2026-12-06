"""Comando de la fase 0: descarga + comprobaciones + validación del GTFS de Municipales.

Uso: python -m pipeline.fase0
Código de salida: 0 si todo terminó (aunque haya avisos), 1 si falló la descarga o la extracción.
"""

from __future__ import annotations

import sys
from datetime import date

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.descargar_municipales import ErrorDescarga, ErrorZip, actualizar_municipales
from pipeline.vacaciones import comprobar_vacaciones
from pipeline.validar import validar_gtfs

MAX_CODIGOS_MOSTRADOS = 10


def _titulo(texto: str) -> None:
    """Imprime un encabezado de sección.

    Parámetros:
        texto: título a mostrar.
    """
    print(f"\n== {texto} " + "=" * max(0, 60 - len(texto)))


def main() -> int:
    """Ejecuta la fase 0 completa y muestra el resumen. Devuelve el código de salida."""
    # La consola de Windows puede no estar en UTF-8; evita que una tilde tumbe el programa.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")

    config = cargar_config()

    _titulo("1. Descarga de Guaguas Municipales")
    try:
        res = actualizar_municipales(config)
    except (ErrorDescarga, ErrorZip) as e:
        print(f"ERROR: {e}")
        return 1
    if res.sin_cambios:
        print(f"Sin cambios: {res.motivo_sin_cambios}. No se guarda un ZIP nuevo.")
    else:
        print("Descarga nueva guardada.")
    print(f"ZIP:            {res.ruta_zip}")
    print(f"SHA-256:        {res.sha256}")
    print(f"Fecha de datos: {res.fecha_datos} (fuente: {res.fuente_fecha_datos})")
    print(f"Ficheros ({len(res.ficheros_extraidos)}): {', '.join(res.ficheros_extraidos)}")

    _titulo("2. Comprobaciones")
    f = res.festivos
    print(f"calendar_dates.txt: {f.primera_fecha} -> {f.ultima_fecha}; "
          f"fechas de {f.anio_siguiente}: {f.n_fechas_anio_siguiente}; "
          f"en festivos_extra.csv: {f.n_fechas_extra_anio_siguiente}")
    avisos = list(res.avisos)
    if config.get("vacaciones", {}).get("fichero"):
        avisos += comprobar_vacaciones(ruta_proyecto(config["vacaciones"]["fichero"]),
                                       date.today(), config["vacaciones"].get("fin_provisional", "08-31"))
    for aviso in avisos:
        print(f"AVISO: {aviso}")
    if not avisos:
        print("Sin avisos.")

    _titulo("3. Validación (MobilityData GTFS Validator)")
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    val = validar_gtfs(config, gtfs / "municipales", gtfs / "validacion" / "municipales")
    if val.estado == "pendiente":
        print(f"PENDIENTE: {val.mensaje}")
    elif val.estado == "fallo":
        print(f"FALLO del validador: {val.mensaje}")
    else:
        print(f"Errores: {val.errores} | Avisos: {val.avisos} | Info: {val.info}")
        for sev, codigo, total in val.codigos[:MAX_CODIGOS_MOSTRADOS]:
            print(f"  {sev:<8} {codigo:<45} {total}")
        print(f"Informe completo: {val.ruta_informe}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
