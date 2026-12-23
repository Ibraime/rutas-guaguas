// Regla de guaguas sustituibles andando con destino en un punto (guaguaSustituible de planificador.js),
// con la red sintética y su grafo peatonal. Los mismos casos, en tests/test_grafo_peatonal.py. De A a un
// punto entre C y D: la L1 deja en C a las 8:10 y la L2 va de C a D (el punto queda algo más cerca de D).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { leerPeatonal, nodosDeParadas } from "../src/peatonal.js";
import { accesosReales, guaguaSustituible, lugarDeCoordenadas, lugarDeParadas, opciones, parametrosDe, planificar } from "../src/planificador.js";
import { Itinerario, Tramo } from "../src/raptor.js";
import { SINTETICA, redSintetica } from "./apoyo.mjs";

const PUNTO_CD = [28.1001, -15.3745], T_C = 8 * 3600 + 600;

/**
 * Red sintética con su grafo peatonal.
 * @param {{sinNodo?: string[], cd?: number}} [o] sinNodo: paradas que no están en el grafo (su acceso va en
 *   línea recta); cd: segundos de un camino conocido entre C y D (en los 2 sentidos).
 * @returns {object} red.
 */
function redGrafo({ sinNodo = [], cd = 0 } = {}) {
  const red = redSintetica();
  red.peatonal = leerPeatonal(gunzipSync(readFileSync(join(`${SINTETICA}_peatonal`, "peatonal.bin.gz"))));
  red.peatonal_nodo = nodosDeParadas(red.peatonal, red.stop_ids);
  for (const s of sinNodo) red.peatonal_nodo[red.stop_ids.indexOf(s)] = -1;
  const [C, D] = ["C", "D"].map((s) => red.stop_ids.indexOf(s));
  const vecinas = red.stop_ids.map((_, s) => (cd && s === C ? [D] : cd && s === D ? [C] : []));
  red.acc_n = vecinas.map((v) => v.length);
  red.acc_ini = vecinas.map((_, s) => vecinas.slice(0, s).flat().length);
  red.acc_destino = vecinas.flat();
  red.acc_seg = red.acc_destino.map(() => cd);
  red.acc_real = red.acc_destino.map(() => 1);
  return red;
}

const parametros = (red) => parametrosDe(red.manifiesto.parametros);

/**
 * guaguaSustituible() de la ruta A -L1-> C -L2-> D y andando hasta el punto.
 * @param {object} red de redGrafo().
 * @param {number} llegaD hora a la que la L2 llega a D (s).
 * @param {{punto?: number[], destino?: object, maxTramo?: number}} [o] destino: lugar en vez del punto (la ruta
 *   acaba en D, sin andar); maxTramo: máximo andando del usuario (s); el resto, parámetros que cambian (sust_*).
 * @returns {string|null}
 */
function sustituible(red, llegaD, { punto = PUNTO_CD, destino = null, maxTramo = 1200, ...params } = {}) {
  const p = { ...parametros(red), ...params }, [A, C, D] = ["A", "C", "D"].map((s) => red.stop_ids.indexOf(s));
  const tramos = [new Tramo("guagua", A, C, 8 * 3600, T_C, { linea: 0, viaje: 0 }), new Tramo("guagua", C, D, T_C, llegaD, { linea: 1, viaje: 1 })];
  const fin = destino ?? lugarDeCoordenadas(red, ...punto, "punto", p);
  if (!destino) tramos.push(new Tramo("andar", D, -1, llegaD, llegaD + new Map(fin.lejos).get(D)));
  return guaguaSustituible(red, lugarDeParadas(red, [A], "A"), fin, new Itinerario(tramos), p, maxTramo);
}

/**
 * Segundos andando desde C y desde D hasta el punto.
 * @param {object} red red.
 * @param {number[]} punto lat, lon.
 * @returns {number[]}
 */
function andando(red, punto = PUNTO_CD) {
  const lejos = new Map(lugarDeCoordenadas(red, ...punto, "punto", parametros(red)).lejos);
  return ["C", "D"].map((s) => lejos.get(red.stop_ids.indexOf(s)));
}

