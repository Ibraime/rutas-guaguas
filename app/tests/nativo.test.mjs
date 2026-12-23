// Puente con la app nativa (nativo.js): fuera de ella no hace nada; dentro, usa los plugins de
// window.Capacitor (aquí, uno falso) con la notificación fija y la forma de posición de ubicacion.js.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MAX_FICHERO } from "../src/favoritos.js";
import {
  abrirFichero, accionPendiente, alUsarAtajo, esNativo, guardarFichero, notificar, PATRONES, pasosVibracion, patronWeb, posicionNativa, seguirEnSegundoPlano, textoCanal, vibrar,
} from "../src/nativo.js";

const MAIN = "../../android_app/android/app/src/main/";
const JAVA = new URL(`${MAIN}java/local/rutasguaguas/Nativo.java`, import.meta.url);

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

test("2 GPS de fondo a la vez (cambio de guagua): la web se mantiene viva hasta apagar el último, y apagar 2 veces no hace nada", async () => {
  const llamadas = [];
  let n = 0;
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {
    BackgroundGeolocation: { addWatcher: async () => `w${++n}`, removeWatcher: async (o) => { llamadas.push(o.id); } },
    Nativo: { mantenerViva: async (o) => { llamadas.push(o.si); } } } };
  try {
    const a = await seguirEnSegundoPlano("22", () => {}, () => {}), b = await seguirEnSegundoPlano("41", () => {}, () => {});
    await a();
    assert.deepEqual(llamadas, [true, true, "w1"]);
    await a();
    assert.deepEqual(llamadas, [true, true, "w1"]);
    await b();
    assert.deepEqual(llamadas, [true, true, "w1", false, "w2"]);
  } finally {
    delete globalThis.Capacitor;
  }
});

test("patrones de vibración: los pedidos, en la web sin la espera inicial y en Haptics por trozos", () => {
  assert.deepEqual(PATRONES.preparate, [0, 500, 250, 500, 250, 500]);
  assert.deepEqual(PATRONES.timbre, [0, 700, 250, 700, 250, 700, 800, 700, 250, 700, 250, 700]);
  // navigator.vibrate empieza vibrando: [0, 200, ...] vibraría 0 ms y pararía 200
  assert.deepEqual(patronWeb(PATRONES.preparate), [500, 250, 500, 250, 500]);
  assert.deepEqual(patronWeb([100, 50]), [0, 100, 50]);
  assert.deepEqual(pasosVibracion(PATRONES.preparate), [{ en: 0, ms: 500 }, { en: 750, ms: 500 }, { en: 1500, ms: 500 }]);
  const t = pasosVibracion(PATRONES.timbre);
  assert.equal(t.length, 6);
  assert.deepEqual(t[3], { en: 3400, ms: 700 });   // tras la pausa larga de 800 ms
});

test("los canales de Nativo.java tienen los mismos patrones", () => {
  const java = readFileSync(JAVA, "utf8");
  const patron = (nombre) => JSON.parse(`[${java.match(new RegExp(`long\\[\\] ${nombre} = \\{([^}]*)\\}`))[1]}]`);
  assert.deepEqual(patron("VIBRACION_PREPARATE"), PATRONES.preparate);
  assert.deepEqual(patron("VIBRACION_TIMBRE"), PATRONES.timbre);
  assert.match(java, /CANAL_PREPARATE = "aviso_preparate_v\d+"/);
  assert.match(java, /CANAL_TIMBRE = "aviso_timbre_v\d+"/);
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
    await new Promise((r) => setTimeout(r, 1600));
    assert.deepEqual(haptics, [500, 500, 500]);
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

test("Nativo.java corta los ficheros abiertos en el mismo máximo que importar()", () => {
  const java = readFileSync(JAVA, "utf8");
  assert.equal(Number(java.match(/static final int MAX_FICHERO = (\d+);/)[1]), MAX_FICHERO);
  for (const m of ["guardarFichero", "alGuardarFichero", "abrirFichero", "alAbrirFichero"]) assert.match(java, new RegExp(`void ${m}\\(`), m);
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

test("el atajo de atajos.xml abre MainActivity con la acción que lee Nativo.java", () => {
  const java = readFileSync(JAVA, "utf8");
  const xml = readFileSync(new URL(`${MAIN}res/xml/atajos.xml`, import.meta.url), "utf8");
  const manifiesto = readFileSync(new URL(`${MAIN}AndroidManifest.xml`, import.meta.url), "utf8");
  const accion = java.match(/ACCION_CASA = "([^"]+)"/)[1];
  assert.match(xml, new RegExp(`android:action="${accion.replaceAll(".", "\\.")}"`));
  assert.match(xml, /android:targetClass="local\.rutasguaguas\.MainActivity"/);
  assert.match(manifiesto, /android:name="android\.app\.shortcuts"\s+android:resource="@xml\/atajos"/);
  for (const m of ["accionPendiente", "handleOnNewIntent"]) assert.match(java, new RegExp(`void ${m}\\(`), m);
});

test("estado de los canales en texto", () => {
  assert.equal(textoCanal(4), "bien (suena, vibra y sale encima)");
  assert.equal(textoCanal(3), "suena, pero no sale encima");
  assert.equal(textoCanal(2), "sin sonido");
  assert.equal(textoCanal(0), "desactivado");
  assert.equal(textoCanal(-1), "sin crear");
  assert.equal(textoCanal(undefined), "sin crear");
});

test("Nativo.java tiene avisoDePrueba y el aviso de bajada visible con el móvil bloqueado", () => {
  const java = readFileSync(JAVA, "utf8");
  assert.match(java, /public void avisoDePrueba\(PluginCall call\)/);
  assert.match(java, /VISIBILITY_PUBLIC/);
});
