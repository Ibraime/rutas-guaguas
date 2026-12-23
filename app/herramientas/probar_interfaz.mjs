// Prueba de la interfaz en Chrome sin ventana con toques reales: selector de hora (elegir,
// arrastrar, cancelar, "Ahora", botones siempre visibles), favoritos y casa (también la migración
// de la casa antigua) y mismo origen/destino.
// Comprueba también que no hay errores ni infracciones de la CSP.
// Uso (desde la raíz del proyecto): node app/herramientas/probar_interfaz.mjs [carpeta de capturas]

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { abrirChrome, esperar, esperarA, evaluar, laborableEnRango, problemas, servirPrueba } from "./cdp.mjs";

const PUERTO = 8773;
const BASE = `http://127.0.0.1:${PUERTO}/`;
const capturas = process.argv[2];
const ok = (cond, texto) => { console.log(`${cond ? "OK " : "MAL"} ${texto}`); if (!cond) process.exitCode = 1; };
const { servidor } = servirPrueba("interfaz", PUERTO);
const { chrome, c } = await abrirChrome(9334);

const ev = (x) => evaluar(c, x);
const clic = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const hora = () => ev("document.getElementById('hora').value");
const cifras = () => ev("[...document.querySelectorAll('.reloj-cifra')].map((b) => b.textContent).join(':')");
const clicTexto = (sel, t) => ev(`[...document.querySelectorAll('${sel}')].find((b) => b.textContent === '${t}').click()`);

/** Punto de la pantalla de una posición (grados, radio) de la esfera. */
const enPantalla = (grados, r) => ev(`(() => { const e = document.querySelector('.reloj-esfera');
  const a = ${grados} * Math.PI / 180;
  const p = new DOMPoint(100 + ${r} * Math.sin(a), 100 - ${r} * Math.cos(a)).matrixTransform(e.getScreenCTM());
  return { x: p.x, y: p.y }; })()`);
