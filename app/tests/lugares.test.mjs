// Mismo lugar como origen y destino (app/src/lugares.js).

import assert from "node:assert/strict";
import { test } from "node:test";

import { fueraDeGranCanaria, mismoLugar } from "../src/lugares.js";

test("mismo lugar: mismas paradas o alguna en común", () => {
  const grupo = { ids: ["OTR:1", "OTR:2", "MUN:3"] };
  assert.equal(mismoLugar(grupo, { ids: ["MUN:3", "OTR:1", "OTR:2"] }), true);
  assert.equal(mismoLugar(grupo, { ids: ["OTR:2"] }), true); // un andén del propio grupo
  assert.equal(mismoLugar({ ids: ["OTR:2"] }, grupo), true);
});

test("fuera de Gran Canaria: otras islas y Madrid sí; los extremos de la isla y una posición sin coordenadas, no", () => {
  const p = (lat, lon) => ({ lat, lon });
  assert.deepEqual([p(28.4636, -16.2518), p(28.963, -13.5477), p(40.4168, -3.7038)].map(fueraDeGranCanaria), [true, true, true]);
  // La Isleta, Maspalomas, Agaete y el puerto de Arinaga
  assert.deepEqual([p(28.17, -15.41), p(27.735, -15.598), p(28.1, -15.708), p(27.846, -15.387)].map(fueraDeGranCanaria), [false, false, false, false]);
  assert.equal(fueraDeGranCanaria({}), false);
});

test("lugares distintos, o alguno sin elegir: no es el mismo", () => {
  assert.equal(mismoLugar({ ids: ["MUN:31"] }, { ids: ["MUN:32"] }), false); // las 2 aceras
  assert.equal(mismoLugar({ ids: ["MUN:1"] }, { ids: ["OTR:1"] }), false);     // mismo número, otro operador
  assert.equal(mismoLugar(null, { ids: ["MUN:1"] }), false);
  assert.equal(mismoLugar({ ids: ["MUN:1"] }, null), false);
});
