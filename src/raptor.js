// Núcleo de RAPTOR. Port línea a línea de pipeline/raptor_ref/raptor.py (el oráculo):
// mismas etiquetas, mismo orden de recorrido y mismos desempates, para dar exactamente
// los mismos itinerarios. Ver ese fichero para la explicación del algoritmo.

import { llegada, margenLlegada, margenSubida, paradaDeRuta, salida } from "./paquete.js";

export const INF = 2147483647;
export const DIA = 86400;
export const DESPLAZAMIENTOS_DIA = [-1, 0, 1];
const NINGUNA = 0, ACCESO = 1, GUAGUA = 2, ANDAR = 3, HEREDADA = 4;

/** Un tramo del itinerario: en guagua o andando (desde/hasta = parada, o -1 = origen/destino). */
export class Tramo {
  /**
   * @param {string} tipo "guagua" | "andar".
   * @param {number} desde parada de inicio (-1 = origen).
   * @param {number} hasta parada de fin (-1 = destino).
   * @param {number} salidaS hora de salida (s).
   * @param {number} llegadaS hora de llegada (s).
   * @param {object} [extra] ruta, linea, viaje, dia, pos_subida, pos_bajada.
   */
  constructor(tipo, desde, hasta, salidaS, llegadaS, extra = {}) {
    this.tipo = tipo;
    this.desde = desde;
    this.hasta = hasta;
    this.salida = salidaS;
    this.llegada = llegadaS;
    this.ruta = extra.ruta ?? -1;
    this.linea = extra.linea ?? -1;
    this.viaje = extra.viaje ?? -1;
    this.dia = extra.dia ?? 0;
    this.pos_subida = extra.pos_subida ?? -1;
    this.pos_bajada = extra.pos_bajada ?? -1;
  }

  /** Duración del tramo en segundos. */
  get segundos() {
    return this.llegada - this.salida;
  }
}

/** Ruta completa de origen a destino. */
export class Itinerario {
  /**
   * @param {Tramo[]} tramos tramos en orden.
   * @param {boolean} [soloAndando] true si es el de "todo andando".
   * @param {number} [lineaForzada] línea forzada que lo generó (-1 = libre).
   */
  constructor(tramos = [], soloAndando = false, lineaForzada = -1) {
    this.tramos = tramos;
    this.solo_andando = soloAndando;
    this.linea_forzada = lineaForzada;
  }

  /** Hora de salida del origen (s). */
  get salida() {
    return this.tramos[0].salida;
  }

  /** Hora de llegada al destino (s). */
  get llegada() {
    return this.tramos[this.tramos.length - 1].llegada;
  }

  /** Tramos en guagua, en orden. */
  get guaguas() {
    return this.tramos.filter((t) => t.tipo === "guagua");
  }

  /** Número de trasbordos (guaguas - 1; 0 si va todo andando). */
  get trasbordos() {
    return Math.max(0, this.guaguas.length - 1);
  }

  /** Suma de los tramos andando (s). */
  get segundosAndando() {
    let s = 0;
    for (const t of this.tramos) if (t.tipo === "andar") s += t.segundos;
    return s;
  }

  /** Identificador para quitar duplicados: secuencia de (viaje, día) (texto). */
  firma() {
    if (this.solo_andando) return "andando";
    return this.guaguas.map((t) => `${t.viaje}/${t.dia}`).join(",");
  }
}

/**
 * True si la etiqueta (a, w) es estrictamente mejor que (a2, w2).
 * @param {number} a llegada candidata.
 * @param {number} w andado candidato.
 * @param {number} a2 llegada actual.
 * @param {number} w2 andado actual.
 * @returns {boolean}
 */
export function esMejor(a, w, a2, w2) {
  return a < a2 || (a === a2 && w < w2);
}

/**
 * Viaje activo de la ruta que sale en `pos` a partir de `listo` (mira los 3 días).
 * @param {object} red red.
 * @param {object} c consulta.
 * @param {number} ruta índice de ruta.
 * @param {number} pos posición de la parada.
 * @param {number} listo hora a partir de la que se puede subir.
 * @returns {[number, number]} [viaje, desplazamiento de día] o [-1, 0].
 */