test("la última guagua a un punto se sustituye por el camino del grafo", () => {
  const red = redGrafo(), [deC, deD] = andando(red), p = parametros(red);
  assert.ok(deC - deD > 0 && deC - deD <= 180);
  assert.ok(sustituible(red, T_C + 600).startsWith("la L2 sobra: en su lugar se llega andando 8 min, "));
  // En una consulta completa: la L1 y andar sale, y la L1 + L2 queda como sustituible
  const plan = planificar(red, lugarDeParadas(red, [red.stop_ids.indexOf("A")], "A"), lugarDeCoordenadas(red, ...PUNTO_CD, "punto", p),
    "2026-11-24", 8 * 3600 - 300, p, opciones());
  const lineas = plan.itinerarios.map((it) => it.guaguas.map((t) => red.linea_nombres[t.linea]).join(" > "));
  assert.ok(lineas.includes("L1") && !lineas.includes("L1 > L2"), lineas.join("; "));
  assert.ok(plan.descartadas.some((d) => d.motivo === "sustituible" && d.itinerario.guaguas.length === 2));
});

test("la última guagua a un punto no se sustituye fuera de los límites (cada uno, en su último segundo)", () => {
  const red = redGrafo(), punto = [28.1001, -15.3740], [deC, deD] = andando(red, punto);
  const justo = T_C + deC - deD - 120; // la L2 llega 2 min antes que andando
  assert.ok(justo >= T_C);
  assert.ok(sustituible(red, justo, { punto }));
  assert.equal(sustituible(red, justo - 1, { punto }), null);
  assert.ok(sustituible(red, T_C + 600, { punto, sust_extra_s: deC - deD }));
  assert.equal(sustituible(red, T_C + 600, { punto, sust_extra_s: deC - deD - 1 }), null);
  assert.equal(sustituible(red, T_C + 600, { punto: [28.1001, -15.3710] }), null); // con los 3 min de verdad: junto a D
  assert.ok(sustituible(red, T_C + 600, { punto, maxTramo: deC }));
  assert.equal(sustituible(red, T_C + 600, { punto, maxTramo: deC - 1 }), null);
  assert.equal(sustituible(red, T_C + 600, { punto, sust_max_s: deC - 1 }), null);
});

test("un acceso en línea recta no sirve para sustituir, ni pasando por la bajada con un camino conocido", () => {
  const red = redGrafo({ sinNodo: ["C"] }), destino = lugarDeCoordenadas(red, ...PUNTO_CD, "punto", parametros(red));
  const [C, D] = ["C", "D"].map((s) => red.stop_ids.indexOf(s)), reales = accesosReales(red, destino);
  assert.ok(destino.lejos.some(([s]) => s === C) && !reales.has(C) && reales.has(D));
  assert.equal(sustituible(red, T_C + 600), null);
  const conocido = redGrafo({ sinNodo: ["C"], cd: 170 });
  assert.equal(sustituible(conocido, T_C + 600), null);
  // Sin grafo peatonal, todo es recta
  conocido.peatonal = null;
  assert.equal(sustituible(conocido, T_C + 600), null);
});

test("con destino en una parada, igual que antes: solo caminos conocidos entre paradas, no el grafo", () => {
  const red = redGrafo(), D = red.stop_ids.indexOf("D"), d = lugarDeParadas(red, [D], "D");
  assert.equal(accesosReales(red, d).size, 0);
  assert.equal(sustituible(red, T_C + 3000, { destino: d }), null);
  const conocido = redGrafo({ cd: 170 });
  assert.equal(sustituible(conocido, T_C + 600, { destino: lugarDeParadas(conocido, [D], "D") }),
    "la L2 sobra: en su lugar se llega andando 3 min, 7 min antes y 3 min más de andar");
});

test("la primera guagua desde un punto no se evalúa", () => {
  const red = redGrafo(), p = parametros(red), [A, C, D] = ["A", "C", "D"].map((s) => red.stop_ids.indexOf(s));
  const o = lugarDeCoordenadas(red, 28.1001, -15.3805, "junto a C", p);
  const it = new Itinerario([new Tramo("guagua", A, C, 8 * 3600, T_C, { linea: 0, viaje: 0 }),
    new Tramo("guagua", C, D, T_C, T_C + 600, { linea: 1, viaje: 1 })]);
  assert.ok(accesosReales(red, o).has(C));
  assert.equal(guaguaSustituible(red, o, lugarDeParadas(red, [D], "D"), it, p, 1200), null);
});
