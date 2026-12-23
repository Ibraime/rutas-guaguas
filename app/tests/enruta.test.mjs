// Pantalla del seguimiento en ruta (enruta.js) con un DOM y unos plugins de Android falsos: GPS en
// segundo plano al cambiar de guagua, fin del viaje, avisos y posiciones que llegan por 2 vías.
// La lógica pura está en seguimiento.test.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import { crearEnRuta, textoAviso, textoDesfase } from "../src/enruta.js";
import { CLAVE_REGISTRO } from "../src/registro_viaje.js";
import { elemento, ponerDom } from "./apoyo.mjs";

const FECHA = "2027-01-20", LAT = 28.1, M_LON = 111320 * Math.cos((LAT * Math.PI) / 180);
/** Longitud a `m` metros al este de -15.45. */
const lon = (m) => -15.45 + m / M_LON;
/** Milisegundos de los `t` segundos desde las 00:00 de FECHA (hora local). */
const ms = (t) => new Date(2027, 0, 20).getTime() + t * 1000;

/**
 * Ruta hacia el este: andar 0-100 m, la A de 100 a 1100 m (paradas cada 250 m y 1 min) y la B de
 * 1100 a 1600 m, 6 min después de la salida de la A.
 * @param {number} h0 salida de la A (segundos del día). La ruta acaba a h0 + 480.
 * @returns {object} como rutaMapa().
 */
function rutaDos(h0) {
  const guagua = (nombre, m0, n, h) => ({ tipo: "guagua", linea: { nombre }, salida: h, llegada: h + (n - 1) * 60, rectas: [],
    puntos: Array.from({ length: n }, (_, q) => [LAT, lon(m0 + q * 250)]),
    paradas: Array.from({ length: n }, (_, q) => ({ id: `${nombre}${q}`, nombre: `${nombre} ${q}`, lat: LAT, lon: lon(m0 + q * 250), hora: h + q * 60, vertice: q })) });
  return { origen: "o", destino: "d", tramos: [
    { tipo: "andar", segundos: 80, salida: h0 - 100, llegada: h0 - 20, puntos: [[LAT, lon(0)], [LAT, lon(100)]] },
    guagua("A", 100, 5, h0), guagua("B", 1100, 3, h0 + 360)] };
}

/** Deja que acabe lo que está en espera (promesas ya resueltas). */
const respirar = () => new Promise((ok) => { setImmediate(ok); });

/**
 * App nativa falsa con el seguimiento de rutaDos() en marcha, el reloj parado y sin GPS real.
 * @param {import("node:test").TestContext} t contexto del test (para el reloj y para limpiar al acabar).
 * @param {number} h0 salida de la primera guagua; el reloj empieza 5 min antes.
 * @returns {object} seg (crearEnRuta), boton, llamadas ("+A", "-A", ...), vivos (líneas con el GPS
 *   de fondo encendido), avisos (notificaciones), activo (llamadas a alActivo), viva (llamadas a
 *   mantenerViva), oyentes (funciones que reciben las posiciones de fondo), registro(), ir(m, t, v)
 *   (posición a m metros, a los t segundos del día), arranque (promesa que espera addWatcher) y error
 *   (el que da addWatcher al arrancar, por su función de aviso).
 */
function montar(t, h0) {
  const dom = ponerDom(), llamadas = [], vivos = new Set(), avisos = [], activo = [], viva = [], oyentes = [], x = { arranque: Promise.resolve(), error: null };
  let recibirFondo = null;
  globalThis.Capacitor = { isNativePlatform: () => true, Plugins: {
    BackgroundGeolocation: {
      addWatcher: async (o, f) => {
        const linea = o.backgroundMessage.split(" ").at(-1);
        await x.arranque;
        llamadas.push(`+${linea}`); vivos.add(linea); recibirFondo = f; oyentes.push(f);
        if (x.error) f(undefined, x.error);
        return linea;
      },
      removeWatcher: async ({ id }) => { llamadas.push(`-${id}`); vivos.delete(id); } },
    Nativo: { mantenerViva: async ({ si }) => { viva.push(si); }, aviso: async (o) => { avisos.push(o.canal); }, pedirNotificaciones: async () => ({ concedido: true }) } } };
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: ms(h0 - 300) });
  const botonEn = elemento(), seg = crearEnRuta({ ruta: rutaDos(h0), fecha: FECHA, lista: elemento("ul"), tarjetaEn: elemento(), botonEn,
    paradas: {}, cabeceras: {}, alProgreso: () => {}, alActivo: (si) => activo.push(si) });
  t.after(() => { seg.parar(); delete globalThis.Capacitor; dom.quitar(); });
  return Object.assign(x, { seg, llamadas, vivos, avisos, activo, viva, oyentes, boton: botonEn.querySelector(".seg-avisarme"),
    registro: () => JSON.parse(dom.almacen.get(CLAVE_REGISTRO)),
    ir: async (m, s, v = 10) => { seg.posicion({ lat: LAT, lon: lon(m), precision: 5, velocidad: v, ms: ms(s) }); await respirar(); },
    fondo: (m, s, v = 10) => recibirFondo({ latitude: LAT, longitude: lon(m), accuracy: 5, speed: v, time: ms(s) }) });
}