export function primerViaje(red, c, ruta, pos, listo) {
  const ini = red.ruta_viajes_ini[ruta], n = red.ruta_n_viajes[ruta];
  let mejorViaje = -1, mejorDia = 0, mejorSalida = INF;
  for (let dIdx = 0; dIdx < 3; dIdx++) {
    const d = DESPLAZAMIENTOS_DIA[dIdx];
    const objetivo = listo - d * DIA;
    let lo = ini, hi = ini + n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (salida(red, mid, pos) < objetivo) lo = mid + 1;
      else hi = mid;
    }
    const activos = c.servicios_activos[dIdx];
    for (let t = lo; t < ini + n; t++) {
      if (activos[red.viaje_servicio[t]]) {
        const sal = salida(red, t, pos) + d * DIA;
        if (sal < mejorSalida) { mejorViaje = t; mejorDia = d; mejorSalida = sal; }
        break;
      }
    }
  }
  return [mejorViaje, mejorDia];
}

/**
 * Viaje activo que llega a `posBajada` lo más tarde posible sin pasar de `limite`.
 * @param {object} red red.
 * @param {object} c consulta.
 * @param {number} ruta índice de ruta.
 * @param {number} posBajada posición de bajada.
 * @param {number} limite hora máxima de llegada.
 * @returns {[number, number]} [viaje, desplazamiento de día] o [-1, 0].
 */
export function ultimoViajeAntes(red, c, ruta, posBajada, limite) {
  const ini = red.ruta_viajes_ini[ruta], n = red.ruta_n_viajes[ruta];
  let mejorViaje = -1, mejorDia = 0, mejorLlegada = -INF;
  for (let dIdx = 0; dIdx < 3; dIdx++) {
    const d = DESPLAZAMIENTOS_DIA[dIdx];
    const objetivo = limite - d * DIA;
    let lo = ini, hi = ini + n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (llegada(red, mid, posBajada) <= objetivo) lo = mid + 1;
      else hi = mid;
    }
    const activos = c.servicios_activos[dIdx];
    for (let t = lo - 1; t >= ini; t--) {
      if (activos[red.viaje_servicio[t]]) {
        const lleg = llegada(red, t, posBajada) + d * DIA;
        if (lleg > mejorLlegada) { mejorViaje = t; mejorDia = d; mejorLlegada = lleg; }
        break;
      }
    }
  }
  return [mejorViaje, mejorDia];
}

// Memoria de trabajo reutilizada entre ejecuciones: una consulta lanza hasta ~100
// ejecuciones y crear 15 matrices nuevas en cada una (~840 KB) satura el recolector de
// basura en el móvil. Se reinicializan con fill() al empezar cada ejecución. Es seguro
// porque el Worker ejecuta una sola consulta a la vez y reconstruir() copia los valores.
let memoria = null;

/**
 * Matrices de trabajo para S paradas y K rondas, reinicializadas.
 * @param {number} S paradas.
 * @param {number} K rondas.
 * @returns {object} matrices (K+1) x S.
 */
function matrices(S, K) {
  const iniciales = { lleg: INF, andado: INF, tipo: NINGUNA, previa: -1, creada: 0, busLleg: INF, busAnd: INF,
    busRuta: -1, busViaje: -1, busDia: 0, busPosSub: -1, busPosBaj: -1, busParadaSub: -1, marg: 0, busMarg: 0 };
  if (!memoria || memoria.S !== S || memoria.K < K) {
    memoria = { S, K, m: {} };
    for (const nombre of Object.keys(iniciales)) {
      memoria.m[nombre] = Array.from({ length: K + 1 }, () => new Int32Array(S));
    }
  }
  for (const [nombre, valor] of Object.entries(iniciales)) {
    for (let i = 0; i <= K; i++) memoria.m[nombre][i].fill(valor);
  }
  return memoria.m;
}

/**
 * Ejecuta RAPTOR y devuelve los itinerarios óptimos de Pareto (llegada, nº de guaguas).
 * @param {object} red red.
 * @param {object} c consulta: accesos, egresos ([parada, seg][]), hora, servicios_activos
 *   (3 Uint8Array), max_rondas, max_tramo_andar, rutas_permitidas (bool[]),
 *   trasbordo_min, linea_forzada, linea_forzada_final.
 * @returns {Itinerario[]}
 */
