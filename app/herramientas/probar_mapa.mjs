// Prueba de la vista de ruta en el mapa en Chrome sin ventana (con WebGL): recorridos, paradas,
// marcas de trasbordo y destino, que el recorrido NO se corta al arrastrar (píxel a píxel, con el
// dedo puesto), atribución visible, fondo guardado en el móvil y mapa con el servidor APAGADO.
// Sitios del fondo (ventana y botones) y posición del GPS emulada.
// Comprueba también que no hay errores ni infracciones de la CSP.
// Uso (desde la raíz del proyecto): node app/herramientas/probar_mapa.mjs [carpeta de capturas]

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FONDO_OCULTO } from "../src/sitios.js";
import { abrirChrome, datosPrueba, esperar, esperarA, evaluar, problemas, servirPrueba } from "./cdp.mjs";

const PUERTO = 8775;
const BASE = `http://127.0.0.1:${PUERTO}/`;
const capturas = process.argv[2];
const ok = (cond, texto) => { console.log(`${cond ? "OK " : "MAL"} ${texto}`); if (!cond) process.exitCode = 1; };
const { servidor } = servirPrueba("mapa", PUERTO);
const { chrome, c } = await abrirChrome(9336, process.env.GRAFICA === "software" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []);
const ev = (x) => evaluar(c, x);

const red = JSON.parse(readFileSync("datos/app/red.json", "utf-8"));
const casos = JSON.parse(readFileSync("datos/app/referencia/casos_reales.json", "utf-8")).casos;
// Consultas de la prueba: casos de referencia con solo líneas de Municipales, o los que ponga un
// operador adicional. trasbordo: ruta de 2 guaguas, con al menos esas paradas intermedias; roce: las 2 primeras se pisan (null = sin caso);
// cerca: su mapa encuadra la posición emulada (28.1272, -15.4316)
const CASOS = { trasbordo: "Teatro-Isla Perdida", intermedias: 15, roce: null, directa: "Mercado de Vegueta-Informática plan B",
  cerca: "Teatro-Isla Perdida", ...await datosPrueba("MAPA") };

/** Nombres de las líneas de la 1.ª ruta de un caso ("12", "44"). */
const lineasDe = (id) => casos.find((x) => x.id === id).esperado.itinerarios[0].resumen.split(" | ")[0].split(" > ");

/**
 * Fecha del caso dentro de los horarios del paquete: el paquete empieza el día en que se exporta
 * y los casos tienen fecha fija, así que si ya pasó se mueve semanas enteras hacia delante (mismo
 * día de la semana).
 * @param {string} fecha fecha ISO del caso.
 * @returns {string}
 */
function fechaValida(fecha) {
  const d = new Date(`${fecha}T12:00:00Z`);
  while (d.toISOString().slice(0, 10) < red.rango.desde) d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}

/** URL de la app con la consulta de un caso de referencia. */
function urlDe(id) {
  const e = casos.find((x) => x.id === id).entrada;
  const ids = (l) => l.paradas.map((i) => red.paradas.ids[i]).join(",");
  const hora = `${String(Math.floor(e.hora / 3600)).padStart(2, "0")}:${String(Math.floor(e.hora % 3600 / 60)).padStart(2, "0")}`;
  return `${BASE}#${new URLSearchParams({ o: ids(e.origen), on: "Origen", d: ids(e.destino), dn: "Destino", f: fechaValida(e.fecha), h: hora })}`;
}

/** Abre una consulta y la ruta `i` en el mapa; espera a que se dibuje. */
async function abrirRuta(id, i = 0) {
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: urlDe(id) });
  if (!(await esperarA(c, `document.querySelectorAll('.ruta').length > ${i}`, 60000))) return false;
  await ev(`document.querySelectorAll('.ruta')[${i}].click()`);
  await ev("document.querySelector('.ver-mapa').click()");
  if (!(await esperarA(c, "(async () => { const m = (await import('./src/mapa.js')).mapaActual(); return !!m && m.queryRenderedFeatures({ layers: ['ruta-guagua'] }).length > 0; })()", 45000))) return false;
  await ev(`import('./src/mapa.js').then((x) => { globalThis.M = x.mapaActual(); })`); // solo en esta prueba
  return true;
}

/** Espera a que el mapa termine de dibujar (fondo incluido). */
/**
 * Espera a que el mapa termine de dibujar. Justo después de un jumpTo la condición puede cumplirse
 * antes de que pida las teselas nuevas: por eso se espera también al evento "idle" (llega cuando ya
 * no queda nada por cargar ni por colocar), forzando un repintado para que llegue aunque ya lo esté.
 */
const quieto = async () => (await ev(`Promise.race([new Promise((r) => { M.once('idle', () => r(true)); M.triggerRepaint(); }),
  new Promise((r) => setTimeout(() => r(false), 25000))])`)) && esperarA(c, "M.loaded() && M.areTilesLoaded() && !M.isMoving() && !!M.getSource('fondo')", 25000);

