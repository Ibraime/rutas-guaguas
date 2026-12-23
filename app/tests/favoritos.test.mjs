// Sitios favoritos en localStorage (favoritos.js): migración de la casa antigua y del esquema v1,
// guardar, ordenar, casa única, sugerencias del buscador, exportar e importar (también ficheros
// maliciosos), datos corruptos y fallos del almacenamiento. Con paradas inventadas.

import assert from "node:assert/strict";
import { test } from "node:test";

import { CLAVE as CLAVE_CASA } from "../src/casa.js";
import {
  CLAVE, MAX_FAVORITOS, VERSION, anadir, casaDe, exportar, favoritoDeLugar, guardarFavoritos, importar, leerFavoritos,
  marcarCasa, mover, sugerirFavoritos, tieneClavePeligrosa,
} from "../src/favoritos.js";

/** Almacenamiento en memoria con la interfaz de localStorage. */
class Memoria {
  constructor() { this.d = new Map(); }
  getItem(k) { return this.d.has(k) ? this.d.get(k) : null; }
  setItem(k, v) { this.d.set(k, String(v)); }
  removeItem(k) { this.d.delete(k); }
}

/** Almacenamiento lleno: lee bien pero no deja escribir. */
class Lleno extends Memoria {
  setItem() { throw new Error("QuotaExceededError"); }
}

/** Almacenamiento que falla siempre (como localStorage bloqueado). */
class Bloqueado {
  getItem() { throw new Error("SecurityError"); }
  setItem() { throw new Error("SecurityError"); }
  removeItem() { throw new Error("SecurityError"); }
}

const CASA_VIEJA = { ids: ["X:1", "X:2"], nombre: "Parada de prueba" };
const PARADA = { tipo: "lugar", nombre: "Trabajo", lugar: { nombre: "Calle Inventada, 3", ids: ["X:7"] } };
const SITIO = { tipo: "lugar", nombre: "Hospital", lugar: { nombre: "Hospital de Prueba", punto: [28.1, -15.4] } };
const OTRA = { tipo: "lugar", nombre: "Gimnasio", lugar: { nombre: "Avenida Inventada", ids: ["X:8", "X:9"] } };
const BUSQUEDA_V1 = { tipo: "busqueda", nombre: "Al trabajo", origen: { nombre: "Parada de prueba", ids: ["X:1"] },
  destino: { nombre: "Calle Inventada, 3", ids: ["X:7"] }, opciones: { orden: "andar" } };

/**
 * Fichero de exportación hecho a mano.
 * @param {any[]} favoritos lo que va dentro.
 * @param {object} [extra] campos de más o que sustituyen a los normales.
 * @returns {string}
 */
const fichero = (favoritos, extra = {}) => JSON.stringify({ app: "guaguas", tipo: "favoritos", version: VERSION, favoritos, ...extra });

test("migración: la casa de la fase 4 pasa sola a favorito marcado como casa", () => {
  const s = new Memoria();
  s.setItem(CLAVE_CASA, JSON.stringify(CASA_VIEJA));
  const fs = leerFavoritos(s);
  assert.deepEqual(fs, [{ tipo: "lugar", nombre: CASA_VIEJA.nombre, lugar: { nombre: CASA_VIEJA.nombre, ids: CASA_VIEJA.ids }, casa: true }]);
  // Queda guardada con la versión del esquema y la clave antigua se borra; leer otra vez da lo mismo
  assert.equal(JSON.parse(s.getItem(CLAVE)).version, VERSION);
  assert.equal(s.getItem(CLAVE_CASA), null);
  assert.deepEqual(leerFavoritos(s), fs);
  assert.deepEqual(casaDe(fs).lugar.ids, ["X:1", "X:2"]);
});

test("migración sin poder escribir: la casa no se pierde", () => {
  const s = new Lleno();
  s.d.set(CLAVE_CASA, JSON.stringify(CASA_VIEJA));
  assert.equal(casaDe(leerFavoritos(s)).nombre, CASA_VIEJA.nombre);
  assert.ok(s.getItem(CLAVE_CASA)); // sigue donde estaba
});

