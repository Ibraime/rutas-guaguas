// Casos del router que no están en los de referencia: el margen de trasbordo de las horas
// estimadas (fallo conocido B11; el mismo caso, en tests/test_raptor.py) y, con el paquete real, que añadir un
// operador nunca empeore la llegada.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { crearRed } from "../src/paquete.js";
import { lugarDeParadas, opciones, parametrosDe, planificar } from "../src/planificador.js";
import { redDeViajes, redSintetica } from "./apoyo.mjs";

const h = (hh, mm) => hh * 3600 + mm * 60;
// A -> X (L1), X -> Y (M, o G de otro operador: llega 1 min antes, con 5 min de margen) y Y -> D (L3).
// Trasbordo de 2 min: con M (10:30) se coge la L3 de las 10:33; con G (10:29 + 5 min), la de las 11:33
const L1 = { linea: "L1", paradas: ["A", "X"], horas: [h(10, 0), h(10, 10)] };
const M = { linea: "M", paradas: ["X", "Y"], horas: [h(10, 20), h(10, 30)] };
const G = { linea: "G", paradas: ["X", "Y"], horas: [h(10, 20), h(10, 29)], operador: "otro", margenLlegada: 300 };
const L3 = [[h(10, 33), h(10, 55)], [h(11, 33), h(11, 55)]].map((horas) => ({ linea: "L3", paradas: ["Y", "D"], horas }));

/**
 * Mejor hora de llegada de A a D con esos viajes, saliendo a las 9:55.
 * @param {object[]} viajes viajes de redDeViajes().
 * @returns {number} segundos (Infinity si no hay ruta).
 */
function mejorLlegada(viajes) {
  const paradas = ["A", "X", "Y", "D", "C"];
  const red = redDeViajes(paradas, viajes), p = parametrosDe(redSintetica().manifiesto.parametros);
  const plan = planificar(red, lugarDeParadas(red, [0], "A"), lugarDeParadas(red, [3], "D"), "2026-11-24", h(9, 55), p, opciones());
  return Math.min(...plan.itinerarios.map((it) => it.llegada));
}

test("trasbordo con el margen de hora estimada: sin otra línea se pierde el enlace justo; con la de hora publicada, no", () => {
  assert.equal(mejorLlegada([L1, G, ...L3]), h(11, 55));
  assert.equal(mejorLlegada([L1, M, ...L3]), h(10, 55));
});

test("subir a mitad de línea: con hora estimada, no se coge la que pasa 4 min después; con hora publicada, sí", () => {
  const linea = (margenSubida) => [[h(10, 4), h(10, 14), h(10, 30)], [h(11, 4), h(11, 14), h(11, 30)]]
    .map((horas) => ({ linea: "S", paradas: ["C", "X", "D"], horas, margenSubida }));
  assert.equal(mejorLlegada([L1, ...linea(0)]), h(10, 30));
  assert.equal(mejorLlegada([L1, ...linea(300)]), h(11, 30));
});

test("una guagua de hora estimada en el medio no tapa el enlace mejor de otra línea", {
  todo: "Fallo conocido B11: RAPTOR guarda solo la llegada más temprana, sin contar el margen de trasbordo",
}, () => {
  assert.equal(mejorLlegada([L1, G, M, ...L3]), h(10, 55));
});

const REAL = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "datos", "app");
test("paquete real: «ambos» no llega más tarde que un solo operador", {
  skip: process.env.PRUEBAS_RAPIDAS === "1" ? "suite rápida" : existsSync(join(REAL, "red.bin")) ? false : "sin paquete real",
}, () => {
  const b = readFileSync(join(REAL, "red.bin"));
  const red = crearRed(JSON.parse(readFileSync(join(REAL, "red.json"), "utf-8")), b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const p = parametrosDe(red.manifiesto.parametros), porOperador = Object.fromEntries(red.manifiesto.operadores.map((o) => [o, new Set()]));
  // Paradas de cada operador: las de sus líneas (las de otro no se comparten)
  red.ruta_linea.forEach((l, r) => {
    for (let q = 0; q < red.ruta_n_paradas[r]; q++) porOperador[red.linea_operador[l]].add(red.ruta_paradas[red.ruta_paradas_ini[r] + q]);
  });
  // Pares repartidos por toda la lista, siempre los mismos (sin azar: un fallo se puede repetir)
  let comparados = 0;
  for (const [operador, conjunto] of Object.entries(porOperador)) {
    const ss = [...conjunto].sort((a, b) => a - b);
    for (let i = 0; i < 12; i++) {
      const par = [ss[(i * 131) % ss.length], ss[(i * 379 + 57) % ss.length]].map((s) => lugarDeParadas(red, [s], ""));
      const llega = (op) => Math.min(...planificar(red, ...par, "2027-01-13", h(7 + (i % 14), 10), p, opciones({ operador: op }))
        .itinerarios.map((it) => it.llegada));
      const solo = llega(operador);
      if (solo === Infinity) continue;
      comparados++;
      assert.ok(llega("ambos") <= solo, `${par.map((l) => red.stop_ids[l.paradas_propias[0]])} a las ${7 + (i % 14)}:10, solo ${operador}`);
    }
  }
  assert.ok(comparados >= 12, `solo ${comparados} pares con ruta`);
});
