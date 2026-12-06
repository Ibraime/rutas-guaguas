"""Calendario de servicios: calendar.txt + calendar_dates.txt + festivos_extra.csv.

Para los festivos de festivos_extra.csv que no estén en calendar_dates.txt se aplica
el mismo tratamiento que el operador da a sus festivos ya publicados. Ese mapeo
(qué service_id se activan y cuáles se desactivan) se deduce de los datos; no está
escrito a mano en el código.
"""

from __future__ import annotations

import csv
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

AÑADIR, QUITAR = 1, 2  # exception_type de calendar_dates.txt


@dataclass
class MapeoFestivos:
    """Servicios que se activan/desactivan en un festivo, con la evidencia que lo justifica.

    activar: service_id añadidos (exception_type=1) en la mayoría de festivos de referencia.
    desactivar: service_id quitados en la mayoría de festivos de referencia en los que
        el calendario base los tenía activos.
    fechas_referencia: festivos del GTFS usados para deducirlo.
    evidencia: service_id -> texto explicativo (para mostrarlo al usuario).
    """

    activar: set[str] = field(default_factory=set)
    desactivar: set[str] = field(default_factory=set)
    fechas_referencia: list[date] = field(default_factory=list)
    evidencia: dict[str, str] = field(default_factory=dict)


def _fecha_gtfs(texto: str) -> date:
    """Convierte AAAAMMDD en date.

    Parámetros:
        texto: fecha en formato GTFS.
    """
    return datetime.strptime(texto.strip(), "%Y%m%d").date()


class Calendario:
    """Determina qué servicios circulan cada día de servicio.

    Los servicios se identifican por índice (posición en self.service_ids) para que
    el router trabaje solo con enteros.
    """

    def __init__(
        self,
        filas_calendar: list[dict[str, str]],
        filas_calendar_dates: list[dict[str, str]],
        festivos_extra: list[date],
    ):
        """Construye el calendario a partir de las filas ya leídas.

        Parámetros:
            filas_calendar: filas de calendar.txt (dict por columna).
            filas_calendar_dates: filas de calendar_dates.txt.
            festivos_extra: fechas de festivos_extra.csv que aplican a este operador.
        """
        dias = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
        ids = [f["service_id"] for f in filas_calendar]
        ids += sorted({f["service_id"] for f in filas_calendar_dates} - set(ids))
        self.service_ids: list[str] = ids
        self.indice: dict[str, int] = {s: i for i, s in enumerate(ids)}

        # Calendario base: por servicio, 7 flags de día de la semana y rango de fechas.
        n = len(ids)
        self.dias_semana: list[list[bool]] = [[False] * 7 for _ in range(n)]
        self.inicio: list[date | None] = [None] * n
        self.fin: list[date | None] = [None] * n
        for f in filas_calendar:
            i = self.indice[f["service_id"]]
            self.dias_semana[i] = [f[d].strip() == "1" for d in dias]
            self.inicio[i], self.fin[i] = _fecha_gtfs(f["start_date"]), _fecha_gtfs(f["end_date"])

        # Excepciones: fecha -> {indice_servicio: exception_type}
        self.excepciones: dict[date, dict[int, int]] = {}
        for f in filas_calendar_dates:
            d = _fecha_gtfs(f["date"])
            self.excepciones.setdefault(d, {})[self.indice[f["service_id"]]] = int(f["exception_type"])

        self.mapeo = self.deducir_mapeo_festivos()
        # Mapeo por día de la semana: un festivo en sábado no se trata igual que uno en
        # martes (p. ej. SDF ya circula los sábados). Solo para los días con precedentes.
        refs = self.fechas_referencia_festivos()
        self.mapeo_por_dia: dict[int, MapeoFestivos] = {}
        for wd in range(7):
            refs_dia = [d for d in refs if d.weekday() == wd]
            if refs_dia:
                self.mapeo_por_dia[wd] = self.deducir_mapeo_festivos(refs_dia)
        self.festivos_extra: set[date] = {d for d in festivos_extra if d not in self.excepciones}

    def activo_base(self, i: int, dia: date) -> bool:
        """Indica si el servicio i circula según calendar.txt (sin excepciones).

        Parámetros:
            i: índice del servicio.
            dia: día de servicio.
        """
        ini, fin = self.inicio[i], self.fin[i]
        if ini is None or not (ini <= dia <= fin):
            return False
        return self.dias_semana[i][dia.weekday()]

    def fechas_referencia_festivos(self) -> list[date]:
        """Festivos del GTFS usados como referencia.

        Son las fechas que añaden algún servicio Y quitan otro (patrón típico de festivo;
        una fecha con solo altas o solo bajas suele ser un servicio especial).
        """
        return sorted(
            d for d, exc in self.excepciones.items()
            if AÑADIR in exc.values() and QUITAR in exc.values()
        )

    def deducir_mapeo_festivos(self, refs: list[date] | None = None) -> MapeoFestivos:
        """Deduce cómo trata el operador sus festivos a partir de calendar_dates.txt.

        Un servicio se "activa" en festivo si se añade en más de la mitad de las
        referencias; se "desactiva" si, de las referencias en que el calendario base
        lo tenía activo, se quita en más de la mitad.

        Parámetros:
            refs: festivos de referencia (None = todos los del GTFS).
        """
        refs = self.fechas_referencia_festivos() if refs is None else refs
        mapeo = MapeoFestivos(fechas_referencia=refs)
        if not refs:
            return mapeo
        for i, sid in enumerate(self.service_ids):
            altas = sum(1 for d in refs if self.excepciones[d].get(i) == AÑADIR)
            base = [d for d in refs if self.activo_base(i, d)]
            bajas = sum(1 for d in base if self.excepciones[d].get(i) == QUITAR)
            if altas * 2 > len(refs):
                mapeo.activar.add(sid)
                mapeo.evidencia[sid] = f"se añade en {altas}/{len(refs)} festivos"
            elif base and bajas * 2 > len(base):
                mapeo.desactivar.add(sid)
                mapeo.evidencia[sid] = f"se quita en {bajas}/{len(base)} festivos en que le tocaba circular"
            elif base:
                mapeo.evidencia[sid] = f"se mantiene en {len(base) - bajas}/{len(base)} festivos en que le tocaba circular"
        return mapeo

    def es_festivo_extra(self, dia: date) -> bool:
        """Indica si el día es un festivo de festivos_extra.csv sin excepciones en el GTFS.

        Parámetros:
            dia: día de servicio.
        """
        return dia in self.festivos_extra

    def mapeo_para(self, dia: date) -> tuple[MapeoFestivos, str]:
        """Elige qué mapeo aplicar a un festivo extra según su día de la semana.

        1. Si el GTFS tiene festivos ese mismo día de la semana, se usa su mapeo.
        2. Si cae en domingo sin precedentes, solo se activan servicios y no se quita
           ninguno: el domingo ya lleva horario de domingo, y quitar servicios
           dominicales (DJ, TD en Municipales) sin evidencia dejaría líneas sin servicio.
        3. Si no, el mapeo global.

        Devuelve (mapeo, explicación de la regla aplicada).

        Parámetros:
            dia: día del festivo.
        """
        wd = dia.weekday()
        if wd in self.mapeo_por_dia:
            return self.mapeo_por_dia[wd], "mapeo de los festivos del GTFS en el mismo día de la semana"
        if wd == 6:
            return (MapeoFestivos(activar=set(self.mapeo.activar)),
                    "domingo sin precedentes en el GTFS: horario de domingo + servicios de festivo")
        return self.mapeo, "mapeo global de festivos (sin precedentes en ese día de la semana)"

    def servicios_activos(self, dia: date) -> list[bool]:
        """Devuelve, por índice de servicio, si circula ese día de servicio.

        Orden de prioridad: excepciones del GTFS > festivo extra (mapeo deducido) > base.

        Parámetros:
            dia: día de servicio.
        """
        activos = [self.activo_base(i, dia) for i in range(len(self.service_ids))]
        if dia in self.excepciones:
            for i, tipo in self.excepciones[dia].items():
                activos[i] = tipo == AÑADIR
        elif dia in self.festivos_extra:
            mapeo, _ = self.mapeo_para(dia)
            for sid in mapeo.desactivar:
                activos[self.indice[sid]] = False
            for sid in mapeo.activar:
                activos[self.indice[sid]] = True
        return activos