const toque = (type, p) => c.enviar("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });

/** Toque (1 punto) o arrastre (varios) sobre la esfera. */
async function tocar(...puntos) {
  const ps = [];
  for (const [g, r] of puntos) ps.push(await enPantalla(g, r));
  await toque("touchStart", ps[0]);
  for (const p of ps.slice(1)) await toque("touchMove", p);
  await toque("touchEnd");
  await esperar(60);
}

/** Escribe en un campo y espera las sugerencias. */
async function escribir(campo, texto) {
  // Se oculta la lista anterior, para no pulsar sugerencias de otra búsqueda
  await ev(`(() => { document.getElementById('sug-${campo}').hidden = true; const i = document.getElementById('${campo}'); i.value = '${texto}'; i.dispatchEvent(new Event('input')); })()`);
  await esperarA(c, `!document.getElementById('sug-${campo}').hidden`, 5000);
}

async function foto(nombre) {
  if (!capturas) return;
  const f = await c.enviar("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(capturas, `${nombre}.png`), Buffer.from(f.data, "base64"));
}

try {
  let arriba = false;
  for (let i = 0; i < 50 && !arriba; i++) { await esperar(200); arriba = await fetch(BASE).then((r) => r.ok).catch(() => false); }
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false", 30000), "app cargada");

  console.log("-- Selector de hora");
  await clic("#hora");
  ok(await ev("document.getElementById('dlg-reloj').open"), "se abre al tocar la hora");
  await foto("reloj_horas");
  await tocar([180, 54]);
  ok((await cifras()).startsWith("18:"), `toque en 18 (interior): ${await cifras()}`);
  ok(await ev("document.querySelector('.reloj-esfera').getAttribute('aria-label') === 'Minutos'"), "pasa sola a los minutos");
  await tocar([37 * 6, 82]);
  ok((await cifras()) === "18:35", `toque cerca del minuto 37 -> de 5 en 5: ${await cifras()}`);
  await tocar([35 * 6, 82], [36 * 6, 82], [37 * 6, 82]);
  ok((await cifras()) === "18:37", `arrastre hasta el minuto 37: ${await cifras()}`);
  await foto("reloj_minutos");
  await clicTexto(".reloj-accion", "Aceptar");
  ok((await hora()) === "18:37", `Aceptar deja ${await hora()}`);
  await clic("#hora");
  await tocar([0, 54]);
  await clicTexto(".reloj-accion", "Cancelar");
  ok((await hora()) === "18:37" && !(await ev("document.getElementById('dlg-reloj').open")), "Cancelar no cambia la hora");
  await clic("#hora");
  const antes = await ev("new Date().toTimeString().slice(0, 5)");
  await clicTexto(".reloj-ahora", "Ahora");
  const despues = await ev("new Date().toTimeString().slice(0, 5)");
  ok([antes, despues].includes(await cifras()), `Ahora pone la hora actual: ${await cifras()}`);
  await clicTexto(".reloj-accion", "Aceptar");
  ok(await ev("document.querySelectorAll('.reloj-accion').length") === 2, "solo 2 botones de acción");

  console.log("-- Botones dentro de la pantalla (ancho x alto, escala de letra del sistema)");
  let escalaSistema = true;
  for (const [w, h, escala] of [[412, 915, 1], [412, 915, 2], [360, 640, 1.5], [317, 704, 2], [275, 610, 2], [206, 458, 2], [640, 300, 1], [915, 412, 2]]) {
    await c.enviar("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
    await c.enviar("Emulation.setEmulatedOSTextScale", { scale: escala }).catch(() => { escalaSistema = false; });
    // Peor caso adicional: toda la letra base de la página multiplicada por la escala
    await ev(`document.documentElement.style.fontSize = '${16 * escala}px'; document.body.style.fontSize = '${16 * escala}px'`);
    await clic("#hora");
    await esperar(120);
    const r = await ev(`(() => { const q = (s) => [...document.querySelectorAll(s)];
      const malos = q('.reloj-accion, .reloj-ahora, .reloj-cifra').filter((b) => { const x = b.getBoundingClientRect();
        return !(x.width > 0 && x.left >= 0 && x.top >= 0 && x.right <= innerWidth + .5 && x.bottom <= innerHeight + .5
          && b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1); })
        .map((b) => b.textContent + ' ' + getComputedStyle(b).fontSize + ' ' + JSON.stringify(b.getBoundingClientRect()) + ' s=' + b.scrollWidth + 'x' + b.scrollHeight + ' c=' + b.clientWidth + 'x' + b.clientHeight);
      const e = document.querySelector('.reloj-esfera').getBoundingClientRect();
      return { bien: malos.length === 0, malos, vw: innerWidth, vh: innerHeight, esfera: Math.round(Math.min(e.width, e.height)) }; })()`);
    ok(r.bien && r.esfera >= 90, `${w}x${h} letra x${escala}: botones enteros en pantalla, esfera de ${r.esfera} px${r.bien ? "" : ` | ventana ${r.vw}x${r.vh}: ${r.malos.join(" || ")}`}`);
    if (w === 317) await foto("reloj_letra_grande");
    await clicTexto(".reloj-accion", "Cancelar");
  }
  console.log(`    escala de letra del sistema emulada por Chrome: ${escalaSistema ? "sí" : "NO disponible (solo letra base)"}`);
  await ev("document.documentElement.style.fontSize = ''; document.body.style.fontSize = ''");
  await c.enviar("Emulation.setEmulatedOSTextScale", { scale: 1 }).catch(() => {});
  await c.enviar("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 2, mobile: true });

  console.log("-- Favoritos, casa y mismo lugar");
  ok(await ev("document.getElementById('btn-ir-casa').hidden"), "sin casa marcada, no sale «Ir a casa»");
  await escribir("origen", "isla perdida");
  await clic("#sug-origen button");
  ok(!(await ev("document.querySelector('[data-guardar=origen]').hidden")), "parada elegida: aparece Guardar");
  await clic("[data-guardar=origen]");
  ok(await esperarA(c, "document.getElementById('dlg-nombre').open", 3000), "Guardar abre el diálogo del nombre");
  await clic("#btn-nombre-ok");
  ok(await esperarA(c, "document.querySelector('[data-guardar=origen]').getAttribute('aria-pressed') === 'true'", 3000)
    && await ev("document.querySelector('[data-guardar=origen]').textContent === '' && document.querySelector('[data-guardar=origen]').getAttribute('aria-label').startsWith('Guardado en favoritos')"),
    "tras guardar: estrella llena, sin texto y con aria-label");
  await clic("#barra-inferior [data-seccion=favoritos]");
  ok(await ev("document.querySelector('#barra-inferior [data-seccion=favoritos]').getAttribute('aria-current') === 'page'"), "barra inferior: Favoritos marcado");
  ok(await esperarA(c, "!document.getElementById('vista-favoritos').hidden", 3000), "se abre la pantalla de favoritos");
  ok(await ev("document.querySelectorAll('#vista-favoritos .favorito-casa').length === 1 && document.querySelector('#vista-favoritos .favorito-casa').getAttribute('aria-pressed') === 'false'"),
    "sin casa: el favorito tiene el icono de casa vacío");
  ok(await ev("!document.getElementById('vista-favoritos').textContent.includes('Ninguno') && document.querySelector('#vista-favoritos .favorito-ir').textContent === ''"),
    "sin «Ninguno es mi casa»; «Ir aquí» es un icono");
  await clic("#vista-favoritos .favorito-casa");
  ok(await esperarA(c, "document.querySelector('#vista-favoritos .favorito-casa')?.getAttribute('aria-pressed') === 'true'", 3000), "tocar el icono la marca como casa (lleno)");
  await foto("favoritos");
  await ev("history.back()");
  ok(await esperarA(c, "document.getElementById('vista-favoritos').hidden", 3000), "atrás vuelve al buscador");
  ok(await ev("[...document.querySelectorAll('[data-casa]')].every((b) => b.hidden)"), "Casa no se muestra en ningún campo si ya es el origen");
  await foto("mismo_lugar_casa");
  await escribir("destino", "isla perdida");
  ok(!(await ev("document.getElementById('sug-destino').textContent.includes('ya es el')")), "Casa, ya elegida de origen, no está en las sugerencias: "
    + await ev("document.getElementById('sug-destino').textContent"));
  // Otro lugar ya elegido (no es la casa) sigue en la lista, desactivado y con el motivo
  await escribir("origen", "Las Arenas");
  await clic("#sug-origen button");
  await escribir("destino", "Las Arenas");
  ok(await ev("document.querySelector('#sug-destino button').disabled"), "otro lugar ya elegido: desactivado");
  await clic("#sug-destino button");
  ok(!(await ev("document.getElementById('destino').classList.contains('elegido')")), "tocarlo no lo elige");
  await escribir("origen", "isla perdida");
  await clic("#sug-origen button");
  await escribir("destino", "Las Arenas");
  await clic("#sug-destino button");
  ok(!(await ev("document.querySelector('[data-guardar=destino]').hidden")) && await ev("document.getElementById('destino').classList.contains('elegido')"),
    "otro lugar sí se elige y se puede guardar");
  const url = await ev(`(() => { const q = new URLSearchParams({ o: 'MUN:20', on: 'A', d: 'MUN:20', dn: 'A', f: '2026-12-03', h: '99:99' }); return '#' + q; })()`);
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE + url });
  ok(await esperarA(c, "document.getElementById('estado').textContent.includes('mismo lugar')", 20000), "URL con el mismo lugar 2 veces: aviso claro");
  ok(/^\d\d:\d\d$/.test(await hora()) && (await hora()) !== "99:99", `hora inválida en la URL: se ignora (${await hora()})`);
  ok(!(await ev("document.querySelector('[data-casa=origen]').hidden")), "la casa sigue guardada tras recargar");
  ok(await ev("document.getElementById('btn-ir-casa').hidden"), "con algo escrito en el buscador, no sale «Ir a casa»");
  // Buscador vacío: «Ir a casa» y solo el chip «Casa» de origen (el de destino haría lo mismo)
  await ev("for (const id of ['origen', 'destino']) { const e = document.getElementById(id); e.value = ''; e.dispatchEvent(new Event('input')); }");
  ok(await ev("!document.getElementById('btn-ir-casa').hidden && !document.querySelector('[data-casa=origen]').hidden && document.querySelector('[data-casa=destino]').hidden"),
    "buscador vacío con casa: «Ir a casa» y «Casa» solo en el origen (2 botones, no 3)");
  await ev("const e = document.getElementById('destino'); e.value = 'x'; e.dispatchEvent(new Event('input'));");
  ok(await ev("document.getElementById('btn-ir-casa').hidden && !document.querySelector('[data-casa=destino]').hidden"),
    "al escribir, «Ir a casa» se va y vuelve el chip «Casa» del destino");

  console.log("-- Migración de la casa de la versión anterior");
  await ev("localStorage.removeItem('guaguas.favoritos.v1'); localStorage.setItem('guaguas.casa.v1', JSON.stringify({ ids: ['MUN:20'], nombre: 'Casa antigua' }))");
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false", 30000), "app recargada");
  ok(!(await ev("document.querySelector('[data-casa=origen]').hidden")), "la casa antigua sale como Casa");
  ok(await ev("localStorage.getItem('guaguas.casa.v1') === null && JSON.parse(localStorage.getItem('guaguas.favoritos.v1')).favoritos[0].casa === true"),
    "pasa a favorito marcado como casa y la clave antigua se borra");
  ok(await ev("JSON.parse(localStorage.getItem('guaguas.favoritos.v1')).version === 2"), "se guarda con la versión 2 del esquema");
  // «Ir aquí» desde el menú principal (buscador → favoritos, nivel 1): también pone «Mi ubicación»
  // como origen (posición emulada, en un lugar público)
  await c.enviar("Browser.grantPermissions", { permissions: ["geolocation"], origin: BASE.slice(0, -1) });
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 30 });
  await clic("#barra-inferior [data-seccion=favoritos]");
  ok(await esperarA(c, "!document.getElementById('vista-favoritos').hidden && history.state?.nivel === 1", 3000), "favoritos desde el buscador: nivel 1");
  await clic("#vista-favoritos .favorito-ir");
  ok(await esperarA(c, `document.getElementById('vista-favoritos').hidden && document.getElementById('destino').value === 'Casa antigua'
    && document.getElementById('origen').value.startsWith('Mi ubicación') && (history.state?.nivel ?? 0) === 0`, 10000),
    "«Ir aquí» lo pone como destino, «Mi ubicación» como origen y vuelve al buscador");
  // Con el móvil fuera de la isla (Madrid), lo dice y no toca el origen que había
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 40.4168, longitude: -3.7038, accuracy: 30 });
  await esperar(5500); // la posición anterior vale 5 s (maximumAge)
  const origenAntes = await ev("document.getElementById('origen').value");
  await clic("#btn-ubicacion");
  ok(await esperarA(c, "document.getElementById('estado').textContent.includes('fuera de Gran Canaria')", 8000)
    && await ev("document.getElementById('origen').value") === origenAntes, "fuera de Gran Canaria: avisa y no pone la posición de origen");
  // La hora del buscador al volver a la app: la que puso la app se renueva si ya es vieja; la que se
  // elige a mano no. adelantar(): el reloj de la página, tantos minutos por delante del del PC
  console.log("-- Fecha y hora al volver a la app");
  await ev("globalThis.DateReal = Date; 0");
  const adelantar = (min) => ev(`{ const D = DateReal; globalThis.Date = class extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + ${min} * 60000); }
    static now() { return D.now() + ${min} * 60000; } }; document.dispatchEvent(new Event('visibilitychange')); }`);
  const puesta = () => ev("document.getElementById('fecha').value + ' ' + document.getElementById('hora').value");
  const deAhora = (min) => ev(`(() => { const d = new DateReal(DateReal.now() + ${min} * 60000), p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); })()`);
  await clic("#btn-ahora");
  const recien = await puesta();
  await adelantar(2);
  ok(await puesta() === recien, `vuelta a los 2 min: no cambia (${recien})`);
  await adelantar(26 * 60);
  ok(await puesta() === await deAhora(26 * 60), `vuelta al día siguiente: la fecha y la hora de ahora (${await puesta()})`);
  await ev("{ const f = document.getElementById('fecha'); f.value = '2026-12-31'; f.dispatchEvent(new Event('input')); }");
  const aMano = await puesta();
  await adelantar(52 * 60);
  ok(await puesta() === aMano, `con la fecha elegida a mano no cambia (${aMano})`);
  await clic("#btn-ahora");
  await clic("#hora");
  await clicTexto(".reloj-accion", "Aceptar");
  const enReloj = await puesta();
  await adelantar(78 * 60);
  ok(await puesta() === enReloj, `con la hora elegida en el reloj, tampoco (${enReloj})`);
  await clic("#btn-ahora");
  await adelantar(78 * 60 + 2);
  await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1272, longitude: -15.4316, accuracy: 30 });
  await clic("#barra-inferior [data-seccion=favoritos]");
  await esperarA(c, "!document.getElementById('vista-favoritos').hidden", 3000);
  await clic("#vista-favoritos .favorito-ir");
  await esperarA(c, "document.getElementById('vista-favoritos').hidden", 5000);
  ok(await puesta() === await deAhora(78 * 60 + 2), "«Ir aquí» pone la hora de ahora aunque hayan pasado solo 2 min");
  await ev("globalThis.Date = DateReal; 0");
  await c.enviar("Emulation.clearGeolocationOverride");
  await c.enviar("Browser.resetPermissions");
  ok(await ev("['btn-ubicacion', ...[...document.querySelectorAll('[data-casa]')].map((b) => b.id)].length && document.getElementById('btn-ubicacion').textContent === ''"
    + " && [...document.querySelectorAll('[data-casa]')].every((b) => b.textContent === '' && b.getAttribute('aria-label'))"
    + " && document.getElementById('btn-ubicacion').getAttribute('aria-label')"), "buscador: Mi ubicación y Casa, solo con icono (y aria-label)");
  // Con 2 favoritos y uno es la casa, el icono de casa solo sale en ese; al quitarla, en los 2
  await ev(`(() => { const d = JSON.parse(localStorage.getItem('guaguas.favoritos.v1'));
    d.favoritos.push({ ...d.favoritos[0], nombre: 'Otro', lugar: { ...d.favoritos[0].lugar, ids: ['MUN:1'], nombre: 'Otro' }, casa: undefined });
    localStorage.setItem('guaguas.favoritos.v1', JSON.stringify(d)); })()`);
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE });
  ok(await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false", 30000), "app recargada con 2 favoritos");
  await clic("#barra-inferior [data-seccion=favoritos]");
  ok(await esperarA(c, "document.querySelectorAll('#vista-favoritos .favorito').length === 2", 3000)
    && await ev("[...document.querySelectorAll('#vista-favoritos .favorito-casa')].map((b) => b.getAttribute('aria-pressed')).join() === 'true'"),
    "con casa: el icono solo sale en la casa");
  await clic("#vista-favoritos .favorito-casa");
  ok(await esperarA(c, "[...document.querySelectorAll('#vista-favoritos .favorito-casa')].map((b) => b.getAttribute('aria-pressed')).join() === 'false,false'", 3000),
    "tocar la casa la quita: el icono vacío sale en los 2");
  // Importar una copia con los mismos sitios y la casa marcada: no añade nada, pero la casa vuelve y se guarda
  await ev(`(() => { const d = JSON.parse(localStorage.getItem('guaguas.favoritos.v1')); d.favoritos[1].casa = true;
    const t = new DataTransfer(), i = document.querySelector('#vista-favoritos input[type=file]');
    t.items.add(new File([JSON.stringify({ app: 'guaguas', tipo: 'favoritos', version: 2, favoritos: d.favoritos })], 'copia.json', { type: 'application/json' }));
    i.files = t.files; i.dispatchEvent(new Event('change')); })()`);
  ok(await esperarA(c, "document.getElementById('favoritos-estado').textContent.includes('Tu casa: «Otro»')", 3000)
    && await ev("JSON.parse(localStorage.getItem('guaguas.favoritos.v1')).favoritos.map((f) => !!f.casa).join() === 'false,true'"),
    "importar una copia marca la casa aunque el sitio ya estuviera guardado");
  await ev("history.back()");
  await esperarA(c, "document.getElementById('vista-favoritos').hidden", 3000);
  // Sugerencias: con el campo vacío salen los favoritos (como mucho 5); con un texto que no coincide, ninguno
  await escribir("origen", "zzzz");
  ok(await ev("!document.querySelector('#sug-origen .sug-icono.favorito')"), "texto que no coincide con ningún favorito: no sale ninguno");

  console.log("-- Tarjetas con horas y plan B (del Mercado de Vegueta a Informática, un miércoles laborable a las 11:10)");
  await escribir("destino", "Las Arenas");
  await clic("#sug-destino button");
  const consulta = await ev(`(() => { const q = new URLSearchParams(location.hash.slice(1)); q.set('o', 'MUN:895'); q.set('on', 'Mercado de Vegueta'); q.set('d', 'MUN:605'); q.set('dn', 'Informática'); q.set('f', '${laborableEnRango(3)}'); q.set('h', '11:10'); return '#' + q; })()`);
  await c.enviar("Page.navigate", { url: "about:blank" });
  await esperar(200);
  await c.enviar("Page.navigate", { url: BASE + consulta });
  ok(await esperarA(c, "document.querySelectorAll('.tarjeta-ruta').length >= 2", 30000), "salen las tarjetas");
  const horas = (n) => ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.opcion-hora')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim() + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' | ')`);
  const lineasT = (n) => ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.ruta .chip-linea')].map((x) => x.textContent).join('+')`);
  ok(await lineasT(0) === "25" && /^10:59 anterior \| 11:14 llega 11:25\* \| 11:29 .* \| 11:44 /.test(await horas(0)), `1.ª tarjeta, la 25: ${await horas(0)}`);
  // La de la 91: su posición depende de los operadores de los datos
  const n = await ev("[...document.querySelectorAll('.tarjeta-ruta')].findIndex((t) => t.querySelector('.ruta .chip-linea')?.textContent === '91')");
  ok(n > 0 && /^11:02 anterior \| 11:14 .*\* \| 11:25 .* \| 11:37 /.test(await horas(n)), `tarjeta ${n + 1}, la 91: ${await horas(n)}`);
  ok(await ev("getComputedStyle(document.querySelector('.opcion-hora.anterior .opcion-valor')).color !== getComputedStyle(document.querySelector('.opcion-hora.siguiente .opcion-valor')).color"), "la anterior, en gris");
  await foto("tarjetas_horas");
  ok(await ev(`!document.querySelectorAll('.tarjeta-ruta')[${n}].closest('.grupo-rutas').querySelector('.mas-formas')`), "sus trasbordos no se repiten debajo de la tarjeta");
  const trasb = await ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.opcion-trasbordo .chip-linea')].map((x) => x.textContent).join()`);
  ok(trasb.split(",").includes("26") && trasb.split(",").includes("48"), `trasbordos de la 91: ${trasb}`);
  // Con más de un operador, un grupo por cada uno: cerrados, con las líneas de sus 2 mejores a la vista
  const grupos = () => ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.grupo-trasbordos')].map((b) => b.querySelector('.grupo-nombre').textContent.split(' ')[0] + ':' + b.getAttribute('aria-expanded') + ':' + (b.nextElementSibling.getBoundingClientRect().height > 0)).join()`);
  const red = JSON.parse(readFileSync("datos/app/red.json", "utf-8"));
  const operadores = red.operadores.length > 1 ? Object.entries(red.operadores_info).filter(([id]) => red.operadores.includes(id)).map(([id, o]) => ({ id, ...o })) : [];
  const esperados = (abierto) => operadores.map((o) => `${o.corto}:${abierto}:${abierto}`).join();
  ok(await grupos() === esperados(false), `grupos de trasbordos, cerrados: ${await grupos()}`);
  const mejores = await ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.grupo-trasbordos')].map((b) => [...b.querySelectorAll('.grupo-mejor')].map((x) => x.textContent).join('+')).join(' / ')`);
  ok(new RegExp(`^${operadores.map((o) => `${o.prefijo}[^ +/]+\\+${o.prefijo}[^ +/]+`).join(" / ")}$`).test(mejores), `con las 2 mejores de cada uno: ${mejores}`);
  await foto("tarjetas_grupos_cerrados");
  for (const k of operadores.keys()) await ev(`document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.grupo-trasbordos')[${k}].click()`);
  ok(await grupos() === esperados(true), `se despliegan al tocarlos: ${await grupos()}`);
  await ev(`[...document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.opcion-trasbordo')].find((b) => b.querySelector('.chip-linea').textContent === '26').click()`);
  const llega = () => ev(`document.querySelectorAll('.tarjeta-ruta')[${n}].querySelector('.ruta-horas').textContent`);
  const antes26 = await llega();
  await ev(`document.querySelectorAll('.tarjeta-ruta')[${n}].querySelectorAll('.opcion-hora')[3].click()`);
  // Se sale a las 11:33: la 91 de las 11:37 se coge a 4 min andando
  ok(await lineasT(n) === "91+26" && (await llega()) !== antes26 && (await llega()).startsWith("11:33"), `al tocar otra hora se recalcula: ${antes26} -> ${await llega()}`);
  ok(await grupos() === esperados(true), "y los grupos abiertos siguen abiertos");
  ok(await ev("[...document.querySelectorAll('.opcion-hora, .opcion-trasbordo')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + .5 && b.scrollWidth <= b.clientWidth + 1; })"), "los botones caben en la pantalla");
  await foto("tarjetas_91_26");
  await ev(`document.querySelectorAll('.tarjeta-ruta')[${n}].querySelector('.ruta').click()`);
  ok(await ev("!document.getElementById('vista-detalle').hidden && document.getElementById('vista-detalle').textContent.includes('11:37')"), "el detalle abre la hora elegida");

  console.log("-- Filtro de operador: solo si hay más de uno, y el de un enlace guardado se respeta");
  const filtro = () => ev("[document.getElementById('fila-operador').hidden, document.getElementById('op-operador').value, ...[...document.getElementById('op-operador').options].map((x) => x.value)].join()");
  for (const op of [...operadores.map((o) => o.id), "otro_que_no_esta"]) {
    await c.enviar("Page.navigate", { url: "about:blank" });
    await esperar(200);
    await c.enviar("Page.navigate", { url: `${BASE}${consulta}&op=${op}` });
    await esperarA(c, "document.getElementById('btn-buscar')?.disabled === false && !document.getElementById('resultados').hidden", 30000);
    const elegido = operadores.some((o) => o.id === op) ? op : "ambos";
    const esperado = operadores.length ? ["false", elegido, "ambos", ...operadores.map((o) => o.id)].join() : "true,ambos,ambos";
    ok(await filtro() === esperado, `enlace con op=${op}: ${await filtro()}`);
  }

  const p = problemas(c);
  ok(p.length === 0, `sin errores ni infracciones de la CSP${p.length ? ": " + p.join(" || ") : ""}`);
} finally {
  chrome.kill();
  servidor.kill();
}