test("migración del esquema v1 (con búsquedas) al v2 (solo sitios)", () => {
  assert.equal(VERSION, 2);
  const s = new Memoria();
  s.setItem(CLAVE, JSON.stringify({ version: 1, favoritos: [PARADA, BUSQUEDA_V1, { ...SITIO, casa: true }] }));
  const fs = leerFavoritos(s);
  assert.deepEqual(fs.map((f) => f.nombre), ["Trabajo", "Hospital"]); // la búsqueda se descarta
  assert.equal(casaDe(fs).nombre, "Hospital");                       // la casa se conserva
  const guardado = JSON.parse(s.getItem(CLAVE));
  assert.equal(guardado.version, 2);                                  // se vuelve a guardar migrado
  assert.equal(guardado.favoritos.length, 2);
});

test("sin casa ni favoritos: lista vacía; con favoritos ya guardados no se vuelve a migrar la casa", () => {
  const s = new Memoria();
  assert.deepEqual(leerFavoritos(s), []);
  assert.equal(guardarFavoritos([], s), true);
  s.setItem(CLAVE_CASA, JSON.stringify(CASA_VIEJA));
  assert.deepEqual(leerFavoritos(s), []);
});

test("añadir paradas y sitios; sin repetidos; las búsquedas ya no se guardan", () => {
  let fs = [];
  for (const f of [PARADA, SITIO]) {
    const r = anadir(fs, f);
    assert.equal(r.ok, true);
    fs = r.lista;
  }
  assert.equal(anadir(fs, { ...PARADA, nombre: "Otro nombre" }).motivo, "ya está guardado");
  assert.equal(anadir(fs, BUSQUEDA_V1).ok, false);
  assert.equal(anadir(fs, { tipo: "lugar", nombre: "x", lugar: { nombre: "x", punto: [999, 0] } }).ok, false);
  const s = new Memoria();
  assert.equal(guardarFavoritos(fs, s), true);
  assert.deepEqual(leerFavoritos(s), fs);
  assert.ok(!s.getItem(CLAVE).includes("paradas")); // solo stop_id y coordenadas
  assert.equal(favoritoDeLugar(fs, { nombre: "?", ids: ["X:7"], paradas: [3] }).nombre, "Trabajo");
  assert.equal(favoritoDeLugar(fs, { nombre: "?", punto: [28.1, -15.4] }).nombre, "Hospital");
  assert.equal(favoritoDeLugar(fs, { nombre: "?", ids: ["X:9"] }), undefined);
});

test("casa única, reordenar", () => {
  let fs = [PARADA, SITIO, OTRA];
  fs = marcarCasa(fs, 1);
  assert.equal(casaDe(fs).nombre, "Hospital");
  fs = marcarCasa(fs, 0);
  assert.equal(fs.filter((f) => f.casa).length, 1);
  assert.equal(marcarCasa(fs, -1).filter((f) => f.casa).length, 0);
  assert.deepEqual(mover(fs, 0, 1).map((f) => f.nombre), ["Hospital", "Trabajo", "Gimnasio"]);
  assert.equal(mover(fs, 0, -1), fs);
  const s = new Memoria();
  s.setItem(CLAVE, JSON.stringify({ version: 2, favoritos: [{ ...PARADA, casa: true }, { ...SITIO, casa: true }] }));
  assert.equal(leerFavoritos(s).filter((f) => f.casa).length, 1);
});

test("sugerencias: campo vacío, los 5 primeros en el orden de la pantalla (la casa cuenta)", () => {
  const muchos = Array.from({ length: 7 }, (_, k) => ({ tipo: "lugar", nombre: `Sitio ${k}`, lugar: { nombre: `Parada ${k}`, ids: [`X:${k}`] } }));
  const fs = marcarCasa(muchos, 2);
  assert.deepEqual(sugerirFavoritos(fs, "").map((f) => f.nombre), ["Sitio 0", "Sitio 1", "Sitio 2", "Sitio 3", "Sitio 4"]);
  assert.equal(sugerirFavoritos(fs, "   ").length, 5);
  // La casa ya elegida no sale
  assert.deepEqual(sugerirFavoritos(fs, "", (f) => f.casa).map((f) => f.nombre), ["Sitio 0", "Sitio 1", "Sitio 3", "Sitio 4", "Sitio 5"]);
});

