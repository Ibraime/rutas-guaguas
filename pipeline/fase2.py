"""Comando de construcción (fases 2 y 3): GTFS de los operadores adicionales (si los hay) +
unificado + trasbordos a pie + validación + informes.

No descarga nada: usa lo que ya hay en datos/crudo y datos/gtfs y, para la fase 3, el extracto
OSM (python -m pipeline.descargar_osm). Sin extracto OSM, todo se calcula en línea recta.
Uso: python -m pipeline.fase2
"""

from __future__ import annotations

import sys

from pipeline import operadores
from pipeline.config import cargar_config, ruta_proyecto
from pipeline.grafo_peatonal import generar as generar_peatonal
from pipeline.trasbordos_peatonales import calcular_trasbordos
from pipeline.unificar import unificar
from pipeline.validar import validar_gtfs


def _titulo(texto: str) -> None:
    """Imprime un encabezado de sección.

    Parámetros:
        texto: título.
    """
    print(f"\n== {texto} " + "=" * max(0, 60 - len(texto)))


def main() -> int:
    """Ejecuta la fase 2 y muestra el resumen. Devuelve el código de salida."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    config = cargar_config()
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])

    for op, construir in operadores.enganches("construir_gtfs"):
        _titulo(f"1. GTFS de {op.nombre}")
        construir(config)

    _titulo("2. GTFS unificado")
    for nombre, n in unificar(config).items():
        print(f"  {nombre:<20} {n:>8} filas")

    _titulo("2b. Trasbordos a pie por calles reales (OSM)")
    rp = calcular_trasbordos(config)
    print(f"  Pares de paradas a <= {config['andando']['radio_acceso_m']} m: {rp.pares} | calculados ahora "
          f"{rp.nuevos} | sin camino (línea recta, marcados): {rp.sin_camino} | {rp.segundos:.1f} s "
          f"(grafo {rp.segundos_grafo:.1f} s)")
    for a in rp.avisos:
        print(f"AVISO: {a}")
    gp = generar_peatonal(config)
    if gp:
        print(f"  Grafo peatonal (puntos libres){' sin cambios' if gp['de_cache'] else ''}: {gp['nodos']} nodos, "
              f"{gp['aristas']} aristas, {gp['paradas']} paradas, {gp['bytes'] / 1024:.0f} KB sin comprimir")

    _titulo("3. Validación")
    for nombre in (*(op.id for op in operadores.adicionales()), "unificado"):
        v = validar_gtfs(config, gtfs / nombre, gtfs / "validacion" / nombre)
        print(f"[{nombre}] {v.estado}: errores {v.errores} | avisos {v.avisos} | info {v.info}")
        for sev, codigo, total in v.codigos[:8]:
            print(f"    {sev:<8} {codigo:<45} {total}")
        if v.estado != "ok":
            print(f"    {v.mensaje}")

    for op, informe in operadores.enganches("informe"):
        _titulo(f"4. Informe de {op.nombre}")
        informe(config)
    return 0


if __name__ == "__main__":
    sys.exit(main())
