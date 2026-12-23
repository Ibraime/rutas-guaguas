// Capturas del README (docs/screenshots/): el buscador, los resultados, una ruta en el mapa, la
// demostración del seguimiento y la pantalla de fuentes. Con la app de verdad y sus datos, en un Chrome
// sin ventana que emula un móvil de 412 x 915, tema oscuro y perfil vacío (sin favoritos ni posición).
// Si falta algo de lo que tiene que verse, o hay errores en la consola, termina con error.
//
// Uso (desde la raíz del proyecto, con los datos ya generados):
//   node app/herramientas/capturas_readme.mjs [carpeta de salida]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { abrirChrome, esperar, esperarA, evaluar, problemas, servirPrueba } from "./cdp.mjs";

const PUERTO = 8779;
const BASE = `http://127.0.0.1:${PUERTO}/`;
const SALIDA = process.argv[2] ?? join("docs", "screenshots");
const CALIDAD = 82; // JPEG, a escala 2 (824 x 1830)
// Un miércoles sin festivo; si ya no está en los datos, el mismo día de la semana más cercano que sí
const FECHA = "2027-01-20";
// Entre sitios conocidos de la ciudad: paradas y nombre que se ve en el buscador, y la hora
const VIAJE = [["MUN:96", "Hospital Insular"], ["MUN:605", "Informática"], "11:10"];
const VIAJE_MAPA = [["MUN:96", "Hospital Insular"], ["MUN:729", "C.C. Alisios"], "12:10"];

const { servidor } = servirPrueba("capturas", PUERTO);
const { chrome, c } = await abrirChrome(9341, []);
const ev = (x) => evaluar(c, x);

/**
 * Para con un error si algo no ha salido.
 * @param {boolean} cond condición.
 * @param {string} texto qué falta.
 */
function exigir(cond, texto) {
  if (!cond) throw new Error(`No sale: ${texto}`);
}

/**
 * La fecha de las consultas, movida por semanas enteras si no está en el rango de los datos.
 * @returns {string} AAAA-MM-DD.
 */
function fecha() {
  const { desde, hasta } = JSON.parse(readFileSync(join("datos", "app", "red.json"), "utf-8")).rango;
  const d = new Date(`${FECHA}T12:00:00Z`), iso = () => d.toISOString().slice(0, 10);
  while (iso() < desde) d.setUTCDate(d.getUTCDate() + 7);
  while (iso() > hasta) d.setUTCDate(d.getUTCDate() - 7);
  return iso();
}

/**
 * Abre la app con una consulta y espera a sus rutas.
 * @param {string[]} o origen: [ids, nombre].
 * @param {string[]} d destino.
 * @param {string} h hora HH:MM.
 */
async function consultar(o, d, h) {
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: `${BASE}#${new URLSearchParams({ o: o[0], on: o[1], d: d[0], dn: d[1], f: fecha(), h })}` });
  exigir(await esperarA(c, "document.querySelectorAll('.ruta').length > 0", 60000), `rutas de ${o[1]} a ${d[1]}`);
}

/** Espera a que el mapa acabe de cargar y de moverse. */
async function mapaQuieto() {
  exigir(await esperarA(c, `import('./src/mapa.js').then((x) => { const m = x.mapaActual();
    return !!m && !!m.getSource('fondo') && m.loaded() && m.areTilesLoaded() && !m.isMoving(); })`, 45000), "el mapa completo");
}

/**
 * Desplaza la lista hasta la 1.ª tarjeta y comprueba que se ve entera la de plan B, con sus trasbordos,
 * y que ninguna queda a medias por abajo (más de 4 px).
 */
async function encuadrarResultados() {
  const r = await ev(`(() => {
    const cabecera = document.querySelector('header').getBoundingClientRect().bottom;
    const barra = [...document.querySelectorAll('nav')].at(-1).getBoundingClientRect().top;
    const cajas = () => [...document.querySelectorAll('.tarjeta-ruta')].filter((e) => e.offsetParent && !e.closest('details'))
      .map((e) => ({ planB: !!e.querySelector('.ruta-trasbordos'), ...e.getBoundingClientRect().toJSON() }));
    scrollBy({ top: cajas()[0].top - cabecera - 14, behavior: 'instant' });
    const vistas = cajas().filter((x) => x.top < barra - 4);
    return { planB: vistas.some((x) => x.planB), enteras: vistas.every((x) => x.top >= cabecera && x.bottom <= barra) };
  })()`);
  exigir(r.planB, "un plan B con sus trasbordos");
  exigir(r.enteras, "las tarjetas enteras (prueba otra hora de salida)");
}

