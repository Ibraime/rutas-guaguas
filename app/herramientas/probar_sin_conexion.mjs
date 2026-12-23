// Prueba real del Service Worker: publica y sirve la app, la abre en Chrome (emulando un
// móvil), espera a que el Service Worker tome el control, APAGA EL SERVIDOR y comprueba que
// la app carga y calcula rutas sin conexión. Comprueba también qué hay en la caché
// (red.bin.gz y peatonal.bin.gz sí, red.bin no) y que no hay errores ni infracciones de la CSP.
//
// Uso (desde la raíz del proyecto): node app/herramientas/probar_sin_conexion.mjs "<url con #consulta>"
//   La URL se escribe con el puerto 8772 (el que usa este script).

import { readFileSync, writeFileSync } from "node:fs";

import { abrirChrome, esperar, esperarA, evaluar, problemas, servirPrueba } from "./cdp.mjs";

const PUERTO = 8772;
const BASE = `http://127.0.0.1:${PUERTO}/`;
const consulta = process.argv[2] ?? BASE;
const ok = (cond, texto) => { console.log(`${cond ? "OK " : "MAL"} ${texto}`); if (!cond) process.exitCode = 1; };

const { servidor, carpeta } = servirPrueba("sin_conexion", PUERTO);
const { chrome, c } = await abrirChrome();
try {
  let arriba = false;
  for (let i = 0; i < 50 && !arriba; i++) { await esperar(200); arriba = await fetch(BASE).then((r) => r.ok).catch(() => false); }
  ok(arriba, "servidor local arrancado");

  // 1) Con conexión: carga y registro del Service Worker
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "!!navigator.serviceWorker.controller", 60000), "el Service Worker controla la página");
  const cache = await evaluar(c, `(async () => { const ks = (await caches.keys()).filter((k) => !k.startsWith('guaguas-mapa-')); const r = {}; for (const k of ks)
    r[k] = (await (await caches.open(k)).keys()).map((q) => new URL(q.url).pathname); return r; })()`);
  const [nombre, rutas] = Object.entries(cache)[0] ?? ["", []];
  ok(Object.keys(cache).length === 1, `una sola caché de la app (aparte, la del mapa): ${nombre} (${rutas.length} ficheros)`);
  ok(rutas.includes("/datos/red.bin.gz") && rutas.includes("/datos/red.json"), "en caché: red.bin.gz y red.json");
  ok(rutas.includes("/datos/peatonal.bin.gz"), "en caché: peatonal.bin.gz (grafo peatonal)");
  ok(!rutas.some((r) => r.endsWith("/red.bin")), "NO está en caché red.bin sin comprimir");
  // Chrome solo concede el almacenamiento persistente a apps instaladas o muy usadas: solo se informa
  console.log(`    almacenamiento persistente concedido: ${await evaluar(c, "navigator.storage.persisted()").catch(() => "?")}`);

  ok(await esperarA(c, "caches.keys().then((k) => k.some((x) => x.startsWith('guaguas-mapa-')))", 120000), "el fondo del mapa se guarda en su propia caché"); // 15 MB con su SHA-256: con otras pruebas a la vez tarda más

  // 2) Sin conexión: se apaga el servidor y se recarga con una consulta
  servidor.kill();
  await esperar(500);
  ok(!(await fetch(BASE).then(() => true).catch(() => false)), "servidor apagado (sin conexión real)");
  c.eventos.length = 0;
  // Pasar por about:blank: ir de "/" a "/#o=..." sería solo un cambio de fragmento, no una carga
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(300);
  await c.enviar("Page.navigate", { url: consulta });
  ok(await esperarA(c, "!document.getElementById('btn-buscar').disabled", 30000), "sin conexión: la app carga los datos");
  if (consulta.includes("#o=")) {
    ok(await esperarA(c, "document.querySelectorAll('#lista-rutas li').length > 0", 30000), "sin conexión: calcula rutas");
    const n = await evaluar(c, "document.querySelectorAll('#lista-rutas li').length");
    const resumen = await evaluar(c, "document.getElementById('resumen-resultados').textContent");
    console.log(`    ${n} rutas | ${resumen}`);
  }
  // El grafo peatonal sale de la caché, entero (mismo tamaño que dice el manifiesto)
  const pea = await evaluar(c, `Promise.all([fetch('datos/red.json').then((r) => r.json()), fetch('datos/peatonal.bin.gz')
    .then(async (r) => ({ ok: r.ok, n: (await r.arrayBuffer()).byteLength }))]).then(([m, r]) => ({ ...r, esperado: m.peatonal?.bytes_gz }))`);
  ok(pea.ok && pea.n > 0 && pea.n === pea.esperado, `sin conexión: peatonal.bin.gz desde la caché (${pea.n} de ${pea.esperado} bytes)`);
  const p = problemas(c);
  ok(p.length === 0, `sin errores ni infracciones de la CSP${p.length ? ": " + p.join(" || ") : ""}`);

  // 3) Actualización: se vuelve a servir con OTRA versión del sw.js (como tras exportar datos nuevos)
  const { servidor: s2 } = servirPrueba("sin_conexion", PUERTO);
  try {
    let listo = false;
    for (let i = 0; i < 50 && !listo; i++) { await esperar(200); listo = await fetch(BASE).then((r) => r.ok).catch(() => false); }
    const ruta = `${carpeta}/sw.js`;
    const sw = readFileSync(ruta, "utf-8");
    const vieja = sw.match(/const VERSION = "([0-9a-f]+)"/)[1];
    writeFileSync(ruta, sw.replace(`const VERSION = "${vieja}"`, 'const VERSION = "prueba0000000000"'));
    await evaluar(c, "navigator.serviceWorker.getRegistration().then((r) => r.update())");
    const esperando = await esperarA(c, "navigator.serviceWorker.getRegistration().then((r) => !!r.waiting)", 20000);
    ok(esperando, "versión nueva instalada y esperando (la vieja sigue controlando la página)");
    if (!esperando) throw new Error("sin versión nueva no se puede probar el resto"); // si no, se quedaría colgada
    await evaluar(c, `new Promise((ok) => { navigator.serviceWorker.addEventListener("controllerchange", ok, { once: true });
      navigator.serviceWorker.getRegistration().then((r) => r.waiting.postMessage({ tipo: "saltarEspera" })); })`);
    // El cambio de controlador llega antes de que termine "activate" (que borra la caché vieja)
    await esperarA(c, "navigator.serviceWorker.getRegistration().then((r) => r.active?.state === 'activated')", 10000);
    await esperarA(c, "caches.keys().then((k) => k.filter((x) => !x.startsWith('guaguas-mapa-')).length === 1)", 5000);
    const caches2 = await evaluar(c, "caches.keys().then((k) => k.filter((x) => !x.startsWith('guaguas-mapa-')))");
    ok(await evaluar(c, "caches.keys().then((k) => k.filter((x) => x.startsWith('guaguas-mapa-')).length === 1)"), "la actualización no borra la caché del mapa");
    ok(caches2.length === 1 && caches2[0] === "guaguas-prueba0000000000",
      `con "saltarEspera" manda la nueva y se borra la caché vieja: ${caches2.join(", ")}`);
  } finally {
    s2.kill();
  }
} finally {
  chrome.kill();
  servidor.kill();
}
