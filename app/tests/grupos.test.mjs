// Agrupación de la lista de rutas por la guagua más larga (grupos.js), con rutas hechas a mano.

import assert from "node:assert/strict";
import { test } from "node:test";

import { agruparRutas, claveGrupo } from "../src/grupos.js";

/**
 * Tramo en guagua de prueba.
 * @param {number} viaje viaje.
 * @param {number} salida minuto de salida.
 * @param {number} llegada minuto de llegada.
 * @param {number} [metros] metros.
 * @returns {object}
 */
const g = (viaje, salida, llegada, metros = 1000) => ({ tipo: "guagua", viaje, dia: 0, salida: salida * 60, llegada: llegada * 60, metros });

/**
 * Ruta de prueba (los valores que usa la agrupación).
 * @param {object[]} tramos tramos.
 * @param {number} llegada minuto de llegada.
 * @param {number} andandoMin minutos andando.
 * @returns {object}
 */
const ruta = (tramos, llegada, andandoMin = 5) => ({
  tramos, llegada: llegada * 60, andando_s: andandoMin * 60,
  trasbordos: Math.max(0, tramos.filter((t) => t.tipo === "guagua").length - 1),
});

test("la guagua más larga: más minutos montado y, en empate, más metros", () => {
  assert.equal(claveGrupo(ruta([g(1, 0, 10), g(2, 12, 40)], 40)), "viaje 2/0");
  assert.equal(claveGrupo(ruta([g(1, 0, 20, 900), g(2, 25, 45, 5000)], 45)), "viaje 2/0");
  assert.equal(claveGrupo(ruta([g(1, 0, 20, 5000), g(2, 25, 45, 900)], 45)), "viaje 1/0");
  assert.equal(claveGrupo(ruta([{ tipo: "andar", salida: 0, llegada: 3000 }], 50, 50)), "andando");
});

test("agrupa por la guagua más larga y la cabeza es la primera de la lista", () => {
  const its = [
    ruta([g(1, 0, 5), g(9, 10, 50)], 50), // grupo del viaje 9
    ruta([g(2, 0, 40)], 52),              // grupo del viaje 2
    ruta([g(3, 2, 6), g(9, 10, 50)], 50), // viaje 9 otra vez
  ];
  const r = agruparRutas(its);
  assert.deepEqual(r.grupos.map((x) => [x.cabeza, x.resto]), [[0, [2]], [1, []]]);
  assert.equal(r.visibles, 2);
  assert.equal(r.condicion, 0);
});

test("la de menos andar escondida en un grupo sale suelta junto a su cabeza", () => {
  const its = [
    ruta([g(1, 0, 5), g(9, 10, 50)], 50, 12),
    ruta([g(2, 0, 40)], 52, 6),
    ruta([g(3, 2, 6), g(9, 10, 50)], 50, 2), // menos andar, en el grupo del viaje 9
  ];
  const r = agruparRutas(its);
  assert.deepEqual(r.grupos[0].fijadas, [{ indice: 2, criterios: ["Menos andar"] }]);
  assert.deepEqual(r.grupos[0].resto, []);
  assert.equal(r.condicion, 1);
});

test("más de 10 grupos: Ver más, salvo los que hagan falta para la condición", () => {
  // 12 rutas con trasbordo (12 grupos) que llegan cada vez más tarde; la última es la que menos anda
  const its = Array.from({ length: 12 }, (_, k) => ruta([g(k, 0, 30 + k), g(99, 40, 41)], 30 + k, k === 11 ? 1 : 10));
  const r = agruparRutas(its);
  assert.equal(r.grupos.length, 12);
  assert.equal(r.visibles, 11); // la 12.ª sube detrás de las 10 primeras
  assert.equal(r.grupos[10].cabeza, 11);
  assert.equal(r.condicion, 1);
  // Sin condición que cumplir: solo 10 visibles
  const sin = agruparRutas(Array.from({ length: 12 }, (_, k) => ruta([g(k, 0, 30 + k), g(99, 40, 41)], 30 + k, 10)));
  assert.equal(sin.visibles, 10);
});

test("la de menos trasbordos y la que llega antes se ven siempre", () => {
  const its = [
    ruta([g(1, 0, 5), g(9, 8, 45)], 45),            // llega antes, 1 trasbordo
    ruta([g(9, 8, 45), g(4, 50, 52)], 52),           // mismo viaje largo (9), 1 trasbordo
    ruta([g(7, 3, 9), g(9, 10, 46)], 46),            // grupo 9
    ruta([g(9, 9, 47)], 49),                         // directa (0 trasbordos), dentro del grupo 9
  ];
  const r = agruparRutas(its);
  assert.equal(r.grupos.length, 1);
  assert.equal(r.grupos[0].cabeza, 0);
  assert.deepEqual(r.grupos[0].fijadas, [{ indice: 3, criterios: ["Menos trasbordos"] }]);
  assert.deepEqual(r.grupos[0].resto, [1, 2]);
});

test("las directas y los planes B se ven siempre, aunque haya más de 10 grupos", () => {
  const lentas = Array.from({ length: 11 }, (_, k) => ruta([g(k, 0, 30), g(99, 40, 41)], 41));
  const directa = ruta([g(50, 0, 60)], 60, 9);
  const b1 = { ...ruta([g(60, 0, 20), g(61, 25, 65)], 65, 9), plan_b: "tarjeta 3" };
  const b2 = { ...ruta([g(62, 0, 20), g(63, 25, 70)], 70, 9), plan_b: "tarjeta 3" };
  const r = agruparRutas([...lentas, directa, b1, b2]);
  const vistos = r.grupos.slice(0, r.visibles).map((x) => [x.cabeza, x.resto]);
  assert.deepEqual(vistos.slice(10), [[11, []], [12, [13]]]); // las 2 de plan B, en 1 sola tarjeta
  assert.equal(r.grupos.length, 13);
});

test("una directa que no es la cabeza de su grupo sale suelta", () => {
  const its = [
    ruta([g(1, 0, 5), g(9, 8, 45)], 45, 5),
    ruta([g(7, 0, 9)], 46, 5),
    ruta([g(9, 8, 45)], 47, 5), // misma guagua 9, directa
  ];
  assert.deepEqual(agruparRutas(its).grupos[0].fijadas, [{ indice: 2, criterios: ["Directa"] }]);
});

test("sin rutas, nada que agrupar", () => {
  assert.deepEqual(agruparRutas([]), { grupos: [], visibles: 0, condicion: 0 });
});
