// Demostración del seguimiento (demo.js): fechas, posiciones inventadas sobre una ruta inventada
// (pasan por cada parada a su hora y el seguimiento las entiende como un viaje real) y su fuente.

import assert from "node:assert/strict";
import test from "node:test";

import { DEMO, crearFuenteDemo, fechasDemo, posicionesDemo } from "../src/demo.js";
import { avanzar, estadoInicial, prepararRuta, segundosDelDia, vistaSeguimiento } from "../src/seguimiento.js";

const LAT = 28.1, M_LON = 111320 * Math.cos((LAT * Math.PI) / 180);
/** Longitud a `m` metros al este de -15.45. */
const lon = (m) => -15.45 + m / M_LON;

/**
 * Ruta inventada de una guagua: 5 paradas cada 250 m hacia el este, una por minuto desde las 10:00.
 * @returns {object} con la forma de rutaMapa().
 */
function rutaInventada() {
  const puntos = [], paradas = [];
  for (let i = 0; i <= 16; i++) puntos.push([LAT, lon(i * 62.5)]);
  for (let q = 0; q < 5; q++) paradas.push({ id: `P${q}`, nombre: `Parada ${q}`, lat: LAT, lon: lon(q * 250), hora: 36000 + q * 60, vertice: q * 4 });
  return { tramos: [{ tipo: "guagua", linea: { nombre: "A" }, salida: 36000, llegada: 36240, puntos, paradas, rectas: [] }], origen: "o", destino: "d" };
}

/** Metros al este de -15.45 de una posición. */
const este = (p) => Math.round((p.lon + 15.45) * M_LON);

test("fechas de la demostración: de lunes a viernes, dentro de los datos", () => {
  const rango = { desde: "2026-12-01", hasta: "2026-12-20" };
  // Sábado 05/12: desde el lunes 07; como mucho 10, sin pasarse del rango (hasta el viernes 18)
  assert.deepEqual(fechasDemo("2026-12-05", rango), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
    "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
  assert.deepEqual(fechasDemo("2026-12-17", rango), ["2026-12-17", "2026-12-18"]);
  // Antes del rango, desde su primer día; después, las últimas hacia atrás
  assert.equal(fechasDemo("2026-11-01", rango)[0], "2026-12-01");
  assert.deepEqual(fechasDemo("2027-03-01", rango).slice(0, 3), ["2026-12-18", "2026-12-17", "2026-12-16"]);
});

test("posiciones inventadas: espera, cada parada a su hora, a unos 25 km/h (o sin esperar) entre paradas y parada al llegar", () => {
  const pos = posicionesDemo(rutaInventada(), "2026-12-04");
  const t = pos.map((p) => segundosDelDia("2026-12-04", p.ms));
  // Una por segundo, desde 60 s antes de la salida hasta 15 s después de la llegada
  assert.equal(t[0], 36000 - DEMO.antes_s);
  assert.equal(t.at(-1), 36240 + DEMO.parado_s);
  assert.ok(t.every((x, i) => i === 0 || x - t[i - 1] === 1));
  // Esperando en la parada de subida, quieta
  assert.ok(pos.slice(0, DEMO.antes_s).every((p) => este(p) === 0 && p.velocidad === 0));
  // En cada parada a su hora
  for (let q = 0; q < 5; q++) assert.equal(este(pos[t.indexOf(36000 + q * 60)]), q * 250, `parada ${q}`);
  // Moviéndose, a 250 m / 36 s (6,9 m/s: unos 25 km/h); sin moverse, a 0. Desde la parada de
  // subida, la antepenúltima y la penúltima (0, 2 y 3), sin esperar: 250 m en todo el minuto
  const vel = (q) => pos.filter((p) => p.velocidad > 0 && t[pos.indexOf(p)] >= 36000 + q * 60 && t[pos.indexOf(p)] < 36060 + q * 60);
  for (const q of [0, 2, 3]) assert.ok(vel(q).length === 60 && vel(q).every((p) => Math.abs(p.velocidad - 250 / 60) < 0.01), `tramo ${q}`);
  assert.ok(vel(1).length === 36 && vel(1).every((p) => Math.abs(p.velocidad - 250 / 36) < 0.01), "tramo 1");
  // Al final, en el destino y quieta (así el seguimiento ve la llegada)
  assert.ok(pos.slice(-DEMO.parado_s).every((p) => este(p) === 1000 && p.velocidad === 0));
});

test("el seguimiento las entiende como un viaje: subida, los 2 avisos y llegada", () => {
  const ruta = rutaInventada(), geo = prepararRuta(ruta);
  let e = estadoInicial();
  const avisos = [];
  for (const p of posicionesDemo(ruta, "2026-12-04")) {
    const r = avanzar(geo, e, { ...p, t: segundosDelDia("2026-12-04", p.ms) });
    e = r.estado;
    avisos.push(...r.avisos.map((a) => a.tipo));
  }
  const v = vistaSeguimiento(geo, e);
  assert.equal(v.fase, "llegado");
  assert.deepEqual(avisos, ["preparate", "timbre"]);
  for (let q = 0; q < 5; q++) assert.ok(v.paradas[`0:${q}`].pasada, `parada ${q} pasada`);
});

test("fuente de la demostración: entrega las posiciones en orden, a su ritmo, y se para", async () => {
  const pos = [0, 1, 2, 3].map((s) => ({ lat: LAT, lon: lon(s), precision: 5, velocidad: 0, rumbo: null, ms: 1000 * s }));
  const f = crearFuenteDemo(pos, "2026-12-04", 100); // 1 s del trayecto = 10 ms
  assert.equal(f.demo, true);
  assert.equal(f.fecha, "2026-12-04");
  f.aFecha("2027-01-01"); // la fecha ya es la de la consulta: no cambia
  assert.equal(f.fecha, "2026-12-04");
  const recibidas = [];
  const parar = f.seguir((p) => recibidas.push(p.ms));
  await new Promise((r) => setTimeout(r, 15));
  parar();
  const n = recibidas.length;
  assert.ok(n >= 1 && n < 4, `se para antes del final (${n})`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(recibidas.length, n);
  // Al volver a seguir, continúa donde iba
  f.seguir((p) => recibidas.push(p.ms));
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(recibidas, [0, 1000, 2000, 3000]);
});
