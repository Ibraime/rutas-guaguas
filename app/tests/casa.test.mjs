// "Casa" guardada en localStorage: lectura, escritura, datos corruptos y fallos del
// almacenamiento (todo con try/catch: la app sigue funcionando sin casa).

import assert from "node:assert/strict";
import { test } from "node:test";

import { CLAVE, borrarCasa, esCasa, guardarCasa, leerCasa } from "../src/casa.js";

/** Almacenamiento en memoria con la interfaz de localStorage. */
class Memoria {
  constructor() { this.d = new Map(); }
  getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }
  setItem(k, v) { this.d.set(k, String(v)); }
  removeItem(k) { this.d.delete(k); }
}

/** Almacenamiento que falla siempre (como localStorage bloqueado). */
class Bloqueado {
  getItem() { throw new Error("SecurityError"); }
  setItem() { throw new Error("SecurityError"); }
  removeItem() { throw new Error("SecurityError"); }
}

/** Almacenamiento lleno: lee bien pero no deja escribir. */
class Lleno extends Memoria {
  setItem() { throw new Error("QuotaExceededError"); }
}

const CASA = { ids: ["MUN:100", "MUN:101"], nombre: "Calle de ejemplo, 1" };

test("guardar, leer y borrar la casa", () => {
  const s = new Memoria();
  assert.equal(leerCasa(s), null);
  assert.equal(guardarCasa({ ...CASA, paradas: [1, 2] }, s), true);
  assert.deepEqual(leerCasa(s), CASA); // solo se guardan stop_id y nombre (no índices)
  assert.deepEqual(JSON.parse(s.getItem(CLAVE)), CASA);
  assert.equal(borrarCasa(s), true);
  assert.equal(leerCasa(s), null);
});

test("datos corruptos o con otra forma: no hay casa (sin excepción)", () => {
  const s = new Memoria();
  for (const malo of ["{no es json", "null", "42", '"texto"', '{"ids":[],"nombre":"x"}', '{"ids":["A"],"nombre":""}',
    '{"ids":[1,2],"nombre":"x"}', '{"ids":"A","nombre":"x"}', JSON.stringify({ ids: ["A"], nombre: "x".repeat(201) })]) {
    s.setItem(CLAVE, malo);
    assert.equal(leerCasa(s), null, malo);
  }
});

test("almacenamiento bloqueado, lleno o inexistente: falla sin romper", () => {
  assert.equal(leerCasa(new Bloqueado()), null);
  assert.equal(guardarCasa(CASA, new Bloqueado()), false);
  assert.equal(borrarCasa(new Bloqueado()), false);
  assert.equal(guardarCasa(CASA, new Lleno()), false);
  assert.equal(leerCasa(null), null);
  assert.equal(guardarCasa(CASA, null), false);
});

test("no se guarda un lugar inválido", () => {
  const s = new Memoria();
  assert.equal(guardarCasa({ ids: [], nombre: "x" }, s), false);
  assert.equal(guardarCasa({ ids: ["A"], nombre: "" }, s), false);
  assert.equal(guardarCasa(null, s), false);
  assert.equal(s.getItem(CLAVE), null);
});

test("esCasa compara las paradas sin importar el orden", () => {
  assert.equal(esCasa({ ids: ["MUN:101", "MUN:100"] }, CASA), true);
  assert.equal(esCasa({ ids: ["MUN:100"] }, CASA), false);
  assert.equal(esCasa(null, CASA), false);
  assert.equal(esCasa({ ids: ["MUN:100"] }, null), false);
});