export function ejecutarRaptor(red, c) {
  const S = red.stop_ids.length, R = red.ruta_linea.length, K = c.max_rondas;
  const { lleg, andado, tipo, previa, creada, busLleg, busAnd, busRuta, busViaje, busDia, busPosSub, busPosBaj,
    busParadaSub, marg, busMarg } = matrices(S, K);

  const egresoSeg = new Int32Array(S).fill(-1);
  for (const [e, seg] of c.egresos) {
    if (seg <= c.max_tramo_andar && (egresoSeg[e] < 0 || seg < egresoSeg[e])) egresoSeg[e] = seg;
  }
  const finalForzada = c.linea_forzada_final >= 0;

  let marcadas = [];
  const enMarcadas = new Uint8Array(S);
  for (const [s, seg] of c.accesos) {
    const a = c.hora + seg;
    if (seg <= c.max_tramo_andar && esMejor(a, seg, lleg[0][s], andado[0][s])) {
      lleg[0][s] = a; andado[0][s] = seg; tipo[0][s] = ACCESO;
      if (!enMarcadas[s]) { enMarcadas[s] = 1; marcadas.push(s); }
    }
  }

  let mejorA = INF, mejorW = INF;
  const resultados = [];
  const desde = new Int32Array(R).fill(-1);

  for (let k = 1; k <= K; k++) {
    const llK = lleg[k], anK = andado[k], llP = lleg[k - 1], anP = andado[k - 1];
    for (let s = 0; s < S; s++) {
      llK[s] = llP[s]; anK[s] = anP[s];
      tipo[k][s] = llP[s] < INF ? HEREDADA : NINGUNA;
      creada[k][s] = creada[k - 1][s];
      marg[k][s] = marg[k - 1][s];
    }
    let regDest = null;

    // 1) Rutas que pasan por paradas mejoradas en la ronda anterior
    const cola = [];
    for (const s of marcadas) {
      const fin = red.parada_rutas_ini[s] + red.parada_rutas_n[s];
      for (let e = red.parada_rutas_ini[s]; e < fin; e++) {
        const r = red.parada_rutas_ruta[e], p = red.parada_rutas_pos[e];
        if (!c.rutas_permitidas[r]) continue;
        if (k === 1 && c.linea_forzada >= 0 && red.ruta_linea[r] !== c.linea_forzada) continue;
        if (desde[r] === -1) { cola.push(r); desde[r] = p; }
        else if (p < desde[r]) desde[r] = p;
      }
    }

    // 2) Recorrer cada ruta una vez
    const marca = new Uint8Array(S);
    const nuevas = [];
    for (const r of cola) {
      let viaje = -1, dia = 0, posSub = -1, paradaSub = -1, andSub = 0;
      const esFinal = finalForzada && red.ruta_linea[r] === c.linea_forzada_final;
      const np = red.ruta_n_paradas[r];
      for (let p = desde[r]; p < np; p++) {
        const s = paradaDeRuta(red, r, p);
        if (viaje >= 0 && esFinal && egresoSeg[s] >= 0) {
          const seg = egresoSeg[s];
          const aD = llegada(red, viaje, p) + dia * DIA + seg;
          const wD = andSub + seg;
          if (regDest === null || esMejor(aD, wD, regDest[0], regDest[1])) {
            regDest = [aD, wD, r, viaje, dia, posSub, p, paradaSub, s, seg];
          }
        }
        if (viaje >= 0) {
          const a = llegada(red, viaje, p) + dia * DIA;
          const actA = creada[k][s] > 0 ? llK[s] : INF;
          if (esMejor(a, andSub, actA, anK[s]) && esMejor(a, andSub, mejorA, mejorW)) {
            llK[s] = a; anK[s] = andSub; tipo[k][s] = GUAGUA; creada[k][s] = k;
            busLleg[k][s] = a; busAnd[k][s] = andSub;
            busRuta[k][s] = r; busViaje[k][s] = viaje; busDia[k][s] = dia;
            busPosSub[k][s] = posSub; busPosBaj[k][s] = p; busParadaSub[k][s] = paradaSub;
            marg[k][s] = busMarg[k][s] = margenLlegada(red, r, p);
            if (!marca[s]) { marca[s] = 1; nuevas.push(s); }
          }
        }
        if (llP[s] < INF && (k === 1 || creada[k - 1][s] > 0)) {
          let listo = llP[s];
          if (k > 1) listo += c.trasbordo_min + marg[k - 1][s] + margenSubida(red, r, p);
          if (viaje < 0 || listo <= salida(red, viaje, p) + dia * DIA) {
            const [nv, nd] = primerViaje(red, c, r, p, listo);
            if (nv >= 0) {
              const nuevaSal = salida(red, nv, p) + nd * DIA;
              const salActual = viaje >= 0 ? salida(red, viaje, p) + dia * DIA : INF;
              if (esMejor(nuevaSal, anP[s], salActual, andSub)) {
                viaje = nv; dia = nd; posSub = p; paradaSub = s; andSub = anP[s];
              }
            }
          }
        }
      }
      desde[r] = -1;
    }

    // 3) Transbordos a pie desde las paradas a las que se ha llegado en guagua
    const andando = [];
    for (const u of nuevas) {
      const fin = red.transb_ini[u] + red.transb_n[u];
      for (let e = red.transb_ini[u]; e < fin; e++) {
        const v = red.transb_destino[e], seg = red.transb_seg[e];
        const a = busLleg[k][u] + seg, w = busAnd[k][u] + seg;
        if (seg > c.max_tramo_andar) continue;
        const actA = creada[k][v] > 0 ? llK[v] : INF;
        if (esMejor(a, w, actA, anK[v]) && esMejor(a, w, mejorA, mejorW)) {
          llK[v] = a; anK[v] = w; tipo[k][v] = ANDAR; previa[k][v] = u; creada[k][v] = k;
          marg[k][v] = busMarg[k][u];
          if (!marca[v]) { marca[v] = 1; andando.push(v); }
        }
      }
    }
    marcadas = nuevas.concat(andando);

    // 4) Mejor llegada al destino en esta ronda
    let rondaA = INF, rondaW = INF, rondaE = -1, rondaSeg = 0;
    if (finalForzada) {
      if (regDest !== null) { rondaA = regDest[0]; rondaW = regDest[1]; rondaE = regDest[8]; rondaSeg = regDest[9]; }
    } else {
      for (const [e, seg] of c.egresos) {
        if (seg > c.max_tramo_andar) continue;
        let a, w;
        if (seg === 0) {
          if (creada[k][e] > 0) { a = llK[e]; w = anK[e]; } else { a = INF; w = INF; }
        } else { a = busLleg[k][e]; w = busAnd[k][e]; }
        if (a < INF && esMejor(a + seg, w + seg, rondaA, rondaW)) {
          rondaA = a + seg; rondaW = w + seg; rondaE = e; rondaSeg = seg;
        }
      }
    }
    if (rondaE >= 0 && esMejor(rondaA, rondaW, mejorA, mejorW)) {
      if (rondaA < mejorA) {
        resultados.push(reconstruir(red, k, rondaE, rondaSeg,
          { lleg, andado, tipo, previa, busLleg, busRuta, busViaje, busDia, busPosSub, busPosBaj, busParadaSub },
          finalForzada ? regDest : null));
      }
      mejorA = rondaA; mejorW = rondaW;
    }
    if (marcadas.length === 0) break;
  }
  return resultados;
}

