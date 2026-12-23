// "Sal a las HH:MM" (con el margen restado, sin enseñarlo) y "Vas justo: sal ya" (planificador.salidaConMargen), igual que en Python.
import assert from "node:assert/strict";
import { test } from "node:test";

import { salidaConMargen, textoSalida } from "../src/planificador.js";

/**
 * Red e itinerario mínimos: andar de 08:50 a 09:00 y subir a una guagua a las 09:00 (posición 3 de la ruta 0).
 * @param {boolean} estimada si la hora de la guagua en esa parada es estimada.
 * @param {number} margen margen de subida con hora estimada (s).
 * @returns {{red: object, it: object}}
 */
function rutaQueEmpiezaAndando(estimada, margen) {
  const red = { ruta_paradas_ini: [0], ruta_estimada: [0, 0, 0, estimada ? 1 : 0], ruta_margen: [0, 0, 0, margen] };
  const bus = { tipo: "guagua", salida: 9 * 3600, ruta: 0, pos_subida: 3 };
  return { red, it: { tramos: [{ tipo: "andar", salida: 8 * 3600 + 50 * 60, llegada: 9 * 3600 }, bus], guaguas: [bus], solo_andando: false } };
}

test("salida con margen: 2 min con hora publicada, el de la línea con hora estimada, y «Vas justo» si ya ha pasado", () => {
  const p = { margen_salida_s: 120 };
  let { red, it } = rutaQueEmpiezaAndando(false, 0);
  let s = salidaConMargen(red, it, 8 * 3600 + 40 * 60, p);
  assert.deepEqual(s, { hora: 8 * 3600 + 48 * 60, margen_s: 120, justo: false });
  assert.equal(textoSalida(s), "Sal a las 08:48");
  s = salidaConMargen(red, it, 8 * 3600 + 49 * 60, p);   // consulta a las 08:49: la hora con margen ya ha pasado
  assert.equal(s.justo, true);
  assert.equal(textoSalida(s), "Vas justo: sal ya");
  ({ red, it } = rutaQueEmpiezaAndando(true, 300));
  assert.equal(textoSalida(salidaConMargen(red, it, 8 * 3600, p)), "Sal a las 08:45");
  assert.equal(salidaConMargen(red, { tramos: [it.guaguas[0]], guaguas: it.guaguas, solo_andando: false }, 0, p), null);
  assert.equal(textoSalida(null), "");
});