/**
 * De la parada de subida a la A hasta ir ya en la B, a 10 m/s, con una espera entre las 2.
 * @param {object} x resultado de montar().
 * @param {number} h0 salida de la A.
 */
async function hastaLaB(x, h0) {
  await x.ir(100, h0, 0);
  for (let m = 120; m <= 1100; m += 20) await x.ir(m, h0 + (m - 100) / 10);
  await x.ir(1100, h0 + 105, 0);
  for (let m = 1120; m <= 1200; m += 20) await x.ir(m, h0 + 360 + (m - 1100) / 10);
}

test("app nativa: los avisos se encienden solos al subir y, al cambiar de guagua, queda solo el GPS de la nueva", async (t) => {
  const x = montar(t, 36000);
  await hastaLaB(x, 36000);
  assert.deepEqual(x.activo, [true]);
  assert.deepEqual([...x.vivos], ["B"]);
  assert.equal(x.seg.linea(), "B");
  // Los 2 de la A, 1 vez cada uno y aunque la app esté a la vista, y el primero de la B (de 3 paradas)
  assert.deepEqual(x.avisos, ["preparate", "timbre", "preparate"]);
  // El nuevo se enciende antes de apagar el anterior, y la web no deja de mantenerse viva entre medias
  assert.deepEqual(x.llamadas, ["+A", "+B", "-A"]);
  assert.deepEqual(x.viva, [true, true]);
  x.seg.parar();
  await respirar();
  assert.deepEqual([x.llamadas.at(-1), [...x.vivos], x.viva], ["-B", [], [true, true, false]]);
});

test("app nativa: si se quitan los avisos mientras se cambia de guagua, no queda ningún GPS de fondo encendido", async (t) => {
  const x = montar(t, 36000);
  await x.ir(100, 36000, 0);
  await x.ir(120, 36002);
  let arrancado;
  x.arranque = new Promise((ok) => { arrancado = ok; });
  await hastaLaB(x, 36000);
  assert.deepEqual(x.llamadas, ["+A"]);                      // la B, aún arrancando; la A sigue
  assert.deepEqual([...x.vivos], ["A"]);
  x.boton.dispatchEvent(new Event("click"));                 // se cancela
  await respirar();
  assert.deepEqual([...x.vivos], []);
  arrancado();
  await respirar();
  assert.deepEqual([x.llamadas, [...x.vivos], x.viva.at(-1)], [["+A", "-A", "+B", "-B"], [], false]);
});

test("app nativa: cancelar y volver a encender mientras se cambia de guagua deja 1 solo GPS, el de la nueva", async (t) => {
  const x = montar(t, 36000);
  await x.ir(100, 36000, 0);
  let arrancado;
  x.arranque = new Promise((ok) => { arrancado = ok; });
  await hastaLaB(x, 36000);
  x.boton.dispatchEvent(new Event("click"));
  x.boton.dispatchEvent(new Event("click"));
  await respirar();
  arrancado();
  await respirar();
  assert.deepEqual([x.llamadas, [...x.vivos], x.viva.at(-1)], [["+A", "-A", "+B"], ["B"], true]);
});

