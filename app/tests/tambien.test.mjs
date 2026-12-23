// «También» (vista.alternativasDe): otras primeras guaguas, que pasan antes que la de la ruta, para la
// misma conexión. Con una red inventada: la A y la B van a T, donde se coge la C.

import assert from "node:assert/strict";
import { test } from "node:test";

import { Itinerario, Tramo } from "../src/raptor.js";
import { alternativasDe } from "../src/vista.js";
import { redDeViajes } from "./apoyo.mjs";

const h = (t) => Number(t.slice(0, 2)) * 3600 + Number(t.slice(3)) * 60;
const LLEGADA_T = h("08:35");

/**
 * Ruta que empieza andando: 1.ª guagua hasta T y después la C de las 08:40 hasta D.
 * @param {object} red red de redB().
 * @param {number} l índice de la 1.ª línea (0 = A, 1 = B).
 * @param {number} andar minutos andando hasta su parada.
 * @returns {Itinerario}
 */
function ruta(red, l, andar) {
  const s = red.ruta_paradas[red.ruta_paradas_ini[l]], hora = red.salidas[red.viaje_horas_ini[l]];
  const guagua = (r, desde, hasta, sal, lle) => new Tramo("guagua", desde, hasta, sal, lle, { ruta: r, linea: r, viaje: r, pos_subida: 0, pos_bajada: 1 });
  return new Itinerario([new Tramo("andar", -1, s, hora - andar * 60, hora), guagua(l, s, 2, hora, LLEGADA_T), guagua(2, 2, 3, h("08:40"), h("09:00"))]);
}

/**
 * Red con la A de las 08:20 desde "Cerca", la B desde "Lejos" a la hora pedida y la C.
 * @param {string} horaB hora de la B.
 * @returns {object} red.
 */
const redB = (horaB) => redDeViajes(["Cerca", "Lejos", "T", "D"], [
  { linea: "A", paradas: ["Cerca", "T"], horas: [h("08:20"), LLEGADA_T] },
  { linea: "B", paradas: ["Lejos", "T"], horas: [h(horaB), LLEGADA_T] },
  { linea: "C", paradas: ["T", "D"], horas: [h("08:40"), h("09:00")] }]);

/**
 * Lo que dice «También» en la ruta de la A con la de la B descartada por dominada.
 * @param {string} horaB hora de la B.
 * @param {number} andarB minutos andando hasta la parada de la B (hasta la de la A, 2).
 * @returns {Array<[string, number, string]>} línea, hora y parada.
 */
function tambien(horaB, andarB) {
  const red = redB(horaB);
  const plan = { descartadas: [{ itinerario: ruta(red, 1, andarB), motivo: "dominada" }] };
  return alternativasDe(red, ruta(red, 0, 2), plan).map((a) => [a.linea.nombre, a.hora, a.parada]);
}

test("«También» ofrece la guagua que pasa antes que la de la ruta", () => {
  assert.deepEqual(tambien("08:15", 5), [["B", h("08:15"), "Lejos"]]);
  // Aunque se salga de casa después: su parada está más cerca
  assert.deepEqual(tambien("08:19", 0), [["B", h("08:19"), "Lejos"]]);
});

test("«También» no ofrece una guagua que pasa después o a la vez, aunque se salga antes de casa por andar más", () => {
  assert.deepEqual(tambien("08:25", 10), []);
  assert.deepEqual(tambien("08:20", 10), []);
});
