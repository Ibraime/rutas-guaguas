// Utilidades comunes de las herramientas de prueba: Chrome sin ventana controlado por el
// protocolo de DevTools (WebSocket nativo de Node 22+; sin dependencias).

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Otro Chrome u otro Python (sin .venv en la carpeta): variables de entorno CHROME y PYTHON
export const CHROME = process.env.CHROME ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Conexión CDP mínima: envía comandos y recoge eventos.
 * @param {string} url WebSocket de la pestaña.
 * @returns {Promise<{enviar: function, eventos: object[], cerrar: function}>}
 */
export async function conectar(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, mal) => { ws.onopen = ok; ws.onerror = mal; });
  let id = 0;
  const pendientes = new Map(), eventos = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pendientes.has(d.id)) { pendientes.get(d.id)(d); pendientes.delete(d.id); } else if (d.method) eventos.push(d);
  };
  const enviar = (method, params = {}) => new Promise((ok, mal) => {
    const i = ++id;
    pendientes.set(i, (d) => (d.error ? mal(new Error(`${method}: ${d.error.message}`)) : ok(d.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  return { enviar, eventos, cerrar: () => ws.close() };
}

/**
 * Publica y sirve la app para una prueba en SU carpeta (datos/pruebas/<nombre>/publicar), nunca en
 * datos/publicar, que es la que sirve el usuario a su móvil en el 8770.
 * @param {string} nombre nombre de la prueba.
 * @param {number} puerto puerto local.
 * @param {boolean} [desarrollo] si sirve también el modo de simulación del GPS (?simular=).
 * @returns {{servidor: import("node:child_process").ChildProcess, carpeta: string}}
 */
export function servirPrueba(nombre, puerto, desarrollo = false) {
  const python = process.env.PYTHON ?? (process.platform === "win32" ? ".venv\\Scripts\\python.exe" : ".venv/bin/python");
  const carpeta = `datos/pruebas/${nombre}/publicar`;
  return { carpeta, servidor: spawn(python, ["-m", "pipeline.servir_app", "--puerto", String(puerto), "--salida", carpeta, ...(desarrollo ? ["--desarrollo"] : [])], { stdio: "ignore" }) };
}

/**
 * Datos de prueba que ponen los operadores adicionales, si los hay: lo que exporta con ese nombre el
 * pruebas_chrome.mjs de cada carpeta de la raíz con operador.toml (pipeline/operadores.py).
 * @param {string} nombre nombre exportado.
 * @returns {Promise<object>} sus campos ({} si no hay ninguno).
 */
export async function datosPrueba(nombre) {
  const datos = {};
  for (const d of readdirSync(".")) {
    const f = resolve(d, "pruebas_chrome.mjs");
    if (existsSync(join(d, "operador.toml")) && existsSync(f)) Object.assign(datos, (await import(pathToFileURL(f).href))[nombre]);
  }
  return datos;
}

/**
 * Arranca un Chrome sin ventana con un perfil temporal propio y devuelve una pestaña
 * conectada y emulando un móvil de 412 px. Solo hay que cerrar ESTE proceso (chrome.kill()):
 * al salir, su perfil temporal se borra solo.
 * @param {number} puerto puerto de depuración.
 * @param {string[]} [grafica] opciones de la gráfica (el mapa necesita WebGL).
 * @returns {Promise<{chrome: import("node:child_process").ChildProcess, c: object}>}
 */
export async function abrirChrome(puerto = 9333, grafica = ["--disable-gpu"]) {
  const perfil = mkdtempSync(join(tmpdir(), "pruebas-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", ...grafica, "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${puerto}`, `--user-data-dir=${perfil}`, "about:blank"], { stdio: "ignore" });
  // Sin esto cada ejecución dejaba en %TEMP% un perfil de 200-300 MB (llegaron a acumularse ~60 GB).
  // Los subprocesos de Chrome (GPU, renderizador) tardan un momento en soltar los ficheros tras el
  // kill, de ahí los reintentos; si aun así falla, no debe tumbar el resultado de la prueba.
  chrome.once("exit", () => {
    try { rmSync(perfil, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* se queda en Temp */ }
  });
  let lista = null;
  for (let i = 0; i < 50 && !lista; i++) {
    await esperar(200);
    lista = await fetch(`http://127.0.0.1:${puerto}/json/list`).then((r) => r.json()).catch(() => null);
  }
  if (!lista) { chrome.kill(); throw new Error("Chrome no arrancó"); }
  const c = await conectar(lista.find((t) => t.type === "page").webSocketDebuggerUrl);
  await c.enviar("Page.enable");
  await c.enviar("Runtime.enable");
  await c.enviar("Log.enable");
  await c.enviar("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });
  await c.enviar("Emulation.setTouchEmulationEnabled", { enabled: true });
  return { chrome, c };
}

/**
 * Evalúa una expresión en la página y devuelve su valor (espera a las promesas).
 * @param {object} c conexión.
 * @param {string} expresion código JS.
 * @returns {Promise<any>}
 */
export async function evaluar(c, expresion) {
  const r = await c.enviar("Runtime.evaluate", { expression: expresion, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

/**
 * Espera hasta que una expresión sea verdadera (o se agote el tiempo).
 * @param {object} c conexión.
 * @param {string} expresion código JS que devuelve un booleano.
 * @param {number} [ms] tiempo máximo.
 * @returns {Promise<boolean>}
 */
export async function esperarA(c, expresion, ms = 20000) {
  // Cada 50 ms: con 200 ms, cada espera cumplida tardaba de media 100 ms de más
  for (const fin = Date.now() + ms; Date.now() < fin;) {
    if (await evaluar(c, expresion).catch(() => false)) return true;
    await esperar(50);
  }
  return false;
}

/**
 * Mensajes de error o aviso recogidos (excepciones, consola, CSP).
 * @param {object} c conexión.
 * @returns {string[]}
 */
export function problemas(c) {
  return c.eventos.filter((e) => e.method === "Runtime.exceptionThrown"
    || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))
    || (e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level)))
    .map((e) => e.params.exceptionDetails?.exception?.description ?? e.params.entry?.text
      ?? e.params.args?.map((a) => a.value).join(" "));
}

/**
 * Primer día de la semana pedido, sin ser festivo, dentro del rango de los datos (datos/app). Las
 * fechas fijas dejan de valer al regenerarlos: el rango empieza el día en que se generan.
 * @param {number} diaSemana 1 = lunes ... 5 = viernes.
 * @returns {string} fecha AAAA-MM-DD.
 */
export function laborableEnRango(diaSemana) {
  const m = JSON.parse(readFileSync(join("datos", "app", "red.json"), "utf-8"));
  const festivos = JSON.stringify(m.festivos), d = new Date(`${m.rango.desde}T12:00:00Z`);
  while (d.getUTCDay() !== diaSemana || festivos.includes(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
