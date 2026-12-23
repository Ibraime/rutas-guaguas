// Dobles y redes inventadas que usan varios tests (no es un test: node --test no lo ejecuta).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { operadoresDe } from "../src/operadores.js";
import { crearRed } from "../src/paquete.js";
import { avanzar, estadoInicial } from "../src/seguimiento.js";

/** Carpeta del paquete sintético de los casos de referencia. */
export const SINTETICA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tests", "datos", "referencia", "sintetica");

/** Operadores de redDeViajes(), con el formato de red.json: el principal y uno adicional inventado. */
export const OPERADORES = {
  municipales: { nombre: "Guaguas Municipales", corto: "Municipales", letra: "M", prefijo: "", color: "", color_texto: "", principal: true, textos: {} },
  otro: { nombre: "Otra Empresa", corto: "Otra", letra: "X", prefijo: "X", color: "1D5C8C", color_texto: "FFFFFF", principal: false,
    textos: { ejemplo: "X12", estimada: "Otra solo publica la salida desde la cabecera", recorrido: "El recorrido de Otra es aproximado.",
      recorridos: "aproximados, el camino más corto" } },
};

/**
 * Red sintética de los casos de referencia, sin comprimir.
 * @returns {object} red.
 */
export function redSintetica() {
  const m = JSON.parse(readFileSync(join(SINTETICA, "red.json"), "utf-8"));
  const b = readFileSync(join(SINTETICA, "red.bin"));
  return crearRed(m, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

/**
 * Red inventada a partir de sus viajes, todos con un mismo servicio que circula cada día y sin
 * trasbordos a pie. Los viajes de una misma línea tienen que ser consecutivos, con las mismas
 * paradas y en orden de salida (cada línea es una ruta de RAPTOR).
 * @param {string[]} paradas nombre de cada parada (es también su id).
 * @param {Array<{linea: string, paradas: string[], horas: number[], operador?: string, margenSubida?: number, margenLlegada?: number}>} viajes
 *   horas: la de cada parada (segundos; se llega y se sale a la vez). operador: "municipales" si
 *   no se indica, u "otro" (inventado, con prefijo "X"). margenSubida y margenLlegada: margen de trasbordo al subir y al bajarse en las
 *   paradas que no son la cabecera (hora estimada).
 * @returns {object} red con los campos que usa el planificador.
 */
export function redDeViajes(paradas, viajes) {
  const red = {
    manifiesto: { calendario: { primer_dia: "2026-01-01", dias: 730, bytes_por_dia: 1 } }, n_servicios: 1,
    operadores: operadoresDe({ operadores_info: OPERADORES }),
    servicios_por_dia: new Uint8Array(730).fill(1),
    stop_ids: paradas, stop_nombres: paradas, stop_lat: paradas.map(() => 28.1), stop_lon: paradas.map((_, i) => -15.4 + i * 0.05),
    linea_ids: [], linea_nombres: [], linea_largos: [], linea_operador: [], linea_colores: [], linea_colores_texto: [],
    ruta_linea: [], ruta_paradas_ini: [], ruta_n_paradas: [], ruta_paradas: [], ruta_estimada: [], ruta_margen: [],
    ruta_margen_llegada: [], ruta_viajes_ini: [], ruta_n_viajes: [],
    viaje_servicio: [], viaje_destino: [], viaje_horas_ini: [], llegadas: [], salidas: [],
    parada_rutas_ini: [], parada_rutas_n: [], parada_rutas_ruta: [], parada_rutas_pos: [],
  };
  for (const v of viajes) {
    if (red.linea_nombres.at(-1) !== v.linea) {
      red.ruta_linea.push(red.linea_nombres.length);
      red.linea_ids.push(`${v.operador ?? "municipales"}:${v.linea}`);
      red.linea_nombres.push(v.linea);
      red.linea_largos.push(v.linea);
      red.linea_operador.push(v.operador ?? "municipales");
      red.ruta_paradas_ini.push(red.ruta_paradas.length);
      red.ruta_n_paradas.push(v.paradas.length);
      red.ruta_viajes_ini.push(red.viaje_servicio.length);
      red.ruta_n_viajes.push(0);
      v.paradas.forEach((s, q) => {
        red.ruta_paradas.push(paradas.indexOf(s));
        red.ruta_estimada.push(q && (v.margenLlegada || v.margenSubida) ? 1 : 0);
        red.ruta_margen.push(q ? v.margenSubida ?? 0 : 0);
        red.ruta_margen_llegada.push(q ? v.margenLlegada ?? 0 : 0);
      });
    }
    red.ruta_n_viajes[red.ruta_n_viajes.length - 1]++;
    red.viaje_servicio.push(0);
    red.viaje_destino.push(v.paradas.at(-1));
    red.viaje_horas_ini.push(red.llegadas.length);
    red.llegadas.push(...v.horas);
    red.salidas.push(...v.horas);
  }
  paradas.forEach((_, s) => {
    red.parada_rutas_ini.push(red.parada_rutas_ruta.length);
    red.ruta_linea.forEach((_l, r) => {
      for (let q = 0; q < red.ruta_n_paradas[r]; q++) {
        if (red.ruta_paradas[red.ruta_paradas_ini[r] + q] === s) { red.parada_rutas_ruta.push(r); red.parada_rutas_pos.push(q); }
      }
    });
    red.parada_rutas_n.push(red.parada_rutas_ruta.length - red.parada_rutas_ini[s]);
  });
  for (const pref of ["transb", "acc"]) {
    Object.assign(red, { [`${pref}_ini`]: paradas.map(() => 0), [`${pref}_n`]: paradas.map(() => 0), [`${pref}_destino`]: [], [`${pref}_seg`]: [] });
  }
  return red;
}

/** Elemento de un DOM mínimo: lo justo para lo que usan dom.js y enruta.js. */
class Elemento extends EventTarget {
  /** @param {string} etiqueta nombre de la etiqueta. */
  constructor(etiqueta) {
    super();
    Object.assign(this, { etiqueta, hijos: [], padre: null, className: "", hidden: false, dataset: {}, style: {}, atributos: {},
      offsetTop: 0, offsetHeight: 0, clientHeight: 0, scrollTop: 0, texto: "" });
    this.classList = { toggle: (c, si) => {
      const cs = new Set(this.className.split(" ").filter(Boolean));
      cs[si ? "add" : "delete"](c);
      this.className = [...cs].join(" ");
    } };
  }
  /** Texto propio y de los hijos. */
  get textContent() { return this.texto + this.hijos.map((h) => (typeof h === "string" ? h : h.textContent)).join(""); }
  set textContent(t) { this.hijos = []; this.texto = t; }
  /** Pone un atributo ("hidden" también como propiedad). */
  setAttribute(k, v) { this.atributos[k] = v; if (k === "hidden") this.hidden = true; }
  /** Quita de su padre los nodos que se van a poner en otro sitio. */
  static soltar(nodos) { for (const n of nodos) if (n instanceof Elemento) n.remove(); }
  append(...nodos) { Elemento.soltar(nodos); this.hijos.push(...nodos); this.adoptar(nodos); }
  prepend(...nodos) { Elemento.soltar(nodos); this.hijos.unshift(...nodos); this.adoptar(nodos); }
  appendChild(nodo) { this.append(nodo); return nodo; }
  replaceChildren(...nodos) { this.hijos = []; this.append(...nodos); }
  /** Apunta este elemento como padre de los nodos. */
  adoptar(nodos) { for (const n of nodos) if (n instanceof Elemento) n.padre = this; }
  remove() { if (this.padre) this.padre.hijos = this.padre.hijos.filter((h) => h !== this); this.padre = null; }
  /** Primer descendiente con la clase de un selector ".clase" (el único que se admite). */
  querySelector(selector) {
    for (const h of this.hijos) {
      if (!(h instanceof Elemento)) continue;
      if (h.className.split(" ").includes(selector.slice(1))) return h;
      const r = h.querySelector(selector);
      if (r) return r;
    }
    return null;
  }
}

/**
 * Crea un elemento suelto del DOM falso.
 * @param {string} [etiqueta] nombre de la etiqueta.
 * @returns {Elemento}
 */
export const elemento = (etiqueta = "div") => new Elemento(etiqueta);

/**
 * Pone un `document` y un `localStorage` falsos en globalThis.
 * @returns {{almacen: Map<string, string>, quitar: function(): void}} lo guardado, y cómo dejarlo todo como estaba.
 */
export function ponerDom() {
  const antes = ["document", "localStorage"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const almacen = new Map();
  const documento = Object.assign(new EventTarget(), { visibilityState: "visible", createElement: elemento,
    createElementNS: (_, etiqueta) => elemento(etiqueta) });
  const local = { getItem: (k) => almacen.get(k) ?? null, setItem: (k, v) => almacen.set(k, String(v)), removeItem: (k) => almacen.delete(k) };
  for (const [k, value] of [["document", documento], ["localStorage", local]]) {
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  }
  return { almacen, quitar: () => {
    for (const [k, d] of antes) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  } };
}

/**
 * Aplica una serie de posiciones al seguimiento en ruta (seguimiento.js).
 * @param {object} geo ruta preparada (prepararRuta).
 * @param {object[]} posiciones posiciones del GPS.
 * @param {object} [e] estado de partida.
 * @returns {{e: object, avisos: object[]}} estado final y avisos, con su hora.
 */
export function recorrer(geo, posiciones, e = estadoInicial()) {
  const avisos = [];
  for (const p of posiciones) {
    const r = avanzar(geo, e, p);
    e = r.estado;
    avisos.push(...r.avisos.map((a) => ({ ...a, t: p.t })));
  }
  return { e, avisos };
}
