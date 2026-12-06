"""Núcleo de RAPTOR (Round-bAsed Public Transit Optimized Router).

Referencia: Delling, Pajor y Werneck, "Round-Based Public Transit Routing" (2012).

Idea: en la ronda k se calcula la mejor llegada a cada parada usando como mucho k
guaguas. Cada ronda recorre una vez cada ruta que pase por alguna parada mejorada
en la ronda anterior y después relaja los transbordos a pie.

Etiqueta de una parada: (hora de llegada, segundos andando). Se compara
lexicográficamente: primero llega antes y, si empatan, menos andar.

Horas: segundos desde las 00:00 de la FECHA DE LA CONSULTA. Un viaje del día de
servicio anterior a las 24:35:00 (88.500 s) pasa a 88.500 - 86.400 = 2.100 s (00:35).
Se miran los días de servicio anterior, actual y siguiente.

El código evita construcciones propias de Python a propósito: se portará a JavaScript.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from pipeline.raptor_ref.datos import Red

INF = 2_147_483_647  # cabe en un Int32 de JavaScript
DIA = 86_400
DESPLAZAMIENTOS_DIA = (-1, 0, 1)  # día de servicio anterior, el de la consulta y el siguiente

# Tipos de etiqueta
NINGUNA, ACCESO, GUAGUA, ANDAR, HEREDADA = 0, 1, 2, 3, 4


@dataclass
class Consulta:
    """Parámetros de una ejecución de RAPTOR.

    accesos: (parada, segundos andando desde el origen).
    egresos: (parada, segundos andando hasta el destino).
    hora: hora de salida en segundos desde las 00:00 de la fecha de consulta.
    servicios_activos: 3 listas (día anterior, actual, siguiente) de bool por servicio.
    max_rondas: número máximo de guaguas (1..3).
    max_tramo_andar: segundos máximos de CADA tramo andando (INF = sin límite). La suma
        no tiene límite.
    rutas_permitidas: bool por ruta (filtro de operador).
    trasbordo_min: segundos mínimos entre bajarse y subirse a otra guagua.
    linea_forzada: índice de línea a la que se limita la ronda 1 (-1 = libre).
    linea_forzada_final: índice de línea que debe ser la ÚLTIMA guagua (-1 = libre).
    """

    accesos: list[tuple[int, int]]
    egresos: list[tuple[int, int]]
    hora: int
    servicios_activos: list[list[bool]]
    max_rondas: int
    max_tramo_andar: int
    rutas_permitidas: list[bool]
    trasbordo_min: int
    linea_forzada: int = -1
    linea_forzada_final: int = -1


@dataclass
class Tramo:
    """Un tramo del itinerario: en guagua o andando.

    desde / hasta: índice de parada, o -1 para el punto de origen / destino.
    Horas en segundos desde las 00:00 de la fecha de consulta.
    """

    tipo: str  # "guagua" | "andar"
    desde: int
    hasta: int
    salida: int
    llegada: int
    ruta: int = -1
    linea: int = -1
    viaje: int = -1
    dia: int = 0
    pos_subida: int = -1
    pos_bajada: int = -1

    @property
    def segundos(self) -> int:
        """Duración del tramo en segundos."""
        return self.llegada - self.salida


@dataclass
class Itinerario:
    """Ruta completa de origen a destino."""

    tramos: list[Tramo] = field(default_factory=list)
    solo_andando: bool = False
    linea_forzada: int = -1  # línea forzada en la ronda 1 que lo generó (-1 = ejecución libre)

    @property
    def salida(self) -> int:
        """Hora a la que hay que salir del origen (s)."""
        return self.tramos[0].salida

    @property
    def llegada(self) -> int:
        """Hora de llegada al destino (s)."""
        return self.tramos[-1].llegada

    @property
    def guaguas(self) -> list[Tramo]:
        """Tramos en guagua, en orden."""
        return [t for t in self.tramos if t.tipo == "guagua"]

    @property
    def trasbordos(self) -> int:
        """Número de trasbordos (guaguas - 1; 0 si va todo andando)."""
        return max(0, len(self.guaguas) - 1)

    @property
    def segundos_andando(self) -> int:
        """Suma de los tramos andando (s)."""
        return sum(t.segundos for t in self.tramos if t.tipo == "andar")

    def firma(self) -> tuple:
        """Identificador para eliminar duplicados: la misma secuencia de viajes (y día).

        No incluye las paradas: el mismo par de guaguas con otra parada de trasbordo
        se considera la misma opción.
        """
        if self.solo_andando:
            return ("andando",)
        return tuple((t.viaje, t.dia) for t in self.guaguas)


def es_mejor(a: int, w: int, a2: int, w2: int) -> bool:
    """Compara etiquetas (llegada, andando): True si (a, w) es estrictamente mejor.

    Parámetros:
        a, w: llegada y segundos andando de la etiqueta candidata.
        a2, w2: los de la etiqueta actual.
    """
    return a < a2 or (a == a2 and w < w2)


def primer_viaje(red: Red, c: Consulta, ruta: int, pos: int, listo: int) -> tuple[int, int]:
    """Busca el viaje activo de la ruta que sale antes de `pos` a partir de `listo`.

    Mira los 3 días de servicio. Dentro de una ruta los viajes están ordenados y no se
    adelantan (FIFO), así que la salida en cualquier posición también está ordenada y
    se puede usar búsqueda binaria; luego se avanza hasta el primero que circula.

    Parámetros:
        red: red de transporte.
        c: consulta (servicios activos).
        ruta: índice de ruta RAPTOR.
        pos: posición de la parada en la ruta.
        listo: hora (s, referencia de la consulta) a partir de la cual se puede subir.

    Devuelve (viaje, desplazamiento de día) o (-1, 0) si no hay ninguno.
    """
    ini, n = red.ruta_viajes_ini[ruta], red.ruta_n_viajes[ruta]
    mejor_viaje, mejor_dia, mejor_salida = -1, 0, INF
    for d_idx in range(3):
        d = DESPLAZAMIENTOS_DIA[d_idx]
        objetivo = listo - d * DIA
        lo, hi = ini, ini + n
        while lo < hi:  # primer viaje con salida >= objetivo
            mid = (lo + hi) // 2
            if red.salida(mid, pos) < objetivo:
                lo = mid + 1
            else:
                hi = mid
        activos = c.servicios_activos[d_idx]
        t = lo
        while t < ini + n:
            if activos[red.viaje_servicio[t]]:
                sal = red.salida(t, pos) + d * DIA
                if sal < mejor_salida:
                    mejor_viaje, mejor_dia, mejor_salida = t, d, sal
                break
            t += 1
    return mejor_viaje, mejor_dia


def ultimo_viaje_antes(red: Red, c: Consulta, ruta: int, pos_bajada: int, limite: int) -> tuple[int, int]:
    """Busca el viaje activo de la ruta que llega a `pos_bajada` lo más tarde posible sin pasar de `limite`.

    Se usa para retrasar la salida sin cambiar la llegada final.

    Parámetros:
        red: red de transporte.
        c: consulta.
        ruta: índice de ruta RAPTOR.
        pos_bajada: posición de la parada de bajada.
        limite: hora máxima de llegada (s, referencia de la consulta).

    Devuelve (viaje, desplazamiento de día) o (-1, 0).
    """
    ini, n = red.ruta_viajes_ini[ruta], red.ruta_n_viajes[ruta]
    mejor_viaje, mejor_dia, mejor_llegada = -1, 0, -INF
    for d_idx in range(3):
        d = DESPLAZAMIENTOS_DIA[d_idx]
        objetivo = limite - d * DIA
        lo, hi = ini, ini + n
        while lo < hi:  # primer viaje con llegada > objetivo
            mid = (lo + hi) // 2
            if red.llegada(mid, pos_bajada) <= objetivo:
                lo = mid + 1
            else:
                hi = mid
        activos = c.servicios_activos[d_idx]
        t = lo - 1
        while t >= ini:
            if activos[red.viaje_servicio[t]]:
                lleg = red.llegada(t, pos_bajada) + d * DIA
                if lleg > mejor_llegada:
                    mejor_viaje, mejor_dia, mejor_llegada = t, d, lleg
                break
            t -= 1
    return mejor_viaje, mejor_dia


def ejecutar_raptor(red: Red, c: Consulta) -> list[Itinerario]:
    """Ejecuta RAPTOR y devuelve los itinerarios óptimos de Pareto (llegada, nº de guaguas).

    Como mucho 1 itinerario por ronda: el de la ronda k solo se devuelve si llega
    estrictamente antes que todos los que usan menos guaguas.

    Parámetros:
        red: red de transporte.
        c: parámetros de la consulta.
    """
    S, R, K = len(red.stop_ids), len(red.ruta_linea), c.max_rondas

    # Etiquetas por ronda. "lleg/and" = mejor etiqueta (guagua, andando o heredada);
    # "bus_*" = solo llegadas en guagua de esa ronda (origen de los transbordos a pie,
    # así nunca se encadenan 2 tramos andando seguidos).
    lleg = [[INF] * S for _ in range(K + 1)]
    andado = [[INF] * S for _ in range(K + 1)]
    tipo = [[NINGUNA] * S for _ in range(K + 1)]
    previa = [[-1] * S for _ in range(K + 1)]
    # Ronda en la que se creó la etiqueta (las heredadas conservan la original). Las de
    # ronda 0 son solo el acceso andando: no cuentan como llegada en guagua al destino.
    creada = [[0] * S for _ in range(K + 1)]
    bus_lleg = [[INF] * S for _ in range(K + 1)]
    bus_and = [[INF] * S for _ in range(K + 1)]
    bus_ruta = [[-1] * S for _ in range(K + 1)]
    bus_viaje = [[-1] * S for _ in range(K + 1)]
    bus_dia = [[0] * S for _ in range(K + 1)]
    bus_pos_sub = [[-1] * S for _ in range(K + 1)]
    bus_pos_baj = [[-1] * S for _ in range(K + 1)]
    bus_parada_sub = [[-1] * S for _ in range(K + 1)]
    # Margen (s) que arrastra la etiqueta por haber llegado con hora ESTIMADA (Global):
    # se suma al trasbordo siguiente. Las de andar heredan el de la guagua de la que vienen.
    marg = [[0] * S for _ in range(K + 1)]
    bus_marg = [[0] * S for _ in range(K + 1)]

    # Egresos como array por parada (-1 = no es parada de egreso) para mirarlos al
    # recorrer las rutas en el modo "última guagua forzada".
    egreso_seg = [-1] * S
    for e, seg in c.egresos:
        if seg <= c.max_tramo_andar and (egreso_seg[e] < 0 or seg < egreso_seg[e]):
            egreso_seg[e] = seg
    final_forzada = c.linea_forzada_final >= 0

    marcadas: list[int] = []
    for s, seg in c.accesos:
        a = c.hora + seg
        if seg <= c.max_tramo_andar and es_mejor(a, seg, lleg[0][s], andado[0][s]):
            lleg[0][s], andado[0][s], tipo[0][s] = a, seg, ACCESO
            if s not in marcadas:
                marcadas.append(s)

    mejor_a, mejor_w = INF, INF  # mejor llegada al destino hasta ahora (poda por destino)
    resultados: list[Itinerario] = []
    desde = [-1] * R  # posición más temprana desde la que recorrer cada ruta

    for k in range(1, K + 1):
        for s in range(S):
            lleg[k][s], andado[k][s] = lleg[k - 1][s], andado[k - 1][s]
            tipo[k][s] = HEREDADA if lleg[k - 1][s] < INF else NINGUNA
            creada[k][s] = creada[k - 1][s]
            marg[k][s] = marg[k - 1][s]
        # Mejor llegada al destino vista al recorrer rutas de la línea final forzada:
        # (llegada, andado, ruta, viaje, día, pos_subida, pos_bajada, parada_subida, egreso, seg)
        reg_dest = None

        # 1) Rutas a recorrer: las que pasan por paradas mejoradas en la ronda anterior.
        cola: list[int] = []
        for s in marcadas:
            for e in range(red.parada_rutas_ini[s], red.parada_rutas_ini[s] + red.parada_rutas_n[s]):
                r, p = red.parada_rutas_ruta[e], red.parada_rutas_pos[e]
                if not c.rutas_permitidas[r]:
                    continue
                if k == 1 and c.linea_forzada >= 0 and red.ruta_linea[r] != c.linea_forzada:
                    continue
                if desde[r] == -1:
                    cola.append(r)
                    desde[r] = p
                elif p < desde[r]:
                    desde[r] = p

        # 2) Recorrer cada ruta una vez, subiendo al primer viaje posible.
        marca = [False] * S
        nuevas: list[int] = []
        for r in cola:
            viaje, dia, pos_sub, parada_sub, and_sub = -1, 0, -1, -1, 0
            es_final = final_forzada and red.ruta_linea[r] == c.linea_forzada_final
            for p in range(desde[r], red.ruta_n_paradas[r]):
                s = red.parada_de_ruta(r, p)
                if viaje >= 0 and es_final and egreso_seg[s] >= 0:
                    # Modo "última guagua forzada": la llegada al destino se evalúa aquí
                    # mismo. Si esperásemos a la etiqueta de la parada, otra línea que
                    # llegue antes a esa parada la taparía y la línea final nunca saldría.
                    seg = egreso_seg[s]
                    a_d = red.llegada(viaje, p) + dia * DIA + seg
                    w_d = and_sub + seg
                    if reg_dest is None or es_mejor(a_d, w_d, reg_dest[0], reg_dest[1]):
                        reg_dest = (a_d, w_d, r, viaje, dia, pos_sub, p, parada_sub, s, seg)
                if viaje >= 0:
                    a = red.llegada(viaje, p) + dia * DIA
                    # Una etiqueta de ronda 0 (llegar andando desde el origen) no bloquea a
                    # las de guagua: si no, una parada cercana al origen nunca tendría
                    # llegada en guagua y la ejecución forzada de su línea quedaría vacía.
                    # Subir desde el acceso andando ya se ha cubierto en la ronda 1.
                    act_a = lleg[k][s] if creada[k][s] > 0 else INF
                    if es_mejor(a, and_sub, act_a, andado[k][s]) and es_mejor(a, and_sub, mejor_a, mejor_w):
                        lleg[k][s], andado[k][s], tipo[k][s], creada[k][s] = a, and_sub, GUAGUA, k
                        bus_lleg[k][s], bus_and[k][s] = a, and_sub
                        bus_ruta[k][s], bus_viaje[k][s], bus_dia[k][s] = r, viaje, dia
                        bus_pos_sub[k][s], bus_pos_baj[k][s], bus_parada_sub[k][s] = pos_sub, p, parada_sub
                        marg[k][s] = bus_marg[k][s] = red.margen_llegada(r, p)
                        if not marca[s]:
                            marca[s] = True
                            nuevas.append(s)
                # ¿Se puede coger aquí un viaje anterior (o el primero)?
                # En rondas >= 2 no se sube desde el acceso andando (etiqueta de ronda 0):
                # eso ya se hizo en la ronda 1 y, en una ejecución forzada, se saltaría
                # la restricción de que la 1ª guagua sea de la línea forzada.
                if lleg[k - 1][s] < INF and (k == 1 or creada[k - 1][s] > 0):
                    # En un trasbordo: mínimo general + margen por haber llegado con hora
                    # estimada + margen por subir con hora estimada (ambos de Global).
                    # En la 1ª subida (k=1) no hay margen.
                    listo = lleg[k - 1][s]
                    if k > 1:
                        listo += c.trasbordo_min + marg[k - 1][s] + red.margen_subida(r, p)
                    if viaje < 0 or listo <= red.salida(viaje, p) + dia * DIA:
                        nv, nd = primer_viaje(red, c, r, p, listo)
                        if nv >= 0:
                            nueva_sal = red.salida(nv, p) + nd * DIA
                            sal_actual = red.salida(viaje, p) + dia * DIA if viaje >= 0 else INF
                            if es_mejor(nueva_sal, andado[k - 1][s], sal_actual, and_sub):
                                viaje, dia, pos_sub, parada_sub, and_sub = nv, nd, p, s, andado[k - 1][s]
            desde[r] = -1

        # 3) Transbordos a pie desde las paradas a las que se ha llegado en guagua.
        andando: list[int] = []
        for u in nuevas:
            for e in range(red.transb_ini[u], red.transb_ini[u] + red.transb_n[u]):
                v, seg = red.transb_destino[e], red.transb_seg[e]
                a, w = bus_lleg[k][u] + seg, bus_and[k][u] + seg
                if seg > c.max_tramo_andar:
                    continue
                act_a = lleg[k][v] if creada[k][v] > 0 else INF  # ver comentario en el paso 2
                if es_mejor(a, w, act_a, andado[k][v]) and es_mejor(a, w, mejor_a, mejor_w):
                    lleg[k][v], andado[k][v], tipo[k][v], previa[k][v], creada[k][v] = a, w, ANDAR, u, k
                    marg[k][v] = bus_marg[k][u]
                    if not marca[v]:
                        marca[v] = True
                        andando.append(v)
        marcadas = nuevas + andando

        # 4) Mejor llegada al destino en esta ronda (incluye el último tramo andando).
        # Si el egreso implica andar (seg > 0), se parte solo de una llegada en guagua de
        # esta ronda: así no se encadenan transbordo a pie + tramo final andando.
        ronda_a, ronda_w, ronda_e, ronda_seg = INF, INF, -1, 0
        if final_forzada:
            if reg_dest is not None:
                ronda_a, ronda_w, ronda_e, ronda_seg = reg_dest[0], reg_dest[1], reg_dest[8], reg_dest[9]
        else:
            for e, seg in c.egresos:
                if seg > c.max_tramo_andar:
                    continue
                if seg == 0:
                    a, w = (lleg[k][e], andado[k][e]) if creada[k][e] > 0 else (INF, INF)
                else:
                    a, w = bus_lleg[k][e], bus_and[k][e]
                if a < INF and es_mejor(a + seg, w + seg, ronda_a, ronda_w):
                    ronda_a, ronda_w, ronda_e, ronda_seg = a + seg, w + seg, e, seg
        if ronda_e >= 0 and es_mejor(ronda_a, ronda_w, mejor_a, mejor_w):
            if ronda_a < mejor_a:  # Pareto: más guaguas solo compensa si se llega antes
                resultados.append(_reconstruir(
                    red, c, k, ronda_e, ronda_seg, lleg, andado, tipo, previa,
                    bus_lleg, bus_ruta, bus_viaje, bus_dia, bus_pos_sub, bus_pos_baj, bus_parada_sub,
                    ultimo=reg_dest if final_forzada else None,
                ))
            mejor_a, mejor_w = ronda_a, ronda_w
        if not marcadas:
            break
    return resultados


def _reconstruir(red, c, k, e, seg_egreso, lleg, andado, tipo, previa,
                 bus_lleg, bus_ruta, bus_viaje, bus_dia, bus_pos_sub, bus_pos_baj, bus_parada_sub,
                 ultimo=None) -> Itinerario:
    """Reconstruye el itinerario hacia atrás desde la parada de egreso `e` en la ronda `k`.

    Parámetros:
        red, c: red y consulta.
        k: ronda en la que se alcanzó el destino.
        e: parada desde la que se anda al destino.
        seg_egreso: segundos andando de `e` al destino.
        resto: arrays de etiquetas de ejecutar_raptor().
        ultimo: registro de la última guagua (modo "última guagua forzada"); si se da,
            el último tramo en guagua sale de él y no de las etiquetas de `e`.
    """
    tramos: list[Tramo] = []
    if ultimo is not None:
        _, _, r, v, d, ps, pb, sub, _, _ = ultimo
        llegada_bus = red.llegada(v, pb) + d * DIA
        if seg_egreso > 0:
            tramos.append(Tramo("andar", e, -1, llegada_bus, llegada_bus + seg_egreso))
        tramos.append(Tramo("guagua", sub, e, red.salida(v, ps) + d * DIA, llegada_bus,
                            ruta=r, linea=red.ruta_linea[r], viaje=v, dia=d, pos_subida=ps, pos_bajada=pb))
        s, ronda, desde_bus = sub, k - 1, False
    else:
        if seg_egreso > 0:  # se parte de la llegada en guagua (ver paso 4 de ejecutar_raptor)
            tramos.append(Tramo("andar", e, -1, bus_lleg[k][e], bus_lleg[k][e] + seg_egreso))
        s, ronda, desde_bus = e, k, seg_egreso > 0
    while True:
        t = GUAGUA if desde_bus else tipo[ronda][s]
        desde_bus = False
        if t == HEREDADA:
            ronda -= 1
        elif t == ANDAR:
            u = previa[ronda][s]
            tramos.append(Tramo("andar", u, s, bus_lleg[ronda][u], lleg[ronda][s]))
            s, desde_bus = u, True
        elif t == GUAGUA:
            v, d, r = bus_viaje[ronda][s], bus_dia[ronda][s], bus_ruta[ronda][s]
            ps, pb = bus_pos_sub[ronda][s], bus_pos_baj[ronda][s]
            tramos.append(Tramo(
                "guagua", bus_parada_sub[ronda][s], s,
                red.salida(v, ps) + d * DIA, red.llegada(v, pb) + d * DIA,
                ruta=r, linea=red.ruta_linea[r], viaje=v, dia=d, pos_subida=ps, pos_bajada=pb,
            ))
            s, ronda = bus_parada_sub[ronda][s], ronda - 1
        elif t == ACCESO:
            if andado[0][s] > 0:
                tramos.append(Tramo("andar", -1, s, lleg[0][s] - andado[0][s], lleg[0][s]))
            break
        else:
            raise RuntimeError("Etiqueta sin origen al reconstruir (bug del router)")
    tramos.reverse()
    return Itinerario(tramos)


def ajustar_salida(red: Red, c: Consulta, it: Itinerario) -> None:
    """Retrasa cada guagua (salvo la última) al último viaje que sigue enlazando con la siguiente.

    RAPTOR sube al primer viaje posible; eso puede suponer esperas largas en un
    trasbordo. Aquí, de la última guagua hacia la primera, se elige el viaje más tardío
    que llega a tiempo con el MISMO margen que exige RAPTOR (trasbordo mínimo + margen
    extra de la subida siguiente, p. ej. Global con hora estimada) y el tramo andando
    intermedio. La llegada final no cambia. Al final, el tramo andando inicial se pega
    a la primera guagua.

    Parámetros:
        red, c: red y consulta.
        it: itinerario a modificar in situ.
    """
    idx = [i for i, t in enumerate(it.tramos) if t.tipo == "guagua"]
    for j in range(len(idx) - 2, -1, -1):
        tr, sig = it.tramos[idx[j]], it.tramos[idx[j + 1]]
        andar = sum(it.tramos[i].segundos for i in range(idx[j] + 1, idx[j + 1]))
        # Mismo margen que usa RAPTOR: mínimo + margen de la llegada estimada de `tr` +
        # margen de la subida estimada a `sig`. Al cambiar de viaje, la ruta y la parada
        # de bajada de `tr` no cambian, así que su margen de llegada tampoco.
        limite = (sig.salida - c.trasbordo_min - red.margen_llegada(tr.ruta, tr.pos_bajada)
                  - red.margen_subida(sig.ruta, sig.pos_subida) - andar)
        v, d = ultimo_viaje_antes(red, c, tr.ruta, tr.pos_bajada, limite)
        if v >= 0 and red.salida(v, tr.pos_subida) + d * DIA >= tr.salida:
            tr.viaje, tr.dia = v, d
            tr.salida = red.salida(v, tr.pos_subida) + d * DIA
            tr.llegada = red.llegada(v, tr.pos_bajada) + d * DIA
            t_ini = tr.llegada
            for i in range(idx[j] + 1, idx[j + 1]):  # los tramos andando empiezan al bajarse
                dur = it.tramos[i].segundos
                it.tramos[i].salida, it.tramos[i].llegada = t_ini, t_ini + dur
                t_ini += dur
    if idx and idx[0] > 0:
        primera = it.tramos[idx[0]]
        acceso = it.tramos[0]
        dur = acceso.segundos
        acceso.llegada, acceso.salida = primera.salida, primera.salida - dur
