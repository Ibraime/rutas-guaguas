// Puente con la app nativa (nativo.js): fuera de ella no hace nada; dentro, usa los plugins de
// window.Capacitor (aquí, uno falso) con la notificación fija y la forma de posición de ubicacion.js.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  abrirFichero, accionPendiente, alUsarAtajo, esNativo, guardarFichero, notificar, PATRONES, pasosVibracion, patronWeb, posicionNativa, seguirEnSegundoPlano, vibrar,
} from "../src/nativo.js";

test("fuera de la app nativa: esNativo es false y notificar no hace nada", async () => {
  delete globalThis.Capacitor;
  assert.equal(esNativo(), false);
  await notificar(1, "x");
  await assert.rejects(seguirEnSegundoPlano("11", () => {}, () => {}), /Sin seguimiento/);
});

test("posición del plugin -> forma de ubicacion.js", () => {
  assert.deepEqual(posicionNativa({ latitude: 28.1, longitude: -15.4, accuracy: 8, speed: 5, bearing: 90, time: 1000 }),
    { lat: 28.1, lon: -15.4, precision: 8, velocidad: 5, rumbo: 90, ms: 1000 });
  assert.equal(posicionNativa({ latitude: 1, longitude: 2, accuracy: 3, speed: null, bearing: null, time: 5 }).velocidad, null);
});

test("dentro: notificación fija con la línea, posiciones, errores y apagado", async () => {
  const llamadas = [];
  let cb = null;
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {
    BackgroundGeolocation: {
      addWatcher: async (o, f) => { llamadas.push(["add", o]); cb = f; return "w1"; },
      removeWatcher: async (o) => { llamadas.push(["remove", o.id]); } },
    Nativo: { aviso: async (o) => { llamadas.push(["aviso", o]); } } } };
  try {
    assert.equal(esNativo(), true);
    const pos = [], fallos = [];
    const apagar = await seguirEnSegundoPlano("11", (p) => pos.push(p), (t) => fallos.push(t));
    assert.deepEqual(llamadas[0], ["add", { backgroundTitle: "Guaguas", backgroundMessage: "Siguiendo tu viaje en la 11",
      requestPermissions: true, stale: false, distanceFilter: 0 }]);
    cb({ latitude: 28, longitude: -15, accuracy: 5, speed: 10, bearing: null, time: 7 });
    cb(undefined, { code: "NOT_AUTHORIZED", message: "x" });
    assert.deepEqual(pos, [{ lat: 28, lon: -15, precision: 5, velocidad: 10, rumbo: null, ms: 7 }]);
    assert.deepEqual(fallos, ["Sin permiso de ubicación."]);
    await apagar();
    assert.deepEqual(llamadas[1], ["remove", "w1"]);
    await notificar(1, "Toca el timbre", "timbre");
    assert.deepEqual(llamadas[2], ["aviso", { id: 1, titulo: "Guaguas", texto: "Toca el timbre", canal: "timbre" }]);
  } finally {
    delete globalThis.Capacitor;
  }
});

test("patrones de vibración: los pedidos, en la web sin la espera inicial y en Haptics por trozos", () => {
  assert.deepEqual(PATRONES.preparate, [0, 200, 150, 200]);
  assert.deepEqual(PATRONES.timbre, [0, 700, 250, 700, 250, 700, 800, 700, 250, 700, 250, 700]);
  // navigator.vibrate empieza vibrando: [0, 200, ...] vibraría 0 ms y pararía 200
  assert.deepEqual(patronWeb(PATRONES.preparate), [200, 150, 200]);
  assert.deepEqual(patronWeb([100, 50]), [0, 100, 50]);
  assert.deepEqual(pasosVibracion(PATRONES.preparate), [{ en: 0, ms: 200 }, { en: 350, ms: 200 }]);
  const t = pasosVibracion(PATRONES.timbre);
  assert.equal(t.length, 6);
  assert.deepEqual(t[3], { en: 3400, ms: 700 });   // tras la pausa larga de 800 ms
});

test("vibrar: en la web con navigator.vibrate; en la app nativa con Haptics, por trozos", async () => {
  const antes = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const web = [];
  Object.defineProperty(globalThis, "navigator", { value: { vibrate: (p) => web.push(p) }, configurable: true });
  const haptics = [];
  try {
    delete globalThis.Capacitor;
    vibrar(PATRONES.timbre);
    assert.deepEqual(web, [patronWeb(PATRONES.timbre)]);
    globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { Haptics: { vibrate: async (o) => { haptics.push(o.duration); } } } };
    vibrar(PATRONES.preparate);
    await new Promise((r) => setTimeout(r, 450));
    assert.deepEqual(haptics, [200, 200]);
    assert.equal(web.length, 1);
  } finally {
    delete globalThis.Capacitor;
    if (antes) Object.defineProperty(globalThis, "navigator", antes);
  }
});

test("guardar y abrir ficheros (copia de los favoritos) con el plugin propio", async () => {
  const llamadas = [];
  let respuesta = null;
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { Nativo: {
    guardarFichero: async (o) => { llamadas.push(["guardar", o]); return respuesta; },
    abrirFichero: async () => { llamadas.push(["abrir"]); return respuesta; } } } };
  try {
    respuesta = { guardado: true };
    assert.equal(await guardarFichero("copia.json", "{}"), true);
    assert.deepEqual(llamadas[0], ["guardar", { nombre: "copia.json", texto: "{}", tipo: "application/json" }]);
    respuesta = { guardado: false }; // cancelado
    assert.equal(await guardarFichero("copia.json", "{}"), false);
    respuesta = { abierto: true, texto: "hola" };
    assert.equal(await abrirFichero(), "hola");
    respuesta = { abierto: false };
    assert.equal(await abrirFichero(), null);
    // Si el plugin falla, el error llega a quien llama (para enseñarlo)
    globalThis.Capacitor.Plugins.Nativo.abrirFichero = async () => { throw new Error("demasiado grande"); };
    await assert.rejects(abrirFichero(), /demasiado grande/);
  } finally {
    delete globalThis.Capacitor;
  }
});

test("atajo «Ir a casa»: la acción se atiende una vez y llega también con la app abierta", async () => {
  delete globalThis.Capacitor;
  assert.equal(await accionPendiente(), null);
  alUsarAtajo(() => assert.fail("fuera de la app nativa no hay atajos"));
  let pendiente = "casa", oyente = null;
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { Nativo: {
    accionPendiente: async () => { const a = pendiente; pendiente = null; return a ? { accion: a } : {}; },
    addListener: (nombre, cb) => { if (nombre === "accion") oyente = cb; } } } };
  try {
    assert.equal(await accionPendiente(), "casa");
    assert.equal(await accionPendiente(), null);
    let avisos = 0;
    alUsarAtajo(() => { avisos++; });
    oyente({});
    assert.equal(avisos, 1);
  } finally {
    delete globalThis.Capacitor;
  }
});