class CalendarioCompuesto:
    """Une los calendarios de varios operadores en un solo espacio de índices de servicio.

    Cada operador tiene su propio Calendario porque las excepciones y el mapeo de
    festivos se deducen por operador: que Global tenga excepciones un día no debe
    impedir aplicar el mapeo de festivos de Municipales ese mismo día.
    """

    def __init__(self, partes: list[tuple[str, Calendario]]):
        """Parámetros: lista (operador, calendario) en el orden de los índices globales."""
        self.partes = partes
        self.service_ids: list[str] = []
        self.offsets: list[int] = []
        for _, cal in partes:
            self.offsets.append(len(self.service_ids))
            self.service_ids.extend(cal.service_ids)
        self.indice = {s: i for i, s in enumerate(self.service_ids)}

    def parte(self, operador: str) -> Calendario:
        """Calendario de un operador.

        Parámetros:
            operador: "municipales" o "global".
        """
        return next(c for op, c in self.partes if op == operador)

    @property
    def mapeo(self) -> MapeoFestivos:
        """Mapeo de festivos del primer operador (compatibilidad con 1 solo operador)."""
        return self.partes[0][1].mapeo

    def es_festivo_extra(self, dia: date) -> bool:
        """True si el día es festivo extra para algún operador.

        Parámetros:
            dia: día.
        """
        return any(c.es_festivo_extra(dia) for _, c in self.partes)

    def es_festivo(self, dia: date) -> bool:
        """True si es festivo extra o si algún operador tiene excepciones ese día.

        Parámetros:
            dia: día.
        """
        return any(c.es_festivo_extra(dia) or dia in c.excepciones for _, c in self.partes)

    def servicios_activos(self, dia: date) -> list[bool]:
        """Concatena los servicios activos de cada operador.

        Parámetros:
            dia: día de servicio.
        """
        activos: list[bool] = []
        for _, c in self.partes:
            activos.extend(c.servicios_activos(dia))
        return activos


def leer_festivos_extra(ruta: Path, operador: str) -> list[date]:
    """Lee festivos_extra.csv y devuelve las fechas que aplican al operador.

    Parámetros:
        ruta: ruta al CSV (columnas fecha, ambito, descripcion, operador, fuente).
        operador: "municipales" o "global"; también se aceptan filas con "ambos".
    """
    if not ruta.exists():
        return []
    fechas = []
    with open(ruta, encoding="utf-8-sig", newline="") as f:
        lineas = (l for l in f if l.strip() and not l.lstrip().startswith("#"))
        for fila in csv.DictReader(lineas):
            if (fila.get("operador") or "ambos").strip() in (operador, "ambos"):
                fechas.append(date.fromisoformat(fila["fecha"].strip()))
    return fechas
