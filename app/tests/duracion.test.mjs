// Duración de las tarjetas, del detalle y del mapa (dom.js): la resta de las 2 horas que se ven.

import assert from "node:assert/strict";
import { test } from "node:test";

import { duracion, partesHora } from "../src/dom.js";

/**
 * Segundos desde las 00:00.
 * @param {number} h horas.
 * @param {number} m minutos.
 * @param {number} s segundos.
 * @returns {number}
 */
const a = (h, m, s) => h * 3600 + m * 60 + s;

test("la duración cuadra con las horas que se ven, aunque los segundos sumen otro minuto", () => {
  assert.equal(duracion(a(11, 13, 0), a(11, 55, 40)), "42 min");  // redondeando salían 43
  assert.equal(duracion(a(11, 13, 50), a(11, 55, 10)), "42 min"); // y aquí, 41
});

test("horas, horas justas y rutas que pasan la medianoche", () => {
  assert.equal(duracion(a(11, 12, 0), a(12, 18, 0)), "1 h 6 min");
  assert.equal(duracion(a(8, 0, 30), a(9, 0, 0)), "1 h");
  assert.equal(duracion(a(23, 50, 0), a(24, 10, 0)), "20 min");
  assert.equal(duracion(-a(0, 10, 0), a(0, 5, 30)), "15 min");    // sale el día anterior
});

test("siempre es la resta de partesHora()", () => {
  for (let s = 0; s < 120; s += 7) {
    const [desde, hasta] = [a(9, 59, 0) + s, a(10, 40, 0) + 3 * s];
    const min = (x) => { const [h, m] = partesHora(x).hhmm.split(":").map(Number); return h * 60 + m; };
    assert.equal(duracion(desde, hasta), `${min(hasta) - min(desde)} min`);
  }
});