/**
 * Reconstruye el itinerario hacia atrás desde la parada de egreso `e` en la ronda `k`.
 * @param {object} red red.
 * @param {number} k ronda.
 * @param {number} e parada de egreso.
 * @param {number} segEgreso segundos andando de `e` al destino.
 * @param {object} m matrices de etiquetas.
 * @param {Array|null} ultimo registro de la última guagua (modo "última guagua forzada").
 * @returns {Itinerario}
 */
function reconstruir(red, k, e, segEgreso, m, ultimo) {
  const tramos = [];
  let s, ronda, desdeBus;
  if (ultimo !== null) {
    const [, , r, v, d, ps, pb, sub] = ultimo;
    const llegadaBus = llegada(red, v, pb) + d * DIA;
    if (segEgreso > 0) tramos.push(new Tramo("andar", e, -1, llegadaBus, llegadaBus + segEgreso));
    tramos.push(new Tramo("guagua", sub, e, salida(red, v, ps) + d * DIA, llegadaBus,
      { ruta: r, linea: red.ruta_linea[r], viaje: v, dia: d, pos_subida: ps, pos_bajada: pb }));
    s = sub; ronda = k - 1; desdeBus = false;
  } else {
    if (segEgreso > 0) tramos.push(new Tramo("andar", e, -1, m.busLleg[k][e], m.busLleg[k][e] + segEgreso));
    s = e; ronda = k; desdeBus = segEgreso > 0;
  }
  for (;;) {
    const t = desdeBus ? GUAGUA : m.tipo[ronda][s];
    desdeBus = false;
    if (t === HEREDADA) {
      ronda -= 1;
    } else if (t === ANDAR) {
      const u = m.previa[ronda][s];
      tramos.push(new Tramo("andar", u, s, m.busLleg[ronda][u], m.lleg[ronda][s]));
      s = u; desdeBus = true;
    } else if (t === GUAGUA) {
      const v = m.busViaje[ronda][s], d = m.busDia[ronda][s], r = m.busRuta[ronda][s];
      const ps = m.busPosSub[ronda][s], pb = m.busPosBaj[ronda][s];
      tramos.push(new Tramo("guagua", m.busParadaSub[ronda][s], s,
        salida(red, v, ps) + d * DIA, llegada(red, v, pb) + d * DIA,
        { ruta: r, linea: red.ruta_linea[r], viaje: v, dia: d, pos_subida: ps, pos_bajada: pb }));
      s = m.busParadaSub[ronda][s]; ronda -= 1;
    } else if (t === ACCESO) {
      if (m.andado[0][s] > 0) tramos.push(new Tramo("andar", -1, s, m.lleg[0][s] - m.andado[0][s], m.lleg[0][s]));
      break;
    } else {
      throw new Error("Etiqueta sin origen al reconstruir (bug del router)");
    }
  }
  tramos.reverse();
  return new Itinerario(tramos);
}

