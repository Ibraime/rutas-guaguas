// Selector de hora (app/src/reloj.js): geometría de las esferas y lectura de horas.
// La parte visual y táctil se prueba en Chrome (app/herramientas/probar_interfaz.mjs).

import assert from "node:assert/strict";
import { test } from "node:test";

import { HORA_VIEJA_MIN, horaDesdePunto, horaVieja, leerHora, minutoDesdePunto, posicionHora, posicionMinuto } from "../src/reloj.js";

const rel = ({ x, y }) => [x - 100, y - 100];

test("tocar cada una de las 24 horas da esa hora", () => {
  for (let h = 0; h < 24; h++) assert.equal(horaDesdePunto(...rel(posicionHora(h))), h);
});

test("el anillo interior es 00 y 13-23; el exterior, 1-12", () => {
  assert.equal(horaDesdePunto(0, -82), 12);
  assert.equal(horaDesdePunto(0, -54), 0);
  assert.equal(horaDesdePunto(82, 0), 3);
  assert.equal(horaDesdePunto(54, 0), 15);
  assert.equal(horaDesdePunto(0, 54), 18);
});

test("arrastrando se alcanza cada uno de los 60 minutos", () => {
  for (let m = 0; m < 60; m++) assert.equal(minutoDesdePunto(...rel(posicionMinuto(m)), 1), m);
});

test("un toque ajusta los minutos de 5 en 5, también cerca de las 12", () => {
  assert.equal(minutoDesdePunto(...rel(posicionMinuto(37)), 5), 35);
  assert.equal(minutoDesdePunto(...rel(posicionMinuto(38)), 5), 40);
  assert.equal(minutoDesdePunto(...rel(posicionMinuto(59)), 5), 0);
  assert.equal(minutoDesdePunto(...rel(posicionMinuto(2)), 5), 0);
});

test("la hora que puso la app se renueva si es vieja; la elegida a mano, nunca", () => {
  const t = Date.UTC(2026, 11, 3, 8, 0), min = 60000;
  assert.equal(horaVieja(t, t + (HORA_VIEJA_MIN - 1) * min), false);
  assert.equal(horaVieja(t, t + HORA_VIEJA_MIN * min), true);
  assert.equal(horaVieja(t, t + 24 * 60 * min), true);      // abierta desde ayer
  assert.equal(horaVieja(t, t - 60 * min), true);           // el reloj del móvil se ha atrasado
  assert.equal(horaVieja(t, t + min, 0), true);             // "Ir aquí": siempre la de ahora
  for (const m of [undefined, 0]) assert.equal(horaVieja(null, t + 24 * 60 * min, m), false);
});

test("un toque casi en el centro no elige nada", () => {
  assert.equal(horaDesdePunto(3, 3), null);
  assert.equal(minutoDesdePunto(0, 0, 5), null);
});

test("leerHora solo acepta HH:MM válidas (la URL se puede manipular)", () => {
  assert.deepEqual(leerHora("00:00"), { h: 0, m: 0 });
  assert.deepEqual(leerHora("23:59"), { h: 23, m: 59 });
  for (const malo of ["24:00", "12:60", "9:30", "12:5", "", null, undefined, "<b>", "12:30:00"]) {
    assert.equal(leerHora(malo), null, String(malo));
  }
});
