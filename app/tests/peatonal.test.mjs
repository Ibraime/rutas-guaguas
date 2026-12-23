// Enganche de un punto libre fuera de la red a pie (peatonal.js), con el grafo sintético de los
// casos de referencia. Los mismos casos, en tests/test_grafo_peatonal.py.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { aLocal, desdePunto, enganchar, leerPeatonal } from "../src/peatonal.js";
import { SINTETICA } from "./apoyo.mjs";

/**
 * Grafo sintético que cuenta las casillas de la rejilla que se miran.
 * @returns {{g: object, miradas: function(): number}}
 */
function grafoContado() {
  const g = leerPeatonal(gunzipSync(readFileSync(join(`${SINTETICA}_peatonal`, "peatonal.bin.gz"))));
  const mirar = g.celdas.get.bind(g.celdas);
  let n = 0;
  g.celdas.get = (c) => { n++; return mirar(c); };
  return { g, miradas: () => n };
}

/**
 * Punto a `m` metros al norte del nodo más al norte del grafo.
 * @param {object} g grafo.
 * @param {number} m metros.
 * @returns {[number, number]} lat, lon.
 */
function alNorte(g, m) {
  let i = 0;
  g.latE5.forEach((la, k) => { if (la > g.latE5[i]) i = k; });
  return [(g.latE5[i] + m / g.ky) / 1e5, g.lonE5[i] / 1e5];
}

test("un punto fuera de la red, pero a menos de corte_m, se une a la vía más cercana", () => {
  const { g } = grafoContado(), punto = alNorte(g, 700);
  assert.ok(Math.abs(aLocal(g, ...punto)[1] - Math.max(...g.y) - 700) < 1);
  const eng = enganchar(g, ...punto);
  assert.equal(eng.length, 1);
  assert.equal(eng[0][2], 0);   // la unión no cuesta
  assert.ok(desdePunto(g, ...punto).dist.some((d) => d >= 0));
});

test("un punto a más de corte_m de la red no se engancha, y se sabe sin recorrer la zona", () => {
  // 12 km: doblando el radio sin límite serían unas 90.000 casillas; con Madrid, millones
  const { g, miradas } = grafoContado(), eng = enganchar(g, ...alNorte(g, 12000));
  assert.deepEqual([eng, miradas() < 20000], [[], true], `${miradas()} casillas miradas`);
  const antes = miradas(), madrid = desdePunto(g, 40.4168, -3.7038);
  assert.deepEqual([madrid.enganche, madrid.fuentes, madrid.dist.some((d) => d >= 0)], [[], [], false]);
  assert.ok(miradas() - antes < 20000, `${miradas() - antes} casillas miradas`);
});

test("el límite del enganche es corte_m exacto en recta a la vía, no el radio de la búsqueda", () => {
  const { g } = grafoContado();
  assert.deepEqual([-1, 1].map((m) => enganchar(g, ...alNorte(g, g.corte_dm / 10 + m)).length), [1, 0]);
});