/**
 * Retrasa cada guagua (salvo la última) al último viaje que sigue enlazando con la siguiente.
 * @param {object} red red.
 * @param {object} c consulta.
 * @param {Itinerario} it itinerario a modificar in situ.
 */
export function ajustarSalida(red, c, it) {
  const idx = [];
  it.tramos.forEach((t, i) => { if (t.tipo === "guagua") idx.push(i); });
  for (let j = idx.length - 2; j >= 0; j--) {
    const tr = it.tramos[idx[j]], sig = it.tramos[idx[j + 1]];
    let andar = 0;
    for (let i = idx[j] + 1; i < idx[j + 1]; i++) andar += it.tramos[i].segundos;
    const limite = sig.salida - c.trasbordo_min - margenLlegada(red, tr.ruta, tr.pos_bajada)
      - margenSubida(red, sig.ruta, sig.pos_subida) - andar;
    const [v, d] = ultimoViajeAntes(red, c, tr.ruta, tr.pos_bajada, limite);
    if (v >= 0 && salida(red, v, tr.pos_subida) + d * DIA >= tr.salida) {
      tr.viaje = v; tr.dia = d;
      tr.salida = salida(red, v, tr.pos_subida) + d * DIA;
      tr.llegada = llegada(red, v, tr.pos_bajada) + d * DIA;
      let tIni = tr.llegada;
      for (let i = idx[j] + 1; i < idx[j + 1]; i++) {
        const dur = it.tramos[i].segundos;
        it.tramos[i].salida = tIni; it.tramos[i].llegada = tIni + dur;
        tIni += dur;
      }
    }
  }
  if (idx.length && idx[0] > 0) {
    const primera = it.tramos[idx[0]], acceso = it.tramos[0];
    const dur = acceso.segundos;
    acceso.llegada = primera.salida; acceso.salida = primera.salida - dur;
  }
}
