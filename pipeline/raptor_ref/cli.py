"""Línea de comandos del router de referencia.

Ejemplos (PowerShell):
    python -m pipeline.raptor_ref.cli "Teatro" "Hospital Dr. Negrin"
    python -m pipeline.raptor_ref.cli 28.1003,-15.4155 "Plaza de America" --hora 08:30
    python -m pipeline.raptor_ref.cli 930 "Isla Perdida" --fecha 2027-01-06 --orden trasbordos
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import date, datetime

from pipeline.config import cargar_config
from pipeline.operadores import todos
from pipeline.raptor_ref.datos import Red
from pipeline.raptor_ref.planificador import (
    ORDENES, LugarAmbiguo, LugarNoEncontrado, Opciones, Parametros, Plan,
    cargar_red_desde_config, explicar_linea, nombre_linea, planificar, resolver_lugar, salida_con_margen,
)
from pipeline.raptor_ref.raptor import DIA, Itinerario

DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]


def fmt_hora(seg: int) -> str:
    """Formatea segundos desde las 00:00 como HH:MM, con (+1) si es del día siguiente.

    Parámetros:
        seg: segundos desde las 00:00 de la fecha de consulta.
    """
    dias, resto = divmod(seg, DIA)
    texto = f"{resto // 3600:02d}:{resto % 3600 // 60:02d}"
    return texto + (f" (+{dias})" if dias > 0 else "")


def fmt_min(seg: int) -> str:
    """Formatea una duración en minutos redondeados hacia arriba.

    Parámetros:
        seg: duración en segundos.
    """
    return f"{-(-seg // 60)} min"


def _nombre(red: Red, plan: Plan, parada: int, es_origen: bool) -> str:
    """Nombre legible de una parada o del punto de origen/destino (-1).

    Parámetros:
        red: red de transporte.
        plan: plan (para los nombres de origen y destino).
        parada: índice de parada o -1.
        es_origen: si parada == -1, indica si es el origen (True) o el destino.
    """
    if parada < 0:
        return f"origen {plan.origen.nombre}" if es_origen else f"destino {plan.destino.nombre}"
    return f"{red.stop_nombres[parada]} [{red.stop_ids[parada]}]"


def _lineas(red: Red, it: Itinerario) -> str:
    """Lista de líneas del itinerario ("12 > 1"), o "andando".

    Parámetros:
        red: red de transporte.
        it: itinerario.
    """
    return " > ".join(nombre_linea(red, t.linea) for t in it.guaguas) or "andando"


def _h(seg: int, estimada: bool) -> str:
    """Hora con "≈" delante si es estimada.

    Parámetros:
        seg: hora en segundos.
        estimada: si la hora es estimada.
    """
    return ("≈" if estimada else "") + fmt_hora(seg)


def horas_estimadas(red: Red, it: Itinerario) -> tuple[bool, bool]:
    """Indica si la salida y la llegada del itinerario son estimadas.

    La salida lo es si la 1ª subida es en una parada con hora estimada (los tramos
    andando se calculan desde ella); la llegada, si la última bajada lo es.

    Parámetros:
        red: red de transporte.
        it: itinerario.
    """
    g = it.guaguas
    if not g:
        return False, False
    return red.es_estimada(g[0].ruta, g[0].pos_subida), red.es_estimada(g[-1].ruta, g[-1].pos_bajada)


def texto_salida(s: tuple[int, int, bool] | None) -> str:
    """Texto de la hora de salir con margen ("" si la ruta no empieza andando). Igual que en la app.

    Parámetros:
        s: resultado de salida_con_margen().
    """
    if s is None:
        return ""
    sal, margen, justo = s
    # El margen se resta pero no se enseña (casi siempre son los mismos 2 min)
    return "Vas justo: sal ya" if justo else f"Sal a las {fmt_hora(sal)}"


def imprimir_plan(red: Red, plan: Plan, detalle: bool, max_detalle: int | None = None,
                  p: Parametros | None = None) -> None:
    """Imprime el resumen de resultados y, opcionalmente, el detalle de cada uno.

    Parámetros:
        red: red de transporte.
        plan: resultado de planificar().
        detalle: si True, muestra todos los tramos de cada itinerario.
        max_detalle: número máximo de itinerarios con detalle (None = todos).
        p: parámetros (para la hora de salir con margen; None = sin esa línea).
    """
    print(f"\nDe:    {plan.origen.nombre} ({len(plan.origen.paradas_propias)} parada/s de origen)")
    print(f"A:     {plan.destino.nombre}")
    print(f"Fecha: {DIAS[plan.fecha.weekday()]} {plan.fecha.isoformat()}, salida desde {fmt_hora(plan.hora)}")
    festivo = red.calendario.es_festivo(plan.fecha)
    if festivo:
        print("       (festivo: horario especial)")

    if not plan.itinerarios:
        print("\nSin resultados con estos filtros.")
    else:
        print(f"\n {'#':>2}  {'Sale':<12}{'Llega':<12}{'Duración':<10}{'Trasb.':<8}{'Andando':<9}Líneas")
        for i, it in enumerate(plan.itinerarios, 1):
            es, el = horas_estimadas(red, it)
            print(f" {i:>2}  {_h(it.salida, es):<12}{_h(it.llegada, el):<12}"
                  f"{fmt_min(it.llegada - it.salida):<10}{it.trasbordos:<8}"
                  f"{fmt_min(it.segundos_andando):<9}{_lineas(red, it)}")
            sal = texto_salida(salida_con_margen(red, it, plan.hora, p)) if p else ""
            if sal:
                print(f"     {sal}")
        if any(any(horas_estimadas(red, it)) for it in plan.itinerarios):
            motivos = [o.textos["estimada"] for o in red.operadores.values() if "estimada" in o.textos]
            print("     ≈ = hora estimada" + (f" ({'; '.join(motivos)})" if motivos else ""))

    mostradas = {t.linea for it in plan.itinerarios for t in it.guaguas}
    sin = [l for l in plan.lineas_origen if l not in mostradas]
    if sin:
        nombres = [nombre_linea(red, l) for l in sin]
        texto = ", ".join(nombres[:12]) + (f" y {len(nombres) - 12} más" if len(nombres) > 12 else "")
        print(f"\nLíneas de la zona de origen que no salen: {texto} (usa --explicar LINEA para ver por qué)")

    if detalle:
        for i, it in enumerate(plan.itinerarios[:max_detalle], 1):
            print(f"\n--- Ruta {i}: {_lineas(red, it)} ({fmt_min(it.llegada - it.salida)})")
            for t in it.tramos:
                desde = _nombre(red, plan, t.desde, True)
                hasta = _nombre(red, plan, t.hasta, False)
                if t.tipo == "andar":
                    print(f"  {fmt_hora(t.salida)}  Andar {fmt_min(t.segundos)}: {desde} -> {hasta}")
                else:
                    dest = red.viaje_destino[t.viaje]
                    es_sub = red.es_estimada(t.ruta, t.pos_subida)
                    es_baj = red.es_estimada(t.ruta, t.pos_bajada)
                    print(f"  {_h(t.salida, es_sub):<6}  Línea {nombre_linea(red, t.linea)}"
                          f"{' dir. ' + dest if dest else ''}: sube en {desde}")
                    print(f"  {_h(t.llegada, es_baj):<6}  baja en {hasta}"
                          f" ({t.pos_bajada - t.pos_subida} paradas)")


def _hora(texto: str) -> int:
    """Convierte HH:MM en segundos desde las 00:00 (para argparse).

    Parámetros:
        texto: hora en formato HH:MM.
    """
    h, m = texto.split(":")
    if not (0 <= int(h) <= 23 and 0 <= int(m) <= 59):
        raise argparse.ArgumentTypeError(f"hora inválida: {texto}")
    return int(h) * 3600 + int(m) * 60


def main(argv: list[str] | None = None) -> int:
    """Punto de entrada. Devuelve el código de salida (0 ok, 2 error de entrada).

    Parámetros:
        argv: argumentos (None = sys.argv).
    """
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    ahora = datetime.now()
    ap = argparse.ArgumentParser(description="Planificador de guaguas (router de referencia)")
    ap.add_argument("origen", help='stop_id, nombre de parada o "lat,lon"')
    ap.add_argument("destino", help='stop_id, nombre de parada o "lat,lon"')
    ap.add_argument("--fecha", type=date.fromisoformat, default=ahora.date(), help="AAAA-MM-DD (por defecto hoy)")
    ap.add_argument("--hora", type=_hora, default=ahora.hour * 3600 + ahora.minute * 60, help="HH:MM (por defecto ahora)")
    ap.add_argument("--max-trasbordos", type=int, choices=[0, 1, 2], default=2)
    ap.add_argument("--max-andando", type=float, default=None,
                    help="minutos máximos de CADA tramo andando (por defecto, el de config.toml)")
    ap.add_argument("--operador", choices=[*(o.id for o in todos()), "ambos"], default="ambos")
    ap.add_argument("--orden", choices=ORDENES, default="llegada")
    ap.add_argument("--sin-detalle", action="store_true", help="solo la tabla resumen")
    ap.add_argument("--max-detalle", type=int, default=None, help="detallar solo las N primeras rutas")
    ap.add_argument("--explicar", action="append", default=[], metavar="LINEA",
                    help="explica por qué una línea sale o no (p. ej. 17); se puede repetir")
    ap.add_argument("--red", choices=["unificado", "municipales"], default="unificado",
                    help="GTFS a usar (por defecto, el unificado: todos los operadores)")
    args = ap.parse_args(argv)

    config = cargar_config()
    t0 = time.perf_counter()
    red = cargar_red_desde_config(config, args.red)
    t_carga = time.perf_counter() - t0
    p = Parametros.desde_config(config)

    try:
        origen = resolver_lugar(red, args.origen, p)
        destino = resolver_lugar(red, args.destino, p)
    except LugarAmbiguo as e:
        print(f"{e}. Precisa más o usa uno de los stop_id:")
        for i, g in enumerate(e.grupos[:15], 1):
            print(f"  {i:>2}. {g.nombre} - {g.referencia}")
            print(f"      stop_id: {', '.join(g.stop_ids)} | líneas: {', '.join(g.lineas)}")
        if len(e.grupos) > 15:
            print(f"  ... y {len(e.grupos) - 15} grupos más")
        return 2
    except LugarNoEncontrado as e:
        print(e)
        return 2
    if not origen.paradas:
        print(f"Aviso: no hay paradas a menos de {p.radio_origen_m:.0f} m del origen.")
    if not destino.paradas:
        print(f"Aviso: no hay paradas a menos de {p.radio_origen_m:.0f} m del destino.")

    opciones = Opciones(args.max_trasbordos, args.max_andando, args.operador, args.orden)
    plan = planificar(red, origen, destino, args.fecha, args.hora, p, opciones)
    imprimir_plan(red, plan, detalle=not args.sin_detalle, max_detalle=args.max_detalle, p=p)
    for linea in args.explicar:
        print()
        for texto in explicar_linea(red, plan, linea, p, nombre_linea):
            print(texto)
    print(f"\nCarga de la red: {t_carga:.2f} s | Consulta: {plan.segundos * 1000:.0f} ms "
          f"({plan.ejecuciones} ejecuciones de RAPTOR)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
