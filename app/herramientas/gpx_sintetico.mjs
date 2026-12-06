// Genera app/tests/datos/l49_auditorio_santa_catalina.gpx: un trayecto INVENTADO (no grabado) para
// el modo de simulación del GPS (?simular=) y para probar_seguimiento.mjs. Son las posiciones de la
// demostración (demo.js: la 49 del Auditorio al Intercambiador Santa Catalina, viernes 04/12/2026)
// con 2 cambios para que se parezca a un viaje real:
// - la guagua va 2 min adelantada respecto al horario (para ver el desfase "−2");
// - la grabación acaba a unos 100 m del destino, sin llegar (para ver la "llegada sin señal").
// Las horas van en UTC, que en invierno es la hora de Canarias (como lee simulacion.js).
//
// Uso (desde la raíz del proyecto, con datos/app ya exportado): node app/herramientas/gpx_sintetico.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { DEMO, posicionesDemo } from "../src/demo.js";
import { crearRed } from "../src/paquete.js";
import * as P from "../src/planificador.js";
import { crearTrazos, rutaMapa } from "../src/trazos.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const APP = join(RAIZ, "datos", "app");
const SALIDA = join(RAIZ, "app", "tests", "datos", "l49_auditorio_santa_catalina.gpx");
const FECHA = "2026-12-04";
const ADELANTO_S = 120;   // la guagua va 2 min antes de su hora
const CORTE_M = 100;      // la grabación acaba a esta distancia del destino

/**
 * Lee un JSON del paquete de la app.
 * @param {string} f nombre del fichero en datos/app.
 * @returns {object}
 */
const json = (f) => JSON.parse(readFileSync(join(APP, f), "utf-8"));

/**
 * Lee un binario del paquete de la app como ArrayBuffer.
 * @param {string} f nombre del fichero en datos/app.
 * @returns {ArrayBuffer}
 */
const bin = (f) => { const b = readFileSync(join(APP, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

/**
 * Distancia aproximada en metros entre 2 puntos (equirrectangular: tramos cortos).
 * @param {number} la1 latitud del primero.
 * @param {number} lo1 longitud del primero.
 * @param {number} la2 latitud del segundo.
 * @param {number} lo2 longitud del segundo.
 * @returns {number}
 */
function metros(la1, lo1, la2, lo2) {
  const rad = Math.PI / 180, x = (lo2 - lo1) * rad * Math.cos(((la1 + la2) / 2) * rad), y = (la2 - la1) * rad;
  return Math.hypot(x, y) * 6371000;
}

const red = crearRed(json("red.json"), bin("red.bin"));
const tz = crearTrazos(json("trazos.json"), bin("trazos.bin"), red);
const ix = (id) => red.stop_ids.indexOf(id);
const plan = P.planificar(red, P.lugarDeParadas(red, [ix(DEMO.origen)], "o"), P.lugarDeParadas(red, [ix(DEMO.destino)], "d"),
  FECHA, DEMO.hora, P.parametrosDe(red.manifiesto.parametros), P.opciones({}));
const ruta = plan.itinerarios.map((_, i) => rutaMapa(tz, red, plan, i))
  .find((r) => r.tramos.length === 1 && r.tramos[0].tipo === "guagua" && r.tramos[0].linea.nombre === DEMO.linea);
if (!ruta) throw new Error(`No sale la ${DEMO.linea} directa el ${FECHA}`);

// Posiciones de la demostración, adelantadas, hasta quedar a CORTE_M del destino
const destino = ruta.tramos[0].paradas.at(-1);
const pos = [];
for (const p of posicionesDemo(ruta, FECHA)) {
  if (metros(p.lat, p.lon, destino.lat, destino.lon) < CORTE_M) break;
  pos.push({ ...p, ms: p.ms - ADELANTO_S * 1000 });
}

/**
 * Hora local de la posición escrita como UTC (formato ISO sin milisegundos).
 * @param {number} ms instante en milisegundos (hora local del PC).
 * @returns {string}
 */
function horaGpx(ms) {
  const d = new Date(ms), dos = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}T${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}Z`;
}

const lineas = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  `<!-- Trayecto INVENTADO (no es una grabación): línea ${DEMO.linea}, ${FECHA}, generado con app/herramientas/gpx_sintetico.mjs a partir de la demostración, ${ADELANTO_S / 60} min adelantado y cortado a ${CORTE_M} m del destino. -->`,
  '<gpx version="1.0" creator="rutas_guaguas (sintetico)" xmlns="http://www.topografix.com/GPX/1/0">',
  "<trk><trkseg>",
  ...pos.map((p) => `<trkpt lat="${p.lat.toFixed(8)}" lon="${p.lon.toFixed(8)}"><time>${horaGpx(p.ms)}</time><speed>${p.velocidad.toFixed(3)}</speed></trkpt>`),
  "</trkseg></trk>",
  "</gpx>",
  "",
];
writeFileSync(SALIDA, lineas.join("\n"), "utf-8");
console.log(`${pos.length} posiciones en ${SALIDA}`);
