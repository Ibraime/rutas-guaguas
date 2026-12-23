// Tema de la app (Claro u Oscuro): guardar con fallos de almacenamiento, aplicar y saber si se
// ve oscuro. Y src/tema-inicio.js (script clásico, antes de pintar): misma clave, la primera vez
// el del sistema (y se guarda), después siempre el guardado.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { CLAVE, TEMAS, aplicarTema, guardarTema, temaDelSistema, temaElegido, temaOscuro } from "../src/tema.js";

/** Documento mínimo: solo <html> con su dataset. */
const documento = () => ({ documentElement: { dataset: {} } });

/** Almacenamiento en memoria; con `roto`, cada llamada lanza (modo privado, cuota llena...). */
function almacen(roto = false) {
  const m = new Map();
  const f = (fn) => (...a) => { if (roto) throw new Error("bloqueado"); return fn(...a); };
  return { m, getItem: f((k) => m.get(k) ?? null), setItem: f((k, v) => m.set(k, String(v))), removeItem: f((k) => m.delete(k)) };
}

const oscuroSistema = () => ({ matches: true }), claroSistema = () => ({ matches: false });

test("tema: 2 opciones (sin Automático), aplicar y consultar", () => {
  assert.deepEqual(Object.keys(TEMAS), ["claro", "oscuro"]);
  assert.equal(temaDelSistema(oscuroSistema), "oscuro");
  assert.equal(temaDelSistema(claroSistema), "claro");
  assert.equal(temaDelSistema(undefined), "claro", "sin matchMedia: claro");
  const d = documento();
  assert.equal(temaElegido(d, oscuroSistema), "oscuro", "sin atributo: el del sistema");
  aplicarTema("claro", d);
  assert.equal(d.documentElement.dataset.tema, "claro");
  assert.equal(temaOscuro(d, oscuroSistema), false, "Claro manda sobre el sistema");
  aplicarTema("oscuro", d);
  assert.equal(temaOscuro(d, claroSistema), true, "Oscuro manda sobre el sistema");
  aplicarTema("auto", d);
  assert.equal(d.documentElement.dataset.tema, "oscuro", "un valor raro no cambia nada");
});

test("tema: guardar y fallos del almacenamiento sin excepción", () => {
  const s = almacen();
  assert.equal(guardarTema("oscuro", s), true);
  assert.equal(s.m.get(CLAVE), "oscuro");
  assert.equal(guardarTema("auto", s), false);
  assert.equal(s.m.get(CLAVE), "oscuro");
  assert.equal(guardarTema("claro", almacen(true)), false);
});

test("tema-inicio.js: la primera vez el del sistema (y se guarda); después, siempre el guardado", () => {
  const codigo = readFileSync(new URL("../src/tema-inicio.js", import.meta.url), "utf-8");
  assert.ok(codigo.includes(`"${CLAVE}"`), "la clave es la misma que la de tema.js");
  const ejecutar = (s, sistema) => {
    const d = documento();
    runInNewContext(codigo, { localStorage: s, document: d, globalThis: { matchMedia: sistema } });
    return d.documentElement.dataset.tema;
  };
  // Guardado: manda, aunque el sistema diga otra cosa
  for (const t of ["claro", "oscuro"]) { const s = almacen(); s.setItem(CLAVE, t); assert.equal(ejecutar(s, t === "claro" ? oscuroSistema : claroSistema), t); }
  // Primera vez: el del sistema, y queda guardado
  const nuevo = almacen();
  assert.equal(ejecutar(nuevo, oscuroSistema), "oscuro");
  assert.equal(nuevo.m.get(CLAVE), "oscuro");
  assert.equal(ejecutar(nuevo, claroSistema), "oscuro", "la 2.ª vez, el guardado aunque el sistema cambie");
  // Valor raro (p. ej. de una versión antigua): como la primera vez
  const raro = almacen(); raro.setItem(CLAVE, "<b>");
  assert.equal(ejecutar(raro, claroSistema), "claro");
  assert.equal(raro.m.get(CLAVE), "claro");
  assert.equal(ejecutar(almacen(true), oscuroSistema), "oscuro", "almacenamiento bloqueado: el del sistema, sin excepción");
});