test("sugerencias: con texto, solo los que coinciden (nombre de favorito u original, sin tildes, parcial)", () => {
  const fs = [PARADA, SITIO, OTRA, { tipo: "lugar", nombre: "Casa de mamá", lugar: { nombre: "Plaza Ángel", ids: ["X:3"] } }];
  assert.deepEqual(sugerirFavoritos(fs, "trab").map((f) => f.nombre), ["Trabajo"]);           // nombre del favorito
  assert.deepEqual(sugerirFavoritos(fs, "inventada").map((f) => f.nombre), ["Trabajo", "Gimnasio"]); // nombre original
  assert.deepEqual(sugerirFavoritos(fs, "MAMA").map((f) => f.nombre), ["Casa de mamá"]);    // sin tildes ni mayúsculas
  assert.deepEqual(sugerirFavoritos(fs, "angel").map((f) => f.nombre), ["Casa de mamá"]);
  assert.deepEqual(sugerirFavoritos(marcarCasa(fs, 0), "trab", (f) => f.casa), []);         // la casa ya elegida, no
});

test("sugerencias: con texto que no coincide con ninguno, ninguna", () => {
  assert.deepEqual(sugerirFavoritos([PARADA, SITIO, OTRA], "aeropuerto"), []);
});

test("datos corruptos y almacenamiento bloqueado", () => {
  const s = new Memoria();
  s.setItem(CLAVE, "{no es json");
  assert.deepEqual(leerFavoritos(s), []);
  s.setItem(CLAVE, JSON.stringify({ version: 2, favoritos: [PARADA, { tipo: "raro" }, { ...SITIO, nombre: "" }] }));
  assert.deepEqual(leerFavoritos(s).map((f) => f.nombre), ["Trabajo"]);
  assert.deepEqual(leerFavoritos(new Bloqueado()), []);
  assert.equal(guardarFavoritos([PARADA], new Bloqueado()), false);
  assert.equal(guardarFavoritos([PARADA], null), false);
});

test("exportar e importar: se juntan sin repetir; casa del fichero solo si aquí no hay", () => {
  const texto = exportar(marcarCasa([PARADA, SITIO], 0), "2026-12-03");
  const v = JSON.parse(texto);
  assert.equal(v.app, "guaguas");
  assert.equal(v.version, VERSION);
  // En un móvil sin casa: entran los 2 y la casa del fichero
  const r = importar([], texto);
  assert.equal(r.anadidos, 2);
  assert.equal(casaDe(r.lista).nombre, "Trabajo");
  // En uno que ya tiene el sitio y otra casa: entra 1, la casa de aquí se queda
  const aqui = marcarCasa([{ tipo: "lugar", nombre: "Mi casa", lugar: { nombre: "Otra", ids: ["X:99"] } }, SITIO], 0);
  const r2 = importar(aqui, texto);
  assert.deepEqual([r2.anadidos, r2.repetidos, r2.invalidos], [1, 1, 0]);
  assert.equal(casaDe(r2.lista).nombre, "Mi casa");
  assert.equal(r2.lista.filter((f) => f.casa).length, 1);
  // Fichero de la versión 1 con una búsqueda: se omite
  const r3 = importar([], fichero([PARADA, BUSQUEDA_V1], { version: 1 }));
  assert.deepEqual([r3.anadidos, r3.omitidos, r3.invalidos], [1, 1, 0]);
  // Ficheros que no son una copia de favoritos
  assert.throws(() => importar([], "hola"), /JSON/);
  assert.throws(() => importar([], JSON.stringify({ favoritos: [] })), /copia de favoritos/);
  assert.throws(() => importar([], JSON.stringify([1, 2])), /copia de favoritos/);
  assert.throws(() => importar([], fichero([], { version: "2" })), /copia de favoritos/);
  assert.throws(() => importar([], fichero([], { version: 99 })), /más nueva/);
});