/**
 * Guarda lo que se ve en la pantalla.
 * @param {string} nombre nombre del fichero, sin extensión.
 */
async function foto(nombre) {
  await esperar(900); // animaciones
  const { data } = await c.enviar("Page.captureScreenshot", { format: "jpeg", quality: CALIDAD });
  const bytes = Buffer.from(data, "base64");
  writeFileSync(join(SALIDA, `${nombre}.jpg`), bytes);
  console.log(`${nombre}.jpg: ${Math.round(bytes.length / 1024)} KB`);
}

try {
  mkdirSync(SALIDA, { recursive: true });
  let arriba = false;
  for (let i = 0; i < 100 && !arriba; i++) { await esperar(200); arriba = await fetch(BASE).then((r) => r.ok).catch(() => false); }
  exigir(arriba, "el servidor local");
  await c.enviar("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await c.enviar("Emulation.setLocaleOverride", { locale: "es-ES" });

  // Buscador: origen y destino puestos, sin buscar aún (los resultados se quitan)
  await consultar(...VIAJE);
  await ev("document.getElementById('resultados').hidden = true; document.getElementById('estado').textContent = ''; scrollTo(0, 0)");
  await foto("search");

  // Resultados: las primeras tarjetas, enteras, con un plan B y sus trasbordos
  await consultar(...VIAJE);
  await esperar(900); // el desplazamiento suave a los resultados
  await encuadrarResultados();
  await foto("results");

  // Mapa: una ruta con trasbordo
  await consultar(...VIAJE_MAPA);
  await ev("[...document.querySelectorAll('.ruta')].find((r) => r.querySelectorAll('.chip-linea').length === 2).click()");
  await ev("document.querySelector('.ver-mapa').click()");
  await mapaQuieto();
  await ev("import('./src/mapa.js').then((x) => { x.mapaActual().zoomTo(x.mapaActual().getZoom() - 0.25, { animate: false }); })"); // que quepan las etiquetas
  await mapaQuieto();
  await foto("map");

  // Fuentes y licencias
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE });
  exigir(await esperarA(c, "!document.getElementById('btn-buscar').disabled", 30000), "la app cargada");
  await ev("document.getElementById('btn-fuentes').click()");
  exigir(await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 5000), "la pantalla de fuentes");
  exigir(await esperarA(c, "/guardado en este móvil/.test(document.getElementById('vista-fuentes').textContent)", 30000), "el mapa guardado");
  await esperar(1500); // la pantalla se vuelve a pintar al saber el estado del mapa
  exigir(await ev(`(() => { // desde «Datos cargados», bajando lo justo para que no quede ningún texto cortado
    const barra = [...document.querySelectorAll('nav')].at(-1).getBoundingClientRect().top, cabecera = document.querySelector('header').getBoundingClientRect().bottom;
    const bajar = (px) => scrollBy({ top: px, behavior: 'instant' });
    const textos = [...document.querySelectorAll('#vista-fuentes :is(h2, h3, p, dt, dd, li, summary)')].filter((e) => !e.querySelector('li'));
    const titulo = textos.find((e) => e.textContent.trim() === 'Datos cargados');
    if (!titulo) return false;
    bajar(titulo.getBoundingClientRect().top - cabecera - 24);
    const limpia = () => textos.map((e) => e.getBoundingClientRect()).every((q) => [barra, cabecera].every((y) => q.top > y - 3 || q.bottom < y + 3));
    for (let i = 0; i < 24 && !limpia(); i++) bajar(1);
    return limpia(); })()`), "la pantalla de fuentes sin textos cortados");
  await foto("sources");

  // Demostración del seguimiento, con el aviso de bajada
  await ev("[...document.querySelectorAll('#vista-fuentes button')].find((b) => b.textContent === 'Ver demostración').click()");
  exigir(await esperarA(c, "document.querySelector('.seg-tarjeta')?.dataset.tipo === 'preparate' && !document.querySelector('.seg-tarjeta').hidden", 90000), "el aviso «Prepárate»");
  await foto("tracking");

  const p = problemas(c);
  exigir(!p.length, `una consola sin errores: ${p.join(" || ")}`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  chrome.kill();
  servidor.kill();
}