for (const [nombre, romper] of [
  ["el plugin da error", (x) => { x.arranque = Promise.reject(new Error("x")); x.arranque.catch(() => {}); }],
  ["llega un error por el aviso", (x) => { x.error = { code: "NOT_AUTHORIZED" }; }],
]) {
  test(`app nativa: si el GPS de la guagua nueva no se enciende (${nombre}), sigue el de la anterior y se apaga al final`, async (t) => {
    const x = montar(t, 36000), avisar = console.warn;
    console.warn = () => {};
    t.after(() => { console.warn = avisar; });
    await x.ir(100, 36000, 0);
    romper(x);
    await hastaLaB(x, 36000);
    assert.deepEqual([...x.vivos], ["A"]);
    assert.ok(x.llamadas.filter((l) => l === "+B").length <= 1, x.llamadas.join());   // sin reintentar con cada posición
    // Las posiciones siguen llegando por el de la A, y los avisos de la B salen igual
    x.boton.dispatchEvent(new Event("click"));
    await respirar();
    assert.deepEqual([[...x.vivos], x.viva.at(-1), x.avisos], [[], false, ["preparate", "timbre", "preparate"]]);
  });
}

test("app nativa: con los 2 GPS encendidos a la vez, cada posición cuenta una vez", async (t) => {
  const x = montar(t, 36000);
  await hastaLaB(x, 36000);
  const antes = x.registro().fondo ?? 0;
  for (const f of x.oyentes) f({ latitude: LAT, longitude: lon(1220), accuracy: 5, speed: 10, time: ms(36372) });
  assert.equal(x.oyentes.length, 2);
  assert.equal(x.registro().fondo, antes + 1);
});

test("app nativa: si se quitan los avisos mientras arranca el GPS de fondo, se apaga y no se encienden solos otra vez", async (t) => {
  const x = montar(t, 36000);
  let arrancado;
  x.arranque = new Promise((ok) => { arrancado = ok; });
  x.boton.dispatchEvent(new Event("click"));
  await respirar();
  x.boton.dispatchEvent(new Event("click"));   // aún arrancando
  arrancado();
  await respirar();
  assert.deepEqual([x.llamadas, [...x.vivos]], [["+A", "-A"], []]);
  await hastaLaB(x, 36000);
  assert.deepEqual([x.activo, x.llamadas.length, x.avisos], [[true, false], 2, []]);
});

test("app nativa: la misma lectura por el GPS del mapa y por el de fondo cuenta una vez", async (t) => {
  const x = montar(t, 36000);
  x.boton.dispatchEvent(new Event("click"));
  await respirar();
  x.fondo(100, 36000, 0);
  await x.ir(100, 36000, 0);
  await x.ir(120, 36002);
  x.fondo(120, 36002);
  x.fondo(110, 36001);   // desordenada: tampoco
  assert.deepEqual([x.registro().fondo, x.registro().mapa], [1, 1]);
});

test("fin del viaje: con la llegada a las 23:55, al día siguiente ya no quedan ni avisos ni GPS de fondo", async (t) => {
  const h0 = 86400 - 300 - 480, x = montar(t, h0);   // la B llega a las 23:55
  await hastaLaB(x, h0);
  // A las 00:02, aún en la guagua por un retraso, y a la 1:54 (menos de 2 h tarde), sigue en marcha
  for (const s of [110, 6840]) {
    t.mock.timers.setTime(ms(86400 + s));
    t.mock.timers.tick(10000);
    await respirar();
    assert.deepEqual([x.seg.activo(), [...x.vivos]], [true, ["B"]], `a los ${s} s`);
  }
  t.mock.timers.setTime(ms(86400 + 5 * 3600));
  t.mock.timers.tick(10000);
  await respirar();
  assert.deepEqual([x.seg.activo(), [...x.vivos], x.activo], [false, [], [true, false]]);
  assert.ok(x.registro().fin);
});

test("textos de los avisos y del desfase", () => {
  assert.equal(textoAviso({ tipo: "preparate", nombre: "San Telmo" }), "Prepárate: te bajas en San Telmo");
  assert.equal(textoAviso({ tipo: "timbre", nombre: "San Telmo" }), "Toca el timbre: la próxima es San Telmo");
  assert.deepEqual([130, -130, 29, -29].map(textoDesfase), ["+2 min", "−2 min", "en hora", "en hora"]);
});