test("importar un fichero malicioso: HTML, __proto__, tipos incorrectos, campos desconocidos y tamaño", () => {
  const html = { tipo: "lugar", nombre: "<img src=x onerror=alert(1)>", lugar: { nombre: "<script>alert(1)</script>", ids: ["X:5"] } };
  const proto = JSON.parse(`{"tipo":"lugar","nombre":"P","lugar":{"nombre":"P","ids":["X:6"],"__proto__":{"admin":true}}}`);
  const ctor = JSON.parse(`{"tipo":"lugar","nombre":"C","constructor":{"prototype":{"x":1}},"lugar":{"nombre":"C","ids":["X:7"]}}`);
  const malos = [
    { tipo: "lugar", nombre: 5, lugar: { nombre: "a", ids: ["X:1"] } },              // nombre no es texto
    { tipo: "lugar", nombre: "a", lugar: { nombre: "a", ids: "X:1" } },              // ids no es lista
    { tipo: "lugar", nombre: "a", lugar: { nombre: "a", ids: [1] } },                // id no es texto
    { tipo: "lugar", nombre: "a", lugar: { nombre: "a", punto: ["28", "-15"] } },    // coordenadas como texto
    { tipo: "lugar", nombre: "a", lugar: { nombre: "a", punto: [28, -15], ids: ["X:1"] } },
    { tipo: "lugar", nombre: "a", casa: "sí", lugar: { nombre: "a", ids: ["X:1"] } },
    { tipo: "lugar", nombre: "x".repeat(201), lugar: { nombre: "a", ids: ["X:1"] } },
    null, 7, "texto", [],
  ];
  assert.equal(tieneClavePeligrosa(proto), true);
  assert.equal(tieneClavePeligrosa(ctor), true);
  const conExtra = { ...SITIO, rol: "admin", lugar: { ...SITIO.lugar, html: "<b>" } };
  const r = importar([], fichero([html, proto, ctor, conExtra, ...malos]));
  assert.deepEqual([r.anadidos, r.invalidos], [2, 2 + malos.length]);
  // El HTML se guarda como texto tal cual (la app lo pinta con textContent, nunca como HTML)
  assert.equal(r.lista[0].nombre, html.nombre);
  // Campos desconocidos fuera
  assert.deepEqual(r.lista[1], SITIO);
  // Nada ha tocado los prototipos
  assert.equal({}.admin, undefined);
  assert.equal(Object.prototype.x, undefined);
  // __proto__ en la raíz del fichero: se rechaza el fichero entero
  assert.throws(() => importar([], `{"app":"guaguas","tipo":"favoritos","version":2,"favoritos":[],"__proto__":{"a":1}}`), /copia de favoritos|peligros/);
  // Archivo enorme: se rechaza sin parsearlo
  assert.throws(() => importar([], fichero([PARADA], { relleno: "x".repeat(1_000_001) })), /demasiado grande/);
  // Como mucho 500 favoritos en total
  const n = Array.from({ length: MAX_FAVORITOS + 3 }, (_, k) => ({ tipo: "lugar", nombre: `S${k}`, lugar: { nombre: `S${k}`, ids: [`X:${k}`] } }));
  const r4 = importar([], fichero(n));
  assert.deepEqual([r4.lista.length, r4.sobran], [MAX_FAVORITOS, 3]);
});

test("importar: la casa del fichero se marca aunque ese sitio ya estuviera guardado, si aquí no hay casa", () => {
  const texto = exportar(marcarCasa([PARADA, SITIO], 0), "2026-12-03");
  const r = importar([SITIO, PARADA], texto);
  assert.deepEqual([r.anadidos, r.repetidos, r.lista.length], [0, 2, 2]);
  assert.equal(casaDe(r.lista)?.nombre, "Trabajo");
  assert.equal(r.casa, "Trabajo");   // con esto sabe app.js que hay que guardar aunque no haya nuevos
  // Con casa en el móvil se queda la suya, y no hay nada que guardar
  const r2 = importar(marcarCasa([SITIO, PARADA], 0), texto);
  assert.deepEqual([casaDe(r2.lista)?.nombre, r2.casa, r2.anadidos], [SITIO.nombre, "", 0]);
  // Sin casa en el fichero, tampoco
  assert.equal(importar([SITIO], exportar([SITIO], "2026-12-03")).casa, "");
});
