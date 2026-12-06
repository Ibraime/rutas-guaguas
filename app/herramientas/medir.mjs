// Mide el rendimiento del router en Node con el paquete real (datos/app):
// carga desde red.bin.gz y todas las consultas de los casos de referencia reales.
// Uso (desde la raíz del proyecto): node app/herramientas/medir.mjs [repeticiones]

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { atender, cargar } from "../src/servicio.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const APP = join(RAIZ, "datos", "app");
const REPETICIONES = Number(process.argv[2] ?? 5);

/**
 * Percentil de una lista de números.
 * @param {number[]} v valores.
 * @param {number} q percentil (0-1).
 * @returns {number}
 */
function percentil(v, q) {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

const t0 = performance.now();
const info = await cargar(JSON.parse(readFileSync(join(APP, "red.json"), "utf-8")), readFileSync(join(APP, "red.bin.gz")));
console.log(`Carga total ${(performance.now() - t0).toFixed(0)} ms (descomprimir ${info.ms.descomprimir.toFixed(0)}, ` +
  `SHA-256 ${info.ms.sha256.toFixed(0)}, crear red ${info.ms.crear_red.toFixed(0)})`);

const casos = JSON.parse(readFileSync(join(APP, "referencia", "casos_reales.json"), "utf-8")).casos
  .filter((c) => c.tipo === "plan" && c.entrada.origen.paradas && c.entrada.destino.paradas);
const porCaso = [];
for (const c of casos) {
  const tiempos = [];
  for (let i = 0; i < REPETICIONES; i++) {
    const r = atender({ tipo: "planificar", origen: { paradas: c.entrada.origen.paradas },
      destino: { paradas: c.entrada.destino.paradas }, fecha: c.entrada.fecha, hora: c.entrada.hora,
      opciones: c.entrada.opciones });
    tiempos.push(r.ms);
  }
  porCaso.push({ id: c.id, ms: percentil(tiempos, 0.5), ejecuciones: c.esperado.ejecuciones });
}
const todos = porCaso.map((x) => x.ms);
console.log(`${casos.length} consultas x ${REPETICIONES}: mediana ${percentil(todos, 0.5).toFixed(0)} ms, ` +
  `p90 ${percentil(todos, 0.9).toFixed(0)} ms, máx ${Math.max(...todos).toFixed(0)} ms`);
console.log("Las 5 más lentas (mediana de las repeticiones):");
for (const x of porCaso.sort((a, b) => b.ms - a.ms).slice(0, 5)) {
  console.log(`  ${x.ms.toFixed(0).padStart(5)} ms  ${x.ejecuciones} ejecuciones de RAPTOR  ${x.id}`);
}
