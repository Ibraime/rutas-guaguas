// Mismo lugar como origen y destino (app/src/lugares.js).

import assert from "node:assert/strict";
import { test } from "node:test";

import { mismoLugar } from "../src/lugares.js";

test("mismo lugar: mismas paradas o alguna en común", () => {
  const grupo = { ids: ["GLB:1", "GLB:2", "MUN:3"] };
  assert.equal(mismoLugar(grupo, { ids: ["MUN:3", "GLB:1", "GLB:2"] }), true);
  assert.equal(mismoLugar(grupo, { ids: ["GLB:2"] }), true); // un andén del propio grupo
  assert.equal(mismoLugar({ ids: ["GLB:2"] }, grupo), true);
});

test("lugares distintos, o alguno sin elegir: no es el mismo", () => {
  assert.equal(mismoLugar({ ids: ["MUN:100"] }, { ids: ["MUN:101"] }), false); // las 2 aceras
  assert.equal(mismoLugar({ ids: ["MUN:1"] }, { ids: ["GLB:1"] }), false);     // mismo número, otro operador
  assert.equal(mismoLugar(null, { ids: ["MUN:1"] }), false);
  assert.equal(mismoLugar({ ids: ["MUN:1"] }, null), false);
});
