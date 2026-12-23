// Lanza las pruebas de Chrome una detrás de otra y resume el resultado. Con --paralelo, en 2
// carriles a la vez (A: seguimiento y después seguimiento --nativo, que usan los mismos puertos;
// B: mapa, interfaz y sin conexión), pero NO es fiable: con varios Chrome a la vez el PC se satura
// y fallan esperas al arrancar (comprobado con 4 y con 2), así que por defecto van en serie. La salida completa de cada
// prueba queda en datos/pruebas/registros/<prueba>.txt; aquí, solo los recuentos y los MAL.
//
// Uso (desde la raíz del proyecto): node app/herramientas/probar_todo.mjs [prueba ...]
//   sin argumentos, todas; con argumentos, solo esas (p. ej. "seguimiento seguimiento--nativo").
//   Con --paralelo, en 2 carriles (más rápido, pero con fallos por carga).

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Pruebas: nombre -> script, argumentos y carril. Dentro de un carril van en este orden.
const PRUEBAS = {
  seguimiento: { script: "probar_seguimiento.mjs", args: [], carril: "A" },
  "seguimiento--nativo": { script: "probar_seguimiento.mjs", args: ["--nativo"], carril: "A" },
  mapa: { script: "probar_mapa.mjs", args: [], carril: "B" },
  interfaz: { script: "probar_interfaz.mjs", args: [], carril: "B" },
  sin_conexion: { script: "probar_sin_conexion.mjs", args: [], carril: "B" },
};
const REGISTROS = join("datos", "pruebas", "registros");
const LIMITE_MS = 15 * 60 * 1000; // una prueba colgada no bloquea el resto

/**
 * Ejecuta una prueba y guarda su salida.
 * @param {string} nombre clave de PRUEBAS.
 * @returns {Promise<{nombre: string, ok: number, mal: string[], codigo: number|null, segundos: number}>}
 */
function ejecutar(nombre) {
  const { script, args } = PRUEBAS[nombre];
  const t0 = Date.now();
  return new Promise((resolver) => {
    const hijo = spawn(process.execPath, [join("app", "herramientas", script), ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    hijo.stdout.on("data", (d) => { salida += d; });
    hijo.stderr.on("data", (d) => { salida += d; });
    const limite = setTimeout(() => { salida += "\nMAL se pasó del tiempo límite y se ha parado\n"; hijo.kill(); }, LIMITE_MS);
    hijo.on("close", (codigo) => {
      clearTimeout(limite);
      writeFileSync(join(REGISTROS, `${nombre}.txt`), salida, "utf-8");
      const lineas = salida.split(/\r?\n/);
      const mal = lineas.filter((l) => l.startsWith("MAL"));
      // Un error que corta la prueba (excepción) también cuenta como fallo
      if (codigo !== 0 && !mal.length) mal.push(`MAL terminó con código ${codigo}: ${lineas.filter((l) => /Error/.test(l)).slice(0, 2).join(" / ")}`);
      resolver({ nombre, ok: lineas.filter((l) => l.startsWith("OK")).length, mal, codigo, segundos: Math.round((Date.now() - t0) / 1000) });
    });
  });
}

const pedidas = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const seguidas = !process.argv.includes("--paralelo");
const desconocidas = pedidas.filter((n) => !(n in PRUEBAS));
if (desconocidas.length) {
  console.error(`Pruebas desconocidas: ${desconocidas.join(", ")}. Hay: ${Object.keys(PRUEBAS).join(", ")}`);
  process.exit(2);
}
const elegidas = Object.keys(PRUEBAS).filter((n) => !pedidas.length || pedidas.includes(n));
mkdirSync(REGISTROS, { recursive: true });
const t0 = Date.now();

/**
 * Ejecuta una lista de pruebas una detrás de otra.
 * @param {string[]} nombres claves de PRUEBAS, en orden.
 * @returns {Promise<object[]>} resultados de ejecutar().
 */
async function enFila(nombres) {
  const r = [];
  for (const n of nombres) r.push(await ejecutar(n));
  return r;
}

const carriles = seguidas ? [elegidas]
  : ["A", "B"].map((k) => elegidas.filter((n) => PRUEBAS[n].carril === k)).filter((l) => l.length);
const resultados = (await Promise.all(carriles.map(enFila))).flat();
for (const r of resultados) {
  console.log(`${r.nombre}: OK=${r.ok} MAL=${r.mal.length} (${r.segundos} s)`);
  for (const l of r.mal) console.log(`  ${l}`);
}
console.log(`Total: ${Math.round((Date.now() - t0) / 1000)} s. Salida completa en ${REGISTROS}/`);
process.exitCode = resultados.some((r) => r.mal.length) ? 1 : 0;