async function foto(nombre) {
  if (!capturas) return;
  await esperar(1800); // teselas y animaciones
  const f = await c.enviar("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(capturas, `${nombre}.png`), Buffer.from(f.data, "base64"));
}

const cuenta = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
/** Geometrías de la ruta dibujada, por tipo de capa. */
const datosRuta = (fuente) => ev(`M.getSource('${fuente}').getData().then((d) => d.features.map((f) => ({ ...f.properties, n: f.geometry.coordinates.length })))`);
/** Colores distintos del lienzo: un fondo dibujado tiene muchos; uno vacío, 1. */
const coloresFondo = () => ev(`new Promise((ok) => { M.once('render', () => { const g = M.getCanvas().getContext('webgl2'); const w = g.drawingBufferWidth, h = g.drawingBufferHeight;
  const d = new Uint8Array(w * h * 4); g.readPixels(0, 0, w, h, g.RGBA, g.UNSIGNED_BYTE, d); const s = new Set();
  for (let i = 0; i < d.length; i += 4 * 97) s.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]); ok(s.size); }); M.triggerRepaint(); })`);

/** Empieza a vigilar: en CADA fotograma, qué parte del recorrido visible está pintada. */
const vigilar = () => ev(`(async () => {
  const lineas = (await M.getSource('ruta').getData()).features.filter((f) => f.properties.tipo === 'guagua');
  const gl2 = M.getCanvas().getContext('webgl2');
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  // Se aceptan los colores de las guaguas y los de las paradas (blanco y aros), que van encima
  const buenos = [...new Set(lineas.map((f) => f.properties.color))].map(rgb).concat([[255, 255, 255], [255, 143, 0], [213, 0, 0], [32, 33, 36]]);
  globalThis.V = { cuadros: 0, peor: 1, puntos: 0, lejos: 0, t: [], moviendo: 0, teselas: 0 };
  globalThis.VT = (e) => { if (e.sourceId === 'fondo' && e.tile) V.teselas++; };
  M.on('sourcedataloading', VT);
  globalThis.VF = () => {
    const w = gl2.drawingBufferWidth, h = gl2.drawingBufferHeight, r = w / M.getCanvas().clientWidth;
    const d = new Uint8Array(w * h * 4); gl2.readPixels(0, 0, w, h, gl2.RGBA, gl2.UNSIGNED_BYTE, d);
    let n = 0, bien = 0;
    for (const f of lineas) {
      let a = null;
      for (const co of f.geometry.coordinates) {
        const b = M.project(co);
        if (a) { const k = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 25));
          for (let i = 0; i < k && k < 2000; i++) { const x = Math.round((a.x + (b.x - a.x) * (i + .5) / k) * r), y = Math.round((a.y + (b.y - a.y) * (i + .5) / k) * r);
            if (x < 8 || y < 8 || x > w - 8 || y > h - 8) continue;
            const o = ((h - 1 - y) * w + x) * 4; n++;
            if (buenos.some((c) => Math.abs(c[0] - d[o]) + Math.abs(c[1] - d[o + 1]) + Math.abs(c[2] - d[o + 2]) < 60)) bien++; } }
        a = b;
      }
    }
    V.cuadros++; V.puntos += n; V.moviendo += M.isMoving();
    if (n > 0) V.peor = Math.min(V.peor, bien / n);
    V.t.push(performance.now());
  };
  M.on('render', VF);
})()`);
/** Deja de vigilar y devuelve el resultado. */
const finVigilar = () => ev("(() => { M.off('render', VF); M.off('sourcedataloading', VT); const { t, ...r } = V; return r; })()");

/** Arrastra con un dedo (sin levantarlo hasta el final) pasando por los puntos dados. */
async function arrastrar(puntos, pasos = 12) {
  const tocar = (type, p) => c.enviar("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1], id: 1 }] : [] });
  await tocar("touchStart", puntos[0]);
  for (let i = 1; i < puntos.length; i++) {
    for (let k = 1; k <= pasos; k++) {
      await tocar("touchMove", [0, 1].map((j) => puntos[i - 1][j] + (puntos[i][j] - puntos[i - 1][j]) * k / pasos));
      await esperar(16);
    }
  }
  return () => tocar("touchEnd");
}

/** Atribución: texto, y si está entera dentro de la pantalla y nada la tapa. */
const atribucion = () => ev(`(() => { const e = document.querySelector('.maplibregl-ctrl-attrib'); const r = e.getBoundingClientRect();
  const x = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { texto: e.textContent, visible: r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && e.contains(x) }; })()`);

try {
  let arriba = false;
  for (let i = 0; i < 50 && !arriba; i++) { await esperar(200); arriba = await fetch(BASE).then((r) => r.ok).catch(() => false); }
  const [, segunda] = lineasDe(CASOS.trasbordo);
  ok(await abrirRuta(CASOS.trasbordo), `se abre la ruta ${lineasDe(CASOS.trasbordo).join(" > ")} en el mapa`);
  // Paradas de subida y bajada de la ruta, con el icono resaltado (iconoParadas); las demás, el normal
  const icono = await ev("JSON.stringify(M.getLayoutProperty('paradas-todas', 'icon-image'))");
  ok(/^\["match",\["get","id"\],\[("[^"]+",?){2,4}\],"parada-ruta","parada-red"\]$/.test(icono) && await ev("M.hasImage('parada-ruta')"), `paradas de la ruta con el icono resaltado: ${icono}`);
  ok(await quieto(), "el mapa termina de dibujar, con el fondo");
  const lineas = await datosRuta("ruta"), puntos = await datosRuta("paradas");
  const deTipo = (l, t) => l.filter((x) => x.tipo === t).length;
  ok(deTipo(lineas, "guagua") >= 2, `${deTipo(lineas, "guagua")} recorridos de guagua dibujados`);
  const colores = [...new Set(lineas.filter((x) => x.tipo === "guagua").map((x) => x.color))];
  ok(colores.length === 2, `2 guaguas con colores distintos: ${colores.join(", ")}`);
  ok(deTipo(puntos, "subida") === 2 && deTipo(puntos, "trasbordo") === 1 && deTipo(puntos, "bajada") + deTipo(puntos, "destino") === 1 && deTipo(puntos, "intermedia") > CASOS.intermedias,
    `paradas: ${["subida", "trasbordo", "bajada", "destino", "intermedia", "meta"].map((x) => `${deTipo(puntos, x)} ${x}`).join(", ")}`);
  const etiquetas = await datosRuta("etiquetas");
  const etq = (...tipos) => etiquetas.filter((x) => tipos.includes(x.tipo)).map((x) => x.texto);
  ok(etq("subida").length === 2 && etq("trasbordo").length === 1 && new RegExp(`^Baja aquí ≈?\\d\\d:\\d\\d, cambia a la ${segunda}$`).test(etq("trasbordo")[0]),
    `marca de trasbordo: ${etq("trasbordo")}`);
  const fin = etq("destino", "meta");
  ok(fin.length === 1 && /^Destino ≈?\d\d:\d\d$/.test(fin[0]), `marca de destino, distinta: ${fin}`);
  const andando = casos.find((x) => x.id === CASOS.trasbordo).esperado.itinerarios[0].tramos.filter((t) => t.tipo === "andar").length;
  ok(deTipo(lineas, "andar") === andando, `tramos andando: ${andando}`);
  ok(await cuenta(".mapa-parada") === puntos.filter((x) => x.tipo !== "meta").length, "la lista tiene todas las paradas del mapa");
  ok(await esperarA(c, "caches.keys().then((k) => k.some((x) => x.startsWith('guaguas-mapa-')))", 30000), "el fondo se guarda en el móvil, en su propia caché");
  await foto("mapa_ruta");
  ok(await coloresFondo() > 20, `fondo con ${await coloresFondo()} colores distintos`);
  const a = await atribucion();
  ok(a.texto.includes("© OpenStreetMap") && a.texto.includes("Protomaps") && a.visible, `atribución visible: ${a.texto}`);
  await ev("[...document.querySelectorAll('.mapa-parada.bajada')].at(-1).click()");
  ok(await esperarA(c, "document.querySelector('.maplibregl-popup-content')?.textContent.startsWith('Baja aquí')", 5000), "tocar la bajada en la lista centra el mapa en ella");
  await quieto();
  ok(await ev("M.getZoom() >= 15.9"), "y acerca hasta nivel de calle");
  await foto("mapa_bajada");
  ok((await atribucion()).visible, "la atribución sigue visible al acercar");
  await ev("history.back()");
  ok(await esperarA(c, "!document.getElementById('vista-detalle').hidden", 5000), "atrás vuelve al detalle");

  ok(await abrirRuta("Auditorio-Santa Catalina 11:10"), "ruta de Municipales con trasbordo andando (2.º mapa)");
  await quieto();
  ok((await datosRuta("ruta")).every((x) => x.tipo !== "recta"), "sin tramos en línea recta");
  await foto("mapa_municipales");
  ok(await cuenta(".maplibregl-popup script, .maplibregl-popup img") === 0, "ventanas construidas como texto");
  ok(await cuenta(".mapa-encima") === 0, "trasbordo andando sin guaguas que se pisen: sin el botón de los roces");

  // Roces: 2 guaguas que van un rato por la misma carretera. El botón cambia cuál va encima
  if (CASOS.roce) {
    const [abajo, otra] = lineasDe(CASOS.roce);
    ok(await abrirRuta(CASOS.roce), `ruta ${lineasDe(CASOS.roce).join(" > ")} (la ${abajo} y la ${otra} se pisan)`);
    await quieto();
    const encima = () => ev(`(async () => { const d = await M.getSource('ruta').getData();
      return { chip: document.querySelector('.mapa-encima .chip-linea')?.textContent ?? null,
        arriba: [...new Set(d.features.filter((f) => f.properties.arriba).map((f) => f.properties.tramo))] }; })()`);
    const e0 = await encima();
    ok(e0.chip === abajo && e0.arriba.length === 0, `sin tocarlo, encima la anterior (orden automático): ${JSON.stringify(e0)}`);
    await foto("mapa_roce");
    await ev("document.querySelector('.mapa-encima').click()");
    const e1 = await encima();
    ok(e1.chip === otra && e1.arriba.length === 1, `al tocarlo, encima la ${otra}: ${JSON.stringify(e1)}`);
    await ev("document.querySelector('.mapa-encima').click()");
    const e2 = await encima();
    ok(e2.chip === abajo && e2.arriba.length === 1 && e2.arriba[0] !== e1.arriba[0], `otra vez, la ${abajo}: ${JSON.stringify(e2)}`);
    await foto("mapa_roce_otra_vez");
  }

  // Etiquetas que chocan: se ven las prioritarias y las demás vuelven al acercar
  ok(await abrirRuta(CASOS.trasbordo), "ruta con etiquetas");
  await quieto();
  await ev("M.jumpTo({ center: [-15.6, 28.0], zoom: 8 }); 0");
  await esperar(1500);
  const vistas = () => ev("M.queryRenderedFeatures({ layers: ['ruta-etiquetas'] }).map((f) => f.properties.tipo)");
  const lejos = await vistas();
  ok(lejos.some((x) => ["destino", "meta"].includes(x)) && lejos.length <= etiquetas.length, `de lejos se ven ${lejos.length} de ${etiquetas.length}: ${lejos}`);
  ok(await ev("JSON.stringify(M.getLayoutProperty('ruta-etiquetas', 'text-field')[2]).includes('corto')")
    && etiquetas.every((x) => x.corto && !/\d\d:\d\d/.test(x.corto)), `textos cortos, sin hora: ${etiquetas.map((x) => x.corto)}`);
  const cerca = await ev(`(async () => { const d = (await M.getSource('etiquetas').getData()).features; const ids = [];
    for (const f of d) { M.jumpTo({ center: f.geometry.coordinates, zoom: 17 }); await new Promise((r) => M.once('idle', () => r()));
      if (M.queryRenderedFeatures({ layers: ['ruta-etiquetas'] }).some((x) => x.properties.texto === f.properties.texto)) ids.push(f.properties.tipo); } return ids; })()`);
  ok(cerca.length === etiquetas.length, `de cerca se ven todas: ${cerca}`);
  // Ningún círculo de parada queda bajo una etiqueta: se mira su centro y 4 puntos de su borde
  for (const [centro, zoom] of [[[-15.6, 28.0], 9], [[-15.44, 28.1], 12], [null, 14], [null, 16]]) {
    if (centro) await ev(`M.jumpTo({ center: ${JSON.stringify(centro)}, zoom: ${zoom} }); 0`);
    else await ev(`M.getSource('etiquetas').getData().then((d) => { M.jumpTo({ center: d.features[0].geometry.coordinates, zoom: ${zoom} }); })`);
    await esperar(1500);
    const r = await ev(`(async () => { const RADIOS = { intermedia: 7, subida: 11 }, l = M.getCanvas(); let n = 0, tapados = [], choques = 0;
      for (const f of (await M.getSource('paradas').getData()).features) { const p = M.project(f.geometry.coordinates);
        if (p.x < 0 || p.y < 0 || p.x > l.clientWidth || p.y > l.clientHeight) continue;
        n++; const r = (RADIOS[f.properties.tipo] ?? 15) - 1;
        if ([[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].some(([a, b]) => M.queryRenderedFeatures([p.x + a, p.y + b], { layers: ['ruta-etiquetas'] }).length)) tapados.push(f.properties.tipo); }
      for (let x = 2; x < l.clientWidth; x += 6) for (let y = 2; y < l.clientHeight; y += 6)
        if (new Set(M.queryRenderedFeatures([x, y], { layers: ['ruta-etiquetas'] }).map((f) => f.properties.texto)).size > 1) choques++;
      return { n, tapados, choques }; })()`);
    ok(r.tapados.length === 0 && r.choques === 0, `zoom ${zoom}: ${r.n} círculos, tapados por etiquetas: ${r.tapados.length ? r.tapados : 0}; etiquetas encima de otras: ${r.choques}`);
  }

  // El recorrido no se corta con el dedo puesto: a vista de isla, de barrio y de calle, y al acercar
  ok(await abrirRuta(CASOS.trasbordo), "ruta larga para arrastrar");
  // Las flechas del sentido tapan píxeles de la línea (es lo que se mide): fuera mientras tanto
  ok(await ev("Promise.all([M.getSource('ruta-flechas').getData(), M.getSource('paradas').getData()]).then(([f, p]) => f.features.length >= p.features.length - 3)"),
    "la ruta lleva una flecha del sentido entre cada 2 paradas");
  await ev("M.setLayoutProperty('ruta-flechas', 'visibility', 'none'); 0");
  await quieto();
  for (const z of [null, 14, 16]) {
    if (z) { await ev(`(async () => { const f = (await M.getSource('ruta').getData()).features.find((x) => x.properties.tipo === 'guagua').geometry.coordinates; M.jumpTo({ center: f[Math.floor(f.length / 3)], zoom: ${z} }); })().then(() => 0)`); await quieto(); }
    // Referencia con el mapa quieto: en curvas cerradas el simplificado y los bordes tapan algún píxel
    await vigilar();
    await ev("new Promise((r) => { M.once('render', () => r()); M.triggerRepaint(); })");
    const base = (await finVigilar()).peor;
    await vigilar();
    const soltar = await arrastrar([[200, 250], [60, 150], [350, 380], [60, 380], [350, 150], [200, 250]]);
    const r = await finVigilar(); // antes de levantar el dedo
    await soltar();
    ok(r.cuadros > 15 && r.puntos > 100 && r.peor > base - 0.06 && r.peor > 0.85, `arrastrando a zoom ${(await ev("M.getZoom()")).toFixed(1)}, sin soltar: ${r.cuadros} fotogramas, en el peor el ${(100 * r.peor).toFixed(1)} % del recorrido visible está pintado (quieto, ${(100 * base).toFixed(1)} %)`);
    await quieto();
  }
  await vigilar();
  // essential: si no, con "reducir movimiento" del sistema salta sin animar
  for (const z of [10.5, 15]) await ev(`new Promise((r) => { M.once('moveend', () => r()); M.easeTo({ zoom: ${z}, duration: 1200, essential: true }); })`);
  const rz = await finVigilar();
  ok(rz.cuadros > 15 && rz.peor > 0.85, `alejando y acercando: ${rz.cuadros} fotogramas, en el peor el ${(100 * rz.peor).toFixed(1)} % pintado`);
  await ev("M.setLayoutProperty('ruta-flechas', 'visibility', 'visible'); 0");
  // Control: sin la capa, la comprobación de píxeles tiene que dar casi 0
  await ev("globalThis.opacidadRuta = ['ruta-guagua', 'ruta-borde'].map((c) => M.getPaintProperty(c, 'line-opacity')); "
    + "M.setPaintProperty('ruta-guagua', 'line-opacity', 0); M.setPaintProperty('ruta-borde', 'line-opacity', 0); 0");
  await quieto();
  await vigilar();
  await (await arrastrar([[200, 250], [150, 250], [200, 250]]))();
  const rc = await finVigilar();
  ok(rc.peor < 0.6, `control (recorrido oculto): ${(100 * rc.peor).toFixed(1)} %`);
  // Se vuelve a ver (lo que sigue usa este mapa, y sus capturas lo enseñan)
  await ev("['ruta-guagua', 'ruta-borde'].forEach((c, i) => M.setPaintProperty(c, 'line-opacity', opacidadRuta[i])); 0");
  // Volver a una zona ya vista no vuelve a pedir teselas
  await ev("M.jumpTo({ center: [-15.43, 28.12], zoom: 15 }); 0"); await quieto();
  await ev("M.jumpTo({ center: [-15.42, 28.11] }); 0"); await quieto();
  await vigilar();
  await ev("M.jumpTo({ center: [-15.43, 28.12] }); 0"); await quieto();
  const rt = await finVigilar();
  ok(rt.teselas === 0, `al volver a una zona ya vista se piden ${rt.teselas} cuadros`);

  // Sitios del fondo: tipos añadidos, hoteles solo de cerca, y ventana con los 2 botones
  const tipos = (z, centro = [-15.4325, 28.1275]) => ev(`(async () => { M.jumpTo({ center: ${JSON.stringify(centro)}, zoom: ${z} }); await new Promise((r) => M.once('idle', () => r()));
    const n = {}; for (const f of M.queryRenderedFeatures({ layers: ['sitios'] })) n[f.properties.kind] = (n[f.properties.kind] ?? 0) + 1;
    // Los 5 tipos salen de la capa propia (sitios.json): en la del fondo no deben repetirse
    n.repetidos_fondo = M.queryRenderedFeatures({ layers: ['pois'] }).filter((f) => ['hospital', 'mall', 'clinic', 'pharmacy', 'hotel'].includes(f.properties.kind)).length;
    // De los tipos con equivalente propio (FONDO_OCULTO), el fondo solo pinta los que no repiten uno
    // propio: mismo nombre sin tildes ni mayúsculas y a 200 m o menos
    const norma = (s) => String(s).normalize('NFD').replace(/\\p{Mn}/gu, '').toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, ' ').trim();
    const propios = M.querySourceFeatures('sitios').map((f) => [norma(f.properties.name), f.geometry.coordinates]);
    const metros = ([a, b], [c, d]) => Math.hypot((c - a) * 111320 * Math.cos(b * Math.PI / 180), (d - b) * 110540);
    const equivalentes = M.queryRenderedFeatures({ layers: ['pois'] }).filter((f) => ${JSON.stringify(FONDO_OCULTO)}.includes(f.properties.kind));
    n.mismo_nombre = equivalentes.filter((f) => propios.some(([nm, c]) => nm === norma(f.properties.name) && metros(c, f.geometry.coordinates) <= 200)).length;
    n.del_fondo = [...new Set(equivalentes.map((f) => f.properties.name))];
    return n; })()`);
  const t13 = await tipos(13.5), t155 = await tipos(15.5), t17 = await tipos(17);
  ok(!t13.repetidos_fondo && !t155.repetidos_fondo && !t17.repetidos_fondo, "los sitios no se repiten en la capa del fondo");
  ok(!t155.mismo_nombre && !t17.mismo_nombre, "el fondo no pinta ningún sitio con el nombre de uno de la capa propia a 200 m o menos");
  // Junto a una academia de inglés (no es un colegio propio; aquí ya no queda otro a la vista)
  const t17b = await tipos(17, [-15.43139, 28.1315]);
  ok(t17b.del_fondo.length > 0 && !t17b.mismo_nombre, `y sigue pintando los que no están en ella (zoom 17: ${t17b.del_fondo.slice(0, 4).join(", ")})`);
  for (const t of [t13, t155, t17]) delete t.del_fondo;
  ok((t13.hospital || t13.mall) && !t13.hotel && !t13.pharmacy, `sitios a zoom 13,5: ${JSON.stringify(t13)}`);
  ok(t155.pharmacy > 0 && !t155.hotel, `a zoom 15,5: farmacias ${t155.pharmacy}, clínicas ${t155.clinic ?? 0}, hoteles ${t155.hotel ?? 0}`);
  await ev("M.jumpTo({ center: [-15.4365, 28.1405], zoom: 17 }); 0"); await quieto();
  const hoteles = await ev("M.queryRenderedFeatures({ layers: ['sitios'] }).filter((f) => f.properties.kind === 'hotel').length");
  ok(hoteles > 0, `a zoom 17: ${hoteles} hoteles en Las Canteras (${JSON.stringify(t17)})`);
  await tipos(15.5);
  await foto("mapa_sitios");
  // Tu posición en el mapa (emulada, en un lugar público)
  await c.enviar("Browser.grantPermissions", { permissions: ["geolocation"], origin: BASE.slice(0, -1) });
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 30 });
  await ev("document.querySelector('.mapa-ubicacion').click()");
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1", 8000), "la posición se ve en el mapa");
  await quieto();
  await foto("mapa_posicion");
  ok(await ev("Math.abs(M.getCenter().lat - 28.1272) < 0.0005"), "y el mapa se centra en ella");
  // Paradas de la red: solo desde un zoom de calle; al tocar una, su tarjeta con las salidas
  await ev("M.jumpTo({ zoom: 14 }); 0"); await quieto();
  ok(await ev("M.queryRenderedFeatures({ layers: ['paradas-todas'] }).length === 0"), "a zoom 14 no se ven las paradas de la red");
  // Juan Carlos I (Hospital Dr. Negrín): 2 paradas del GTFS en el mismo punto y con el mismo nombre
  // (MUN:357 y MUN:945); si un sitio la tapa, otra cualquiera sin sitio encima
  const candidatas = [[-15.44438518, 28.11892357], [-15.4316, 28.1272], [-15.4300477, 28.14180285], [-15.41650267, 28.10281451]];
  let parada = null, centro = null;
  for (const [lon, lat] of candidatas) {
    centro = [lon, lat];
    await ev(`M.jumpTo({ center: [${lon}, ${lat}], zoom: 16.5 }); 0`); await quieto();
    parada = await ev(`(() => { const r = M.getCanvas().getBoundingClientRect(), fs = M.queryRenderedFeatures({ layers: ['paradas-todas'] });
      const capas = ['sitios', 'pois'].filter((c) => M.getLayer(c));
      // Tampoco una parada de la ruta abierta: al tocarla sale la suya
      const deRuta = (p) => M.queryRenderedFeatures([[p.x - 16, p.y - 16], [p.x + 16, p.y + 16]], { layers: ['ruta-paradas'] }).length > 0;
      const lejos = (f) => { const p = M.project(f.geometry.coordinates); return Math.hypot(p.x - r.width / 2, p.y - r.height / 2); };
      for (const f of fs.sort((a, b) => lejos(a) - lejos(b))) {
        const p = M.project(f.geometry.coordinates);
        if (p.x > 80 && p.x < r.width - 80 && p.y > 120 && p.y < r.height - 80 && !deRuta(p) && !M.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: capas }).length) {
          const juntas = fs.filter((q) => q.properties.nombre === f.properties.nombre && q.geometry.coordinates.join() === f.geometry.coordinates.join());
          // Con otra parada pegada, el mapa pregunta cuál (se prueba aparte)
          if (fs.some((q) => { const o = M.project(q.geometry.coordinates); return !juntas.includes(q) && Math.hypot(o.x - p.x, o.y - p.y) < 24; })) continue;
          return { x: r.left + p.x, y: r.top + p.y, ids: [...new Set(juntas.map((q) => q.properties.id))], nombre: f.properties.nombre, n: fs.length };
        } } return null; })()`);
    if (parada) break;
  }
  ok(!!parada, `a zoom 16,5 se ven las paradas de la red${parada ? `: ${parada.nombre} (${parada.ids.join(", ")}; ${parada.n} a la vista)` : ""}`);
  if (parada) {
    await c.enviar("Input.dispatchMouseEvent", { type: "mousePressed", x: parada.x, y: parada.y, button: "left", clickCount: 1 });
    await c.enviar("Input.dispatchMouseEvent", { type: "mouseReleased", x: parada.x, y: parada.y, button: "left", clickCount: 1 });
    ok(await esperarA(c, `document.querySelector('.parada-red .sitio-nombre')?.textContent === ${JSON.stringify(parada.nombre)}`, 5000), `tocar una parada abre su tarjeta: ${parada.nombre}`);
    ok(await esperarA(c, "!!document.querySelector('.parada-red .parada-lineas .chip-linea') && !document.querySelector('.parada-salidas').textContent.includes('Buscando')", 8000),
      "con sus líneas y las salidas calculadas");
    const t = await ev(`(() => { const s = document.querySelector('.parada-salidas');
      return { texto: s.textContent, filas: s.querySelectorAll('li').length, botones: [...document.querySelectorAll('.parada-red .sitio-botones button')].map((b) => b.getAttribute('aria-label')),
        estrella: !!document.querySelector('.parada-red .estrella-fav') }; })()`);
    ok(t.texto.includes("no en tiempo real") || t.texto.includes("No sale ninguna"), `y la nota de horas teóricas (${t.filas} líneas y destinos)`);
    ok(t.botones.join("|") === "Salir desde aquí|Ir hasta aquí" && t.estrella, "botones «Salir desde aquí», «Ir hasta aquí» y la estrella");
    ok(await ev(`(() => { const [a, b] = document.querySelectorAll('.parada-red .sitio-botones button'); const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return Math.abs(ra.top - rb.top) < 1 && ra.right <= rb.left && !!a.querySelector('svg'); })()`), "uno al lado del otro, con icono");
    await foto("mapa_parada");
    // Tocar una línea de la tarjeta: su recorrido en el mapa (desde la parada), la franja con
    // «Quitar», y la tarjeta cerrada
    const chip = await ev("(() => { const b = document.querySelector('.parada-red .parada-lineas button.chip-linea'); b?.click(); return b?.textContent ?? null; })()");
    ok(!!chip, `las líneas de la tarjeta se pueden tocar (${chip})`);
    ok(await esperarA(c, "M.getSource('linea-vista').getData().then((d) => d.features.some((f) => !f.properties.antes))", 15000),
      "tocar la línea dibuja su recorrido desde la parada");
    await quieto();
    const lv = await ev(`(async () => { const d = await M.getSource('linea-vista-paradas').getData();
      return { aqui: d.features.filter((f) => f.properties.tipo === 'aqui').length, paradas: d.features.length,
        pintada: M.queryRenderedFeatures({ layers: ['linea-vista'] }).length > 0, flechas: M.queryRenderedFeatures({ layers: ['linea-vista-flechas'] }).length,
        franja: document.querySelector('.mapa-linea .chip-linea')?.textContent, texto: document.querySelector('.mapa-linea-texto')?.textContent,
        tarjeta: !!document.querySelector('.parada-red') }; })()`);
    ok(lv.aqui >= 1 && lv.paradas > lv.aqui && lv.pintada && lv.flechas > 0 && lv.franja === chip && lv.texto?.startsWith("→ ") && !lv.tarjeta,
      `con sus paradas, la de la tarjeta marcada, flechas y la franja: ${JSON.stringify(lv)}`);
    // Orden de capas: la línea pedida, encima de las líneas de la ruta y bajo sus paradas
    const orden = await ev(`(() => { const ids = M.getStyle().layers.map((l) => l.id);
      return ['ruta-guagua', 'ruta-flechas', 'linea-vista', 'ruta-paradas', 'posicion-punto'].map((x) => ids.indexOf(x)); })()`);
    ok(orden.every((x, i) => x >= 0 && (i === 0 || x > orden[i - 1])), `la línea vista va sobre la ruta y bajo sus paradas: ${orden}`);
    await foto("mapa_linea");
    await ev("document.querySelector('.mapa-linea [aria-label=\"Quitar el recorrido de la línea\"]').click()");
    ok(await esperarA(c, "!document.querySelector('.mapa-linea') && M.getSource('linea-vista').getData().then((d) => d.features.length === 0)", 5000),
      "«Quitar» borra el recorrido y la franja");
    // Otra vez la tarjeta (el encuadre ha movido el mapa), para seguir
    await ev(`M.jumpTo({ center: ${JSON.stringify(centro)}, zoom: 16.5 }); 0`); await quieto();
    await c.enviar("Input.dispatchMouseEvent", { type: "mousePressed", x: parada.x, y: parada.y, button: "left", clickCount: 1 });
    await c.enviar("Input.dispatchMouseEvent", { type: "mouseReleased", x: parada.x, y: parada.y, button: "left", clickCount: 1 });
    ok(await esperarA(c, "!!document.querySelector('.parada-red .sitio-botones button')", 5000), "la tarjeta se vuelve a abrir");
    await ev("[...document.querySelectorAll('.parada-red .sitio-botones button')].find((b) => b.getAttribute('aria-label') === 'Salir desde aquí').click()");
    ok(await esperarA(c, `!document.getElementById('vista-inicio').hidden && document.getElementById('origen').value === ${JSON.stringify(parada.nombre)}`, 8000),
      "«Salir desde aquí» la pone de origen");
    // Con el destino de antes (paradas), busca y la consulta va en la URL: o = los stop_id de la parada
    const enUrl = `(() => { const o = new URLSearchParams(location.hash.slice(1)).get('o')?.split(',') ?? [];
      return o.length === ${parada.ids.length} && ${JSON.stringify(parada.ids)}.every((id) => o.includes(id)); })()`;
    ok(await esperarA(c, enUrl, 30000) && !(await ev("location.hash.includes('28.')")),
      `por su stop_id (todas las del mismo punto), sin coordenadas: ${parada.ids.join(", ")}`);
    // De vuelta al mapa (el de la última ruta, con «Mapa» de la barra), para seguir con los sitios
    await ev("document.querySelector('[data-seccion=\"mapa\"]').click()");
    ok(await esperarA(c, "!document.getElementById('vista-mapa').hidden && !!M.getSource('fondo') && M.queryRenderedFeatures({ layers: ['ruta-guagua'] }).length > 0", 15000), "y «Mapa» vuelve a la ruta");
    await ev("M.jumpTo({ center: [-15.4316, 28.1272], zoom: 16.5 }); 0"); await quieto();
  }
  // Una parada pegada a un sitio (como una cafetería junto a la parada): tocar entre los 2 deja
  // elegir en una ventana «¿Cuál?», y elegir la parada abre su tarjeta
  let pegados = null;
  for (const [lon, lat, z] of [[-15.4300477, 28.14180285, 16], [-15.4300477, 28.14180285, 16.5]]) {
    await ev(`M.jumpTo({ center: [${lon}, ${lat}], zoom: ${z} }); 0`); await quieto();
    pegados = await ev(`(() => { const r = M.getCanvas().getBoundingClientRect(), capas = ['sitios', 'pois'].filter((c) => M.getLayer(c));
      for (const f of M.queryRenderedFeatures({ layers: ['paradas-todas'] })) {
        const p = M.project(f.geometry.coordinates);
        if (p.x < 40 || p.x > r.width - 40 || p.y < 40 || p.y > r.height - 40) continue;
        // El sitio con nombre más cercano, a 20 px o menos
        const d = (g) => { const q = M.project(g.geometry.coordinates); return Math.hypot(q.x - p.x, q.y - p.y); };
        const s = M.queryRenderedFeatures([[p.x - 20, p.y - 20], [p.x + 20, p.y + 20]], { layers: capas })
          .filter((g) => g.properties.name && g.geometry.type === 'Point' && d(g) <= 20).sort((a, b) => d(a) - d(b))[0];
        if (!s) continue;
        const q = M.project(s.geometry.coordinates);
        return { x: r.left + (p.x + q.x) / 2, y: r.top + (p.y + q.y) / 2, parada: f.properties.nombre, sitio: s.properties.name };
      } return null; })()`);
    if (pegados) break;
  }
  ok(!!pegados, `hay una parada pegada a un sitio${pegados ? `: ${pegados.parada} y ${pegados.sitio}` : ""}`);
  if (pegados) {
    await c.enviar("Input.dispatchMouseEvent", { type: "mousePressed", x: pegados.x, y: pegados.y, button: "left", clickCount: 1 });
    await c.enviar("Input.dispatchMouseEvent", { type: "mouseReleased", x: pegados.x, y: pegados.y, button: "left", clickCount: 1 });
    ok(await esperarA(c, "document.querySelectorAll('.eleccion .eleccion-fila').length >= 2", 5000), "tocar entre una parada y un sitio pegados deja elegir");
    const filas = await ev("[...document.querySelectorAll('.eleccion .eleccion-fila')].map((b) => b.textContent)");
    ok(filas.some((t) => t.startsWith(pegados.parada) && t.endsWith("Parada")) && filas.some((t) => t.startsWith(pegados.sitio)), `con los 2: ${filas.join(" | ")}`);
    await foto("mapa_eleccion");
    await ev(`[...document.querySelectorAll('.eleccion .eleccion-fila')].find((b) => b.textContent === ${JSON.stringify(`${pegados.parada}Parada`)}).click()`);
    ok(await esperarA(c, `document.querySelector('.parada-red .sitio-nombre')?.textContent === ${JSON.stringify(pegados.parada)} && !document.querySelector('.eleccion')`, 5000),
      "elegir la parada abre su tarjeta");
    await ev("document.querySelector('.maplibregl-popup-close-button')?.click(); 0");
  }
  await ev("M.jumpTo({ center: [-15.4316, 28.1272], zoom: 16.5 }); 0"); await quieto();
  // Un sitio suelto (sin otro sitio ni parada bajo el dedo, 12 px): se abre directamente
  const sitio = await ev(`(() => { const r = M.getCanvas().getBoundingClientRect(), capas = ['sitios', 'pois', 'paradas-todas'].filter((c) => M.getLayer(c));
    const solo = (f, p) => new Set(M.queryRenderedFeatures([[p.x - 12, p.y - 12], [p.x + 12, p.y + 12]], { layers: capas })
      .filter((q) => q.geometry.type === 'Point' && (q.properties.name || q.properties.nombre)).map((q) => q.properties.name ?? q.properties.nombre)).size === 1;
    for (const f of M.queryRenderedFeatures({ layers: ['pois'] })) { const p = M.project(f.geometry.coordinates);
      if (f.properties.name && p.x > 60 && p.x < r.width - 60 && p.y > 60 && p.y < r.height - 60 && solo(f, p)) return { x: r.left + p.x, y: r.top + p.y, nombre: f.properties.name, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }; } return null; })()`);
  await c.enviar("Input.dispatchMouseEvent", { type: "mousePressed", x: sitio.x, y: sitio.y, button: "left", clickCount: 1 });
  await c.enviar("Input.dispatchMouseEvent", { type: "mouseReleased", x: sitio.x, y: sitio.y, button: "left", clickCount: 1 });
  ok(await esperarA(c, `document.querySelector('.sitio-nombre')?.textContent === ${JSON.stringify(sitio.nombre)}`, 5000), `tocar un sitio abre su ventana: ${sitio.nombre}`);
  await foto("mapa_sitio");
  // La ventana sigue el tema (antes era siempre blanca): mismo fondo que la lista del mapa
  ok(await ev(`(() => { const sup = getComputedStyle(document.querySelector('.mapa-lista')).backgroundColor;
    return getComputedStyle(document.querySelector('.maplibregl-popup-content')).backgroundColor === sup
      && getComputedStyle(document.querySelector('.sitio-botones button')).backgroundColor === sup; })()`), "la ventana del sitio y sus botones usan los colores del tema");
  await ev("[...document.querySelectorAll('.sitio-botones button')].find((b) => b.getAttribute('aria-label') === 'Ir hasta aquí').click()");
  ok(await esperarA(c, "!document.getElementById('vista-inicio').hidden && document.querySelectorAll('.ruta').length > 0 && !document.getElementById('btn-buscar').disabled", 30000), "«Ir hasta aquí» vuelve y calcula");
  ok(await ev(`document.getElementById('destino').value === ${JSON.stringify(sitio.nombre)}`), "con el sitio como destino");
  // Con el grafo peatonal, el tramo hasta el sitio es un camino por calles: los minutos andando
  // sin ≈ (aproximado). Las horas estimadas siguen llevando el suyo
  const aprox = await ev("[...document.querySelectorAll('.ruta .chip-andar')].map((c) => c.textContent).filter((x) => x.includes('≈'))");
  ok(aprox.length === 0, `el tramo andando va por calles (sin ≈)${aprox.length ? `: ${aprox.join(" | ")}` : ""}`);
  ok(await ev("!location.hash.includes('28.') && history.state?.vista === 'inicio'"), "las coordenadas no van en la URL");
  ok(await ev("document.querySelector('.mapa-ubicacion').getAttribute('aria-pressed') === 'false'"), "al salir del mapa se apaga el GPS");
  await ev("document.getElementById('btn-ubicacion').click()");
  ok(await esperarA(c, "document.getElementById('origen').value.startsWith('Mi ubicación')", 8000), "«Mi ubicación» como origen");
  await ev("document.getElementById('btn-buscar').click()");
  ok(await esperarA(c, "document.querySelectorAll('.ruta').length > 0 && !document.getElementById('btn-buscar').disabled && document.getElementById('estado').textContent === ''", 30000), "y calcula desde ella");
  await ev("document.querySelector('.ruta').click()");
  const salirDetalle = await ev("document.querySelector('.ruta').querySelector('.ruta-salir')?.textContent ?? null");
  await foto("detalle_posicion");
  // La lista de la ruta anterior sigue en la pantalla oculta hasta que llega la nueva: fuera
  await ev("document.querySelector('.mapa-lista')?.replaceChildren(); document.querySelector('.ver-mapa').click()");
  ok(await esperarA(c, "!!document.querySelector('.mapa-tramo')", 8000), "mapa: lista de tramos");
  // Primera fila: "Sal a las ..." (o "Vas justo: sal ya"), como en el detalle y sin el margen
  const salir = await ev("document.querySelector('.mapa-lista > .mapa-tramo')?.classList.contains('mapa-salir') ? document.querySelector('.mapa-salir').textContent.trim() : null");
  // (una ruta toda andando no lleva ninguno, ni aquí ni en el detalle)
  ok(salir === salirDetalle && (salir === null || /^(Sal a las \d\d:\d\d|Vas justo: sal ya)$/.test(salir)),
    `mapa: primera fila «${salir ?? "(sin «Sal a las»)"}», igual que en el detalle («${salirDetalle ?? "nada"}»)`);
  const andar = await ev("document.querySelector('.mapa-tramo:not(.mapa-salir)').textContent");
  ok(/Andar/.test(andar) && !andar.includes("≈") && !andar.includes("línea recta"), `mapa: andar desde la posición por calles (sin ≈ ni línea recta): ${andar}`);
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1", 8000), "con el permiso ya concedido, la posición sale sola al abrir el mapa");
  // Como en el WebView de la app nativa: navigator.permissions no dice "granted" aunque lo esté.
  // Al abrir una ruta la posición sale igual (antes solo salía al tocar el botón de centrar)
  const { identifier: comoWebView } = await c.enviar("Page.addScriptToEvaluateOnNewDocument",
    { source: "navigator.permissions.query = async () => ({ state: 'prompt' });" });
  ok(await abrirRuta(CASOS.cerca), "como en el WebView: ruta abierta");
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1", 8000),
    "como en el WebView (permiso sin «granted»): la posición sale sola al abrir la ruta");
  await c.enviar("Page.removeScriptToEvaluateOnNewDocument", { identifier: comoWebView });
  ok(await ev("M.queryRenderedFeatures({ layers: ['posicion-cono'] }).length === 0"), "sin rumbo (ni sensor ni GPS en marcha): solo el círculo, sin cono");
  // Brújula emulada: alpha 90 = la parte de arriba del móvil mira al oeste (rumbo 270)
  await ev("window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { alpha: 90, beta: 0, gamma: 0, absolute: true })); 0");
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-cono'] }).some((f) => Math.abs(f.properties.rumbo - 270) < 1)", 5000),
    "con deviceorientationabsolute sale el cono hacia el rumbo real (270)");
  await foto("mapa_posicion_cono");
  const vista = await ev("({ lat: M.getCenter().lat, lon: M.getCenter().lng, zoom: M.getZoom(), enVista: M.getBounds().contains([-15.4316, 28.1272]) })");
  ok(vista.enVista && Math.hypot(vista.lat - 28.1272, vista.lon + 15.4316) > 0.0005, `sin centrar el mapa en ella, que encuadra la ruta: ${JSON.stringify(vista)}`);
  await foto("mapa_posicion_sola");
  // Hacia dónde se VE el cono en pantalla: diferencia de píxeles con y sin cono a 22 px del punto,
  // en las 4 direcciones (se lee el lienzo WebGL justo al dibujar)
  const haciaDonde = () => ev(`(async () => {
    const [lon, lat] = M.queryRenderedFeatures({ layers: ['posicion-punto'] })[0].geometry.coordinates;
    const lee = () => new Promise((ok) => { M.once('render', () => {
      const gl = M.painter.context.gl, c = M.getCanvas(), pr = c.width / c.clientWidth, p = M.project([lon, lat]), r = {};
      for (const [k, dx, dy] of [['arriba', 0, -22], ['abajo', 0, 22], ['izquierda', -22, 0], ['derecha', 22, 0]]) {
        const px = new Uint8Array(4 * 25);
        gl.readPixels(Math.round((p.x + dx) * pr) - 2, Math.round(c.height - (p.y + dy) * pr) - 2, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, px);
        r[k] = px; }
      ok(r); }); M.triggerRepaint(); });
    const con = await lee(); M.setLayoutProperty('posicion-cono', 'visibility', 'none');
    const sin = await lee(); M.setLayoutProperty('posicion-cono', 'visibility', 'visible');
    const dif = Object.fromEntries(Object.keys(con).map((k) => [k, con[k].reduce((s, v, i) => s + Math.abs(v - sin[k][i]), 0)]));
    return { hacia: Object.entries(dif).sort((a, b) => b[1] - a[1])[0][0], dif }; })()`);
  await ev("M.jumpTo({ bearing: 0, center: M.queryRenderedFeatures({ layers: ['posicion-punto'] })[0].geometry.coordinates, zoom: 16 }); 0"); await quieto();
  const h0 = await haciaDonde();
  ok(h0.hacia === "izquierda", `mapa sin girar: el cono (rumbo 270, oeste) se ve hacia la izquierda: ${JSON.stringify(h0)}`);
  ok(await ev("document.querySelector('.mapa-brujula').hidden"), "sin girar: no hay brújula");
  // Giro con 2 dedos: 2 puntos que giran 40 grados alrededor del centro del mapa
  const giro = await ev(`(() => { const r = M.getCanvas().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const dedos = (g) => [-1, 1].map((s, id) => ({ id, x: giro.x + s * 80 * Math.cos(g * Math.PI / 180), y: giro.y + s * 80 * Math.sin(g * Math.PI / 180) }));
  await c.enviar("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: dedos(0) });
  for (let g = 4; g <= 40; g += 4) { await c.enviar("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: dedos(g) }); await esperar(16); }
  await c.enviar("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await quieto();
  const rumboMapa = await ev("M.getBearing()");
  ok(Math.abs(rumboMapa) > 10, `el mapa gira con 2 dedos (${rumboMapa.toFixed(1)} grados)`);
  ok(await esperarA(c, "!document.querySelector('.mapa-brujula').hidden", 3000), "girado: aparece la brújula");
  await ev("M.jumpTo({ bearing: 90 }); 0"); await quieto();
  const h90 = await haciaDonde();
  ok(h90.hacia === "abajo", `mapa girado 90 (este arriba): el cono sigue apuntando al oeste, hacia abajo: ${JSON.stringify(h90)}`);
  await foto("mapa_girado_cono");
  await ev("document.querySelector('.mapa-brujula').click()");
  ok(await esperarA(c, "M.getBearing() === 0 && document.querySelector('.mapa-brujula').hidden", 3000), "la brújula devuelve el norte arriba y se oculta");
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 40.4, longitude: -3.7, accuracy: 30 });
  await esperar(2000); // el GPS ya está encendido: que llegue la posición nueva
  await ev("document.querySelector('.mapa-ubicacion').click()");
  ok(await esperarA(c, "document.querySelector('.mapa-aviso').textContent.includes('fuera del mapa')", 8000), "fuera de la isla avisa");
  // «Recalcular desde aquí»: poco precisa, no; con buena precisión, vuelve al buscador y calcula
  // desde la posición (en un lugar público) hasta el mismo destino, saliendo ahora
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 300 });
  await esperar(2000);
  const destinoAntes = await ev("document.getElementById('destino').value");
  ok(await ev("!!document.querySelector('.mapa .mapa-recalcular')"), "el mapa de la ruta tiene «Recalcular desde aquí»");
  await ev("document.querySelector('.mapa-recalcular').click()");
  ok(await esperarA(c, "document.querySelector('.mapa-aviso').textContent.includes('poco precisa')", 3000) && await ev("!document.getElementById('vista-mapa').hidden"),
    "con la posición poco precisa (±300 m) no recalcula y lo dice");
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 30 });
  await esperar(2000);
  await ev("document.querySelector('.mapa-recalcular').click()");
  const minutos = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)); // hora "HH:MM" en minutos del día
  const ahoraHHMM = await ev("(() => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); })()");
  ok(await esperarA(c, "!document.getElementById('vista-inicio').hidden && document.querySelectorAll('.ruta').length > 0 && !document.getElementById('btn-buscar').disabled", 30000)
    && await ev(`document.getElementById('origen').value.startsWith('Mi ubicación') && document.getElementById('destino').value === ${JSON.stringify(destinoAntes)}`)
    && [0, 1, 1439].includes((minutos(await ev("document.getElementById('hora').value")) - minutos(ahoraHHMM) + 1440) % 1440) && (await ev("history.state?.nivel ?? 0")) === 0,
    `«Recalcular desde aquí»: buscador, desde Mi ubicación hasta ${destinoAntes}, saliendo ahora, y calcula`);
  ok(await ev("!location.hash.includes('28.')"), "recalcular: las coordenadas no van en la URL");
  ok(await abrirRuta(CASOS.directa), "se vuelve a abrir la ruta");
  // Sin permiso
  await c.enviar("Browser.resetPermissions");
  await c.enviar("Browser.setPermission", { permission: { name: "geolocation" }, setting: "denied", origin: BASE.slice(0, -1) });
  await ev("history.back()"); await esperar(400);
  await ev("document.getElementById('btn-ubicacion').click()");
  ok(await esperarA(c, "document.getElementById('estado').textContent.startsWith('No hay permiso')", 8000), "sin permiso, lo dice");

  // «Ir aquí» de favoritos abiertos desde el mapa: cierra el mapa y vuelve al buscador con el
  // favorito como destino y «Mi ubicación» como origen (posición emulada, en un lugar público)
  await c.enviar("Browser.grantPermissions", { permissions: ["geolocation"], origin: BASE.slice(0, -1) });
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 30 });
  await ev(`localStorage.setItem('guaguas.favoritos.v1', JSON.stringify({ version: 2, favoritos: [{ tipo: 'lugar', nombre: 'Sitio de prueba',
    lugar: { nombre: 'Sitio de prueba', punto: [28.1405, -15.4365] } }] })); 0`);
  ok(await abrirRuta(CASOS.directa), "favoritos: ruta abierta en el mapa");
  await ev("document.querySelector('#barra-inferior [data-seccion=favoritos]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-favoritos').hidden && history.state?.nivel === 1", 5000),
    "favoritos (barra inferior) desde el mapa: parte del buscador (nivel 1)");
  await ev("document.querySelector('#vista-favoritos .favorito-ir').click()");
  ok(await esperarA(c, `!document.getElementById('vista-inicio').hidden && document.getElementById('vista-mapa').hidden
    && document.getElementById('destino').value === 'Sitio de prueba' && document.getElementById('origen').value.startsWith('Mi ubicación')`, 10000),
  "«Ir aquí» desde el mapa: vuelve al buscador con el favorito como destino y «Mi ubicación» como origen");
  ok(await ev("(history.state?.vista ?? 'inicio') === 'inicio' && !document.body.classList.contains('modo-mapa')"), "y el mapa queda cerrado (atrás no vuelve a él)");
  // 2.º camino, con 1 pantalla más: mapa → fuentes → favoritos (nivel 4). Vuelve igual al buscador.
  await ev("document.getElementById('destino').value = ''; 0");
  ok(await abrirRuta(CASOS.directa), "favoritos (2.º camino): ruta abierta en el mapa");
  await ev("document.getElementById('btn-fuentes').click()");
  ok(await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 5000), "fuentes abiertas desde el mapa");
  await ev("document.querySelector('#barra-inferior [data-seccion=favoritos]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-favoritos').hidden && history.state?.nivel === 1", 5000),
    "favoritos (barra inferior) desde mapa → fuentes: parte del buscador (nivel 1)");
  await ev("document.querySelector('#vista-favoritos .favorito-ir').click()");
  ok(await esperarA(c, `!document.getElementById('vista-inicio').hidden && document.getElementById('vista-mapa').hidden
    && document.getElementById('destino').value === 'Sitio de prueba' && document.getElementById('origen').value.startsWith('Mi ubicación')`, 10000),
  "«Ir aquí» desde mapa → fuentes → favoritos: vuelve al buscador con el destino y «Mi ubicación»");
  ok(await ev("(history.state?.nivel ?? 0) === 0 && (history.state?.vista ?? 'inicio') === 'inicio'"), "y está en la entrada del buscador (nivel 0)");
  // "Mapa" (barra inferior) con una ruta ya abierta antes (CASOS.directa): vuelve a ella
  await ev("document.querySelector('#barra-inferior [data-seccion=mapa]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-mapa').hidden && !document.getElementById('mapa-contenido').classList.contains('sin-ruta') && document.querySelectorAll('.mapa-parada').length > 0", 15000),
    "Mapa con una ruta abierta antes: vuelve a esa ruta");
  ok(await ev("document.getElementById('titulo').textContent === 'Ruta en el mapa' && document.querySelector('#barra-inferior [data-seccion=mapa]').getAttribute('aria-current') === 'page' && history.state.ultima === true && history.state.nivel === 1"),
    "título «Ruta en el mapa», sección Mapa marcada y nivel 1");
  await ev("document.querySelector('#barra-inferior [data-seccion=inicio]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-inicio').hidden && (history.state?.nivel ?? 0) === 0", 5000), "Buscar vuelve al buscador");
  // Sin ninguna ruta abierta (app recién abierta): mapa sin ruta, sin lista, con la posición del GPS y centrado en ella
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false", 30000), "app recargada (sin ninguna ruta abierta)");
  await ev("document.querySelector('#barra-inferior [data-seccion=mapa]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-mapa').hidden && document.getElementById('mapa-contenido').classList.contains('sin-ruta')", 10000),
    "Mapa (barra inferior): mapa sin ruta");
  ok(await ev("document.getElementById('titulo').textContent === 'Mapa' && document.querySelector('#barra-inferior [data-seccion=mapa]').getAttribute('aria-current') === 'page'"),
    "título «Mapa» y la sección marcada");
  ok(await ev("getComputedStyle(document.querySelector('.mapa-lista')).display === 'none' && !document.querySelector('.seg-tarjeta')"), "sin lista ni tarjeta de avisos");
  ok(await esperarA(c, "import('./src/mapa.js').then((x) => x.mapaActual()?.getLayoutProperty('paradas-todas', 'icon-image') === 'parada-red')", 15000), "mapa sin ruta: todas las paradas con el icono normal");
  ok(await esperarA(c, `import('./src/mapa.js').then(async (x) => { const M = x.mapaActual(); if (!M) return false;
    const p = M.queryRenderedFeatures({ layers: ['posicion-punto'] }), c = M.getCenter();
    return p.length > 0 && Math.abs(c.lat - 28.1272) < 0.002 && Math.abs(c.lng + 15.4316) < 0.002 && M.getZoom() >= 15; })`, 15000),
    "con la posición del GPS, centrado en ella: " + JSON.stringify(await ev(`import('./src/mapa.js').then(async (x) => { const M = x.mapaActual();
      const c = M.getCenter(); return { n: M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length, lat: c.lat, lon: c.lng, z: M.getZoom(),
      aviso: document.querySelector('.mapa-aviso').textContent, boton: document.querySelector('.mapa-ubicacion')?.getAttribute('aria-pressed') }; })`)));
  ok(await ev("JSON.parse(JSON.stringify(history.state)).libre === true && history.state.nivel === 1"), "en el historial: mapa libre, nivel 1");
  // Tema: el botón de la barra superior cambia claro/oscuro y lo guarda; el mapa se rehace sin ruta
  const antes = await ev("document.documentElement.dataset.tema ?? 'auto'");
  await ev("document.getElementById('btn-tema').click()");
  const despues = await ev("document.documentElement.dataset.tema");
  ok(["claro", "oscuro"].includes(despues) && despues !== antes && (await ev("localStorage.getItem('guaguas.tema.v1')")) === despues,
    `botón de tema: ${antes} → ${despues}, guardado`);
  ok(await ev(`document.getElementById('btn-tema').getAttribute('aria-label') === (document.documentElement.dataset.tema === 'oscuro' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro')`),
    "aria-label del botón de tema");
  ok(await esperarA(c, "document.getElementById('mapa-contenido').classList.contains('sin-ruta') && !!document.querySelector('.mapa canvas')", 15000),
    "tras cambiar el tema sigue el mapa sin ruta");
  // De vuelta al tema de antes (2.º toque)
  await ev("document.getElementById('btn-tema').click(); 0");
  await ev("document.querySelector('#barra-inferior [data-seccion=inicio]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-inicio').hidden && (history.state?.nivel ?? 0) === 0", 5000), "Buscar vuelve al buscador (nivel 0)");
  await ev("localStorage.removeItem('guaguas.favoritos.v1'); 0");

  // Cambio de tema con una ruta abierta (botón de la barra superior): el mapa se crea de nuevo y
  // todo sigue igual (ruta, etiquetas, posición y cono, centro, zoom, giro y sitios). 2 casos: con
  // el mapa a la vista, y desde otra pantalla (fuentes) volviendo después al mapa.
  ok(await abrirRuta(CASOS.directa), "cambio de tema: ruta abierta en el mapa");
  // Posición emulada junto a la primera parada (pública) y encuadre ahí, de cerca y girado: la
  // ruta, sus etiquetas, la posición y sitios, a la vista
  const sube = await ev("M.getSource('paradas').getData().then((d) => d.features[0].geometry.coordinates)");
  await c.enviar("Emulation.setGeolocationOverride", { latitude: sube[1] + 0.0004, longitude: sube[0] + 0.0004, accuracy: 30 });
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1", 8000), "cambio de tema: posición en el mapa");
  const brujula = () => ev("window.dispatchEvent(new DeviceOrientationEvent('deviceorientationabsolute', { alpha: 90, beta: 0, gamma: 0, absolute: true })); 0");
  await brujula();
  await ev(`M.jumpTo({ center: [${sube[0] + 0.0004}, ${sube[1] + 0.0004}], zoom: 15.5, bearing: 25 }); 0`);
  await quieto();
  const foto9 = () => ev(`(async () => {
    const n = async (f) => (await M.getSource(f).getData()).features.length;
    const q = (capa) => M.queryRenderedFeatures({ layers: [capa] }).length;
    const c = M.getCenter();
    return { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), zoom: +M.getZoom().toFixed(2), giro: +M.getBearing().toFixed(1),
      ruta: await n('ruta'), paradas: await n('paradas'), etiquetas: await n('etiquetas'), sitios: await n('sitios'),
      etiquetasVistas: q('ruta-etiquetas') > 0, sitiosVistos: q('sitios') > 0, punto: q('posicion-punto'), cono: q('posicion-cono') }; })()`);
  const nuevoMapa = async () => {
    const hay = await esperarA(c, "(async () => { const m = (await import('./src/mapa.js')).mapaActual(); return !!m && m !== M && m.queryRenderedFeatures({ layers: ['ruta-guagua'] }).length > 0; })()", 45000);
    await ev(`import('./src/mapa.js').then((x) => { globalThis.M = x.mapaActual(); })`);
    await quieto();
    return hay;
  };
  const igual9 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const t0 = await foto9();
  ok(t0.ruta > 0 && t0.etiquetasVistas && t0.sitiosVistos && t0.punto === 1 && t0.cono === 1, `cambio de tema: antes, todo a la vista: ${JSON.stringify(t0)}`);
  await ev("document.getElementById('btn-tema').click()");
  ok(await nuevoMapa(), "tema cambiado con el mapa a la vista: el mapa se crea de nuevo");
  ok(await ev("M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1 && document.querySelector('.mapa-aviso').hidden"),
    "la posición sale ya (la última conocida), sin aviso de «Buscando tu posición…»");
  // El sensor de orientación manda varias lecturas por segundo: con la siguiente vuelve el cono
  await brujula();
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['sitios'] }).length > 0 && M.queryRenderedFeatures({ layers: ['posicion-cono'] }).length === 1", 8000), "sitios y cono dibujados");
  const t1 = await foto9();
  ok(igual9(t0, t1), `y sigue igual (ruta, etiquetas, posición, cono, centro, zoom, giro, sitios): ${JSON.stringify(t1)}`);
  await ev("document.getElementById('btn-fuentes').click()");
  ok(await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 5000), "fuentes abiertas");
  ok(await ev("!document.querySelector('input[name=tema]')"), "fuentes: sin la tarjeta de tema (va en la barra superior)");
  await ev("document.getElementById('btn-tema').click()");
  await ev("history.back()");
  ok(await nuevoMapa(), "tema cambiado en otra pantalla y vuelta al mapa: el mapa se crea de nuevo");
  // El GPS y la brújula se apagan fuera del mapa: al volver salen como al abrirlo (en el móvil la
  // brújula manda lecturas sin parar; aquí se emula 1)
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1", 8000), "la posición vuelve sola");
  await brujula();
  ok(await esperarA(c, "M.queryRenderedFeatures({ layers: ['sitios'] }).length > 0 && M.queryRenderedFeatures({ layers: ['posicion-cono'] }).length === 1", 8000), "sitios y cono dibujados");
  const t2 = await foto9();
  ok(igual9(t0, t2), `y sigue igual: ${JSON.stringify(t2)}`);

  // Solo Claro u Oscuro: la primera vez, el del sistema (y se guarda); después, siempre el último
  // elegido aunque el sistema cambie. Se recarga, porque el fondo se elige al crear el mapa.
  const fondoMapa = (t) => ev(`M.getPaintProperty('background', 'background-color') === globalThis.basemaps.namedFlavor('${t}').background`);
  await ev("localStorage.removeItem('guaguas.tema.v1'); 0");
  await c.enviar("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  ok(await abrirRuta("Auditorio-Santa Catalina 11:10"), "primera vez (sin tema guardado), con el sistema en oscuro: se abre");
  ok(await ev("document.documentElement.dataset.tema === 'oscuro' && localStorage.getItem('guaguas.tema.v1') === 'oscuro'"),
    "toma el tema del sistema (oscuro) y lo guarda");
  await quieto();
  ok(await fondoMapa("dark"), "y el mapa usa el estilo oscuro");
  await foto("mapa_tema_oscuro");
  await c.enviar("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await ev("document.getElementById('btn-tema').click()");
  ok(await ev("document.documentElement.dataset.tema === 'claro' && localStorage.getItem('guaguas.tema.v1') === 'claro' && getComputedStyle(document.body).backgroundColor === 'rgb(241, 243, 244)'"),
    "botón: Claro al momento y guardado");
  await ev("document.getElementById('btn-tema').click()");
  ok(await ev("localStorage.getItem('guaguas.tema.v1') === 'oscuro'"), "botón otra vez: Oscuro guardado");
  ok(await abrirRuta("Auditorio-Santa Catalina 11:10"), "con el sistema en claro, tras recargar, se abre una ruta");
  ok(await ev("document.documentElement.dataset.tema === 'oscuro'"), "tras recargar sigue en Oscuro, el último elegido (se aplica antes de pintar)");
  await quieto();
  ok(await fondoMapa("dark"), "y el mapa usa el estilo oscuro");
  await ev("document.getElementById('btn-tema').click()");
  ok(await nuevoMapa(), "a Claro con la ruta a la vista: el mapa se crea de nuevo");
  await foto("mapa_claro");
  ok(await coloresFondo() > 20, "tema claro: fondo dibujado");
  ok(await fondoMapa("light"), "tema claro: el mapa usa el estilo claro");

  // Cambio de tema mientras se lee el fondo (15 MB): lo que pidió el mapa anterior no toca el nuevo.
  // La lectura se alarga a 2 s, y el tema se cambia a mitad de la 1.ª
  await ev(`globalThis.leerBlob = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () {
    if (this.size > 1e6) await new Promise((r) => setTimeout(r, 2000)); return leerBlob.call(this); }; 0`);
  const sinFondo = "(async () => { const m = (await import('./src/mapa.js')).mapaActual(); return !!m && m !== M && !m.getSource('fondo'); })()";
  await ev("document.getElementById('btn-tema').click()");
  ok(await esperarA(c, sinFondo, 10000), "mapa creado, con su fondo aún leyéndose");
  await esperar(1000);
  await ev("import('./src/mapa.js').then((x) => { globalThis.M = x.mapaActual(); })");
  await ev("document.getElementById('btn-tema').click()");
  ok(await esperarA(c, sinFondo, 10000), "tema cambiado otra vez antes de que llegue");
  ok(await nuevoMapa(), "el último mapa acaba con su fondo");
  ok(await ev("document.querySelector('.mapa-aviso').hidden || !document.querySelector('.mapa-aviso').textContent.includes('aún no está')"), "sin el aviso de que el fondo no está en el móvil");
  ok(await ev("M.getPaintProperty('water', 'fill-color') === globalThis.basemaps.namedFlavor(document.documentElement.dataset.tema === 'oscuro' ? 'dark' : 'light').water"), "y con los colores de su tema");
  await ev("Blob.prototype.arrayBuffer = leerBlob; 0");

  // Demostración (botón "i"): la 12 con posiciones inventadas, sin GPS, sin guardar nada y sin
  // tocar la búsqueda ni la última ruta del usuario
  console.log("-- Demostración");
  // Nada más abrir la app, sin haber abierto antes ninguna ruta (los recorridos del mapa aún no
  // están cargados: el Worker los carga también para la demostración)
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false", 30000), "demostración: app recién abierta");
  await ev("document.getElementById('btn-fuentes').click()");
  await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 3000);
  await ev("[...document.querySelectorAll('#vista-fuentes button')].find((b) => b.textContent === 'Ver demostración').click()");
  ok(await esperarA(c, "document.querySelector('.mapa-tramo')?.textContent.includes('dirección Puerto')", 20000)
    && !(await ev("document.querySelector('.mapa-aviso')?.textContent.includes('No se pudo')")),
    `demostración nada más abrir la app, sin ninguna ruta abierta antes: ${await ev("document.querySelector('.mapa-aviso')?.textContent ?? ''")}`);
  await ev("history.back()");
  await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 3000);
  ok(await abrirRuta(CASOS.directa), "demostración: antes, una ruta del usuario");
  const destinoUsuario = await ev("document.getElementById('destino').value");
  const guardadoAntes = await ev("localStorage.getItem('guaguas.seguimiento.v1')");
  await ev("document.getElementById('btn-fuentes').click()");
  ok(await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 3000), "demostración: pantalla de fuentes");
  await ev("[...document.querySelectorAll('#vista-fuentes button')].find((b) => b.textContent === 'Ver demostración').click()");
  ok(await esperarA(c, "document.getElementById('titulo').textContent === 'Demostración' && document.querySelector('.mapa-tramo')?.textContent.includes('dirección Puerto')", 20000),
    "«Ver demostración»: la 12 dirección Puerto en el mapa, con el título «Demostración»");
  ok(await esperarA(c, "document.querySelector('.seg-fase')?.textContent === 'En la guagua'", 20000), "demostración: la guagua sale (posiciones inventadas)");
  ok(await esperarA(c, "import('./src/mapa.js').then((x) => x.mapaActual()?.queryRenderedFeatures({ layers: ['posicion-punto'] }).length === 1)", 8000),
    "demostración: la posición inventada se ve en el mapa");
  ok(await ev("!document.querySelector('.mapa-recalcular') && !!document.querySelector('.seg-avisarme')"), "demostración: con «Avisos» y sin «Recalcular»");
  await c.enviar("Runtime.evaluate", { expression: "document.querySelector('.seg-avisarme').click()", userGesture: true });
  ok(await ev("document.querySelector('.seg-avisarme').getAttribute('aria-pressed') === 'true'"), "demostración: «Avisos» se activa");
  await ev("history.back()");
  ok(await esperarA(c, "!document.getElementById('vista-fuentes').hidden", 3000), "demostración: atrás vuelve a fuentes");
  ok(await ev("import('./src/ubicacion.js').then((x) => x.fuenteSimulada() === null)"), "al salir, vuelve el GPS de verdad");
  ok(await ev("document.getElementById('viaje-en-curso').hidden"), "demostración: sin viaje en curso");
  ok(await ev(`localStorage.getItem('guaguas.seguimiento.v1') === ${JSON.stringify(guardadoAntes)}`), "demostración: no guarda horas de paso");
  ok(await ev(`document.getElementById('destino').value === ${JSON.stringify(destinoUsuario)}`), "demostración: la búsqueda del usuario sigue igual");
  await ev("document.querySelector('#barra-inferior [data-seccion=mapa]').click()");
  ok(await esperarA(c, "!document.getElementById('vista-mapa').hidden && !!document.querySelector('.mapa-tramo') && !document.querySelector('.mapa-tramo').textContent.includes('dirección Puerto')", 10000),
    "demostración: «Mapa» de la barra inferior sigue abriendo la ruta del usuario");
  await ev("history.back()");

  await esperarA(c, "!!navigator.serviceWorker.controller", 20000);
  const p0 = problemas(c);
  ok(p0.length === 0, `con conexión: sin errores ni infracciones de la CSP${p0.length ? ": " + p0.join(" || ") : ""}`);
  servidor.kill();
  await esperar(600);
  ok(!(await fetch(BASE).then(() => true).catch(() => false)), "servidor apagado (sin conexión real)");
  c.eventos.length = 0;
  ok(await abrirRuta(CASOS.directa), "sin conexión: la ruta se abre en el mapa");
  ok(await quieto(), "sin conexión: hay fondo, letra e iconos");
  await foto("mapa_sin_conexion");
  ok(await coloresFondo() > 20, `sin conexión: fondo con ${await coloresFondo()} colores distintos`);
  ok((await atribucion()).visible, "sin conexión: atribución visible");
  const r = await ev("fetch('lib/LICENCIAS.txt').then((x) => x.text()).then((t) => t.includes('MapLibre contributors') && t.includes('SIL OPEN FONT LICENSE'))");
  ok(r, "sin conexión: las licencias se pueden leer");
  const p = problemas(c);
  ok(p.length === 0, `sin errores ni infracciones de la CSP${p.length ? ": " + p.join(" || ") : ""}`);
} finally {
  chrome.kill();
  servidor.kill();
}
