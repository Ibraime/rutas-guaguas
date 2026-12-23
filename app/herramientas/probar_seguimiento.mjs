// Prueba en Chrome del seguimiento en ruta con el modo de simulación (solo desarrollo): sirve la
// app con `servir_app --desarrollo`, abre la 12 (San Telmo -> Castillo de La Luz) con ?simular= el
// trayecto INVENTADO de app/tests/datos/ (gpx_sintetico.mjs: viernes 22/01/2027, 2 min adelantado,
// con error de GPS y cortado a 100 m del destino; la consulta es de otro viernes, FECHA, al que se
// trasladan sus horas; a x40, RITMO, unos 25 s) y comprueba la lista,
// el mapa (lo recorrido y las paradas pasadas, más claros), la tarjeta flotante con los 2 avisos
// de bajada y la llegada sin señal (texto, color y posición), la vibración y la CSP.
// Comprueba también que sin --desarrollo la simulación no existe.
// Con --nativo, la página cree estar en la app nativa (un window.Capacitor falso con los plugins
// BackgroundGeolocation, Nativo y Haptics, inyectado antes de cargar): diálogo de ajustes del primer uso,
// sin la nota de la pantalla bloqueada, sin Service Worker, GPS en segundo plano con la
// notificación "Siguiendo tu viaje en la 12" con los avisos encendidos solos al esperar en la
// parada, avisos de bajada siempre como notificación (también con la app delante), registro del
// viaje, "Probar aviso" y estado de los canales en el diálogo, y apagado al llegar; y la copia
// de los favoritos con los selectores de documentos de Android (importar y exportar) y atajo "Ir a casa".
//
// Uso (desde la raíz del proyecto): node app/herramientas/probar_seguimiento.mjs [--nativo]

import { abrirChrome, esperar, esperarA, evaluar, laborableEnRango, problemas, servirPrueba } from "./cdp.mjs";

const PUERTO = 8776, PUERTO_NORMAL = 8777;
const GPX = "l12_san_telmo_castillo.gpx";
const FECHA = laborableEnRango(5);
// Ritmo de la simulación: 15 min de trayecto en unos 22 s. La fase más corta, "Esperando la guagua"
// (60 s del trayecto), dura así 1,5 s: sobra para comprobarla (se hace en 0,1 s)
const RITMO = 40;
const CONSULTA = `#${new URLSearchParams({ o: "MUN:3", on: "Origen", d: "MUN:31", dn: "Destino", f: FECHA, h: "11:00" })}`;
const NATIVO = process.argv.includes("--nativo");
// Capacitor falso: anota las llamadas en window.__nativo
const FALSO = `window.__nativo = { llamadas: [] };
window.Capacitor = { isNativePlatform: () => true, Plugins: {
  BackgroundGeolocation: {
    addWatcher: (o, cb) => { __nativo.llamadas.push(["addWatcher", o.backgroundMessage]); __nativo.cb = cb; return Promise.resolve("w" + __nativo.llamadas.length); },
    removeWatcher: (o) => { __nativo.llamadas.push(["removeWatcher", o.id]); return Promise.resolve(); } },
  Nativo: {
    estado: async () => ({ bateria: false, notificaciones: true, xiaomi: true, canalPreparate: 4, canalTimbre: 2 }),
    avisoDePrueba: async (o) => { (__nativo.pruebas ??= []).push(o.segundos); },
    mantenerViva: async (o) => { (__nativo.viva ??= []).push(o.si); return { hecho: true }; },
    visibilidad: async () => ({ visible: true }),
    pedirNotificaciones: async () => { __nativo.llamadas.push(["pedirNotificaciones"]); return { concedido: true }; },
    aviso: async (o) => { __nativo.llamadas.push(["aviso", o.texto]); },
    abrirBateria: async () => ({ abierto: true }), abrirInicioAutomatico: async () => ({ abierto: true }),
    guardarFichero: async (o) => { __nativo.llamadas.push(["guardarFichero", o.nombre]); __nativo.guardado = o.texto; return { guardado: true }; },
    abrirFichero: async () => { __nativo.llamadas.push(["abrirFichero"]); return { abierto: true, texto: __nativo.abrir }; },
    // Atajo "Ir a casa": la acción con la que se abre la app (sessionStorage, para la apertura) o
    // la que llega con ella abierta (__nativo.atajo() llama al oyente, como handleOnNewIntent)
    accionPendiente: async () => { const a = __nativo.accion ?? sessionStorage.getItem("nativo_accion"); __nativo.accion = null;
      sessionStorage.removeItem("nativo_accion"); return a ? { accion: a } : {}; },
    addListener: (nombre, cb) => { if (nombre === "accion") __nativo.atajo = () => { __nativo.accion = "casa"; cb({}); }; } },
  Haptics: { vibrate: async (o) => { (__nativo.haptics ??= []).push(o.duration); } } } };`;
const ok = (cond, texto) => { console.log(`${cond ? "OK " : "MAL"} ${texto}`); if (!cond) process.exitCode = 1; };

const { servidor } = servirPrueba("seguimiento", PUERTO, true);
const normal = servirPrueba("seguimiento_normal", PUERTO_NORMAL);
const { chrome, c } = await abrirChrome(9337, process.env.GRAFICA === "software" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []);
const ev = (x) => evaluar(c, x);
try {
  for (const p of [PUERTO, PUERTO_NORMAL]) {
    let arriba = false;
    for (let i = 0; i < 50 && !arriba; i++) { await esperar(200); arriba = await fetch(`http://127.0.0.1:${p}/`).then((r) => r.ok).catch(() => false); }
    ok(arriba, `servidor local en ${p}`);
  }
  // Sin --desarrollo, ni el módulo ni el trayecto existen
  const sinSim = await Promise.all(["desarrollo/simulacion.js", `desarrollo/gpx/${GPX}`].map((f) => fetch(`http://127.0.0.1:${PUERTO_NORMAL}/${f}`).then((r) => r.status)));
  ok(sinSim.every((s) => s === 404), `sin --desarrollo, la simulación no se sirve (${sinSim.join(", ")})`);
  const fuera = await fetch(`http://127.0.0.1:${PUERTO}/desarrollo/gpx/..%2F..%2F..%2Fconfig.toml`).then((r) => r.status);
  ok(fuera === 404, `con --desarrollo, solo .gpx de app/tests/datos (${fuera})`);

  if (NATIVO) await c.enviar("Page.addScriptToEvaluateOnNewDocument", { source: FALSO });
  await c.enviar("Page.navigate", { url: `http://127.0.0.1:${PUERTO}/?simular=${GPX}&ritmo=${RITMO}${CONSULTA}` });
  ok(await esperarA(c, "document.querySelectorAll('.ruta').length > 0", 90000), "salen rutas"); // con otras pruebas a la vez, cargar y buscar tarda más
  if (NATIVO) {
    ok(await esperarA(c, "document.getElementById('dlg-ajustes').open", 10000), "nativo: diálogo de ajustes al primer uso");
    ok(await esperarA(c, "document.getElementById('aj-bateria').textContent === 'Pendiente.'", 5000), "nativo: estado de la batería en el diálogo");
    const canales = await ev("document.getElementById('aj-canales').textContent");
    ok(canales === "Prepárate: bien (suena, vibra y sale encima). Toca el timbre: sin sonido.", `nativo: estado de los canales: ${canales}`);
    await ev("document.getElementById('aj-btn-prueba').click()");
    ok(await esperarA(c, "JSON.stringify(__nativo.pruebas) === '[10]'", 3000), "nativo: «Probar aviso» la pide a los 10 s");
    await ev("document.getElementById('aj-btn-hecho').click()");
    // El evento close llega justo después de close(): se espera
    ok(await esperarA(c, "!document.getElementById('dlg-ajustes').open && localStorage.getItem('guaguas.ajustes_nativos.v1') === 'visto'", 3000), "nativo: «Hecho» lo cierra y no vuelve a salir");
    ok(await ev("navigator.serviceWorker.getRegistrations().then((r) => r.length === 0)"), "nativo: sin Service Worker");
  }
  // La ruta de una sola guagua en la 12 (con la misma hora puede salir antes otra línea)
  const ruta12 = "[...document.querySelectorAll('.ruta')].find((r) => [...r.querySelectorAll('.chip-linea')].map((x) => x.textContent).join() === '12')";
  ok(await ev(`!!${ruta12}`), "sale la 12 directa");
  await ev(`${ruta12}.click()`);
  await ev("document.querySelector('.ver-mapa').click()");
  ok(await esperarA(c, "!!document.querySelector('.seguimiento .seg-fase')", 20000), "bloque de seguimiento en la lista");
  ok(await esperarA(c, "document.querySelector('.seg-fase').textContent === 'Esperando la guagua'", 20000), "fase: esperando la guagua");
  // Botón "Avisos" con ✕ (apagados) y ✓ (activos): mismo texto, cambia el icono (trazo del SVG)
  const botonAvisos = "`${document.querySelector('.seg-avisarme').textContent}|${document.querySelector('.seg-avisarme path')?.getAttribute('d').slice(0, 8)}`";
  // (en la app nativa, al esperar en la parada ya se han encendido solos: se mira solo en la web)
  if (!NATIVO) {
    const apagado = await ev(botonAvisos);
    ok(apagado === "Avisos|M19 6.41", `botón «Avisos ✕» con los avisos apagados: ${apagado}`);
  }
  // Las vibraciones se anotan en vez de vibrar, para comprobar el patrón de cada aviso
  await ev("navigator.vibrate = (p) => { (window.vibraciones ??= []).push(p); return true; }");
  if (NATIVO) {
    // App nativa: se encienden solos con la siguiente posición en la parada (haciendoRuta)
    ok(await esperarA(c, "document.querySelector('.seg-avisarme').getAttribute('aria-pressed') === 'true'", 5000), "nativo: avisos encendidos solos al esperar en la parada");
  } else {
    // Con gesto de usuario, como un toque real (Chrome lo exige para vibrar y sonar)
    await c.enviar("Runtime.evaluate", { expression: "document.querySelector('.seg-avisarme').click()", userGesture: true });
    ok(await ev("document.querySelector('.seg-avisarme').getAttribute('aria-pressed') === 'true'"), "«Avisarme» activado");
  }
  // Cuadros de horas (una sola guagua: solo el destino), a la derecha de los botones, prevista y fija
  const horas = await ev("[...document.querySelectorAll('.seg-horas .seg-meta')].map((m) => `${m.dataset.tipo}:${[...m.children].map((c) => c.className + '=' + c.textContent).join(',')}`).join('|')");
  ok(/^destino:seg-hora-prevista=\d\d:\d\d,seg-hora-fija=\d\d:\d\d$/.test(horas), `cuadros de horas (destino: prevista y fija): ${horas}`);
  ok(await ev("(() => { const h = document.querySelector('.seg-horas').getBoundingClientRect(), m = document.querySelector('.mapa').getBoundingClientRect(), b = document.querySelector('.seg-avisarme').getBoundingClientRect(); return h.right <= m.right && h.right > m.right - 30 && h.left > b.right && Math.abs((h.top + h.bottom) / 2 - (b.top + b.bottom) / 2) < 4; })()"),
    "cuadros a la derecha de la fila de botones, a su altura");
  const encendido = await ev(botonAvisos);
  ok(encendido === "Avisos|M9 16.17", `botón «Avisos ✓» con los avisos activos: ${encendido}`);
  if (NATIVO) {
    ok(await ev("!document.querySelector('.seg-nota')"), "nativo: sin la nota de la pantalla bloqueada");
    ok(await esperarA(c, "__nativo.llamadas.some((l) => l[0] === 'addWatcher')", 5000), "nativo: GPS en segundo plano encendido");
    const ll = await ev("JSON.stringify(__nativo.llamadas)");
    ok(ll === '[["pedirNotificaciones"],["addWatcher","Siguiendo tu viaje en la 12"]]', `nativo: permiso de notificaciones y notificación fija: ${ll}`);
    ok(await esperarA(c, "JSON.stringify(__nativo.viva) === '[true]'", 3000), "nativo: web mantenida viva con el GPS de fondo");
    // El fondo del mapa va en el APK: se lee, pero no se guarda otra copia en la caché
    ok(await esperarA(c, "performance.getEntriesByType('resource').some((r) => r.name.endsWith('.pmtiles'))", 15000), "nativo: fondo del mapa leído");
    ok(await ev("caches.keys().then((k) => !k.some((n) => n.startsWith('guaguas-mapa-')))"), "nativo: fondo sin copia en la caché");
  } else {
    ok(await ev("document.querySelector('.seg-nota')?.textContent.startsWith('Con la pantalla bloqueada')"), "web: nota de la pantalla bloqueada");
  }
  // Viaje en curso: sigue al salir del mapa y se vuelve a él desde el aviso fijo
  ok(await ev("document.getElementById('viaje-en-curso').hidden"), "con la ruta del viaje a la vista, sin aviso de viaje en curso");
  await ev("history.back()");
  ok(await esperarA(c, "document.getElementById('vista-mapa').hidden && !document.getElementById('viaje-en-curso').hidden", 5000), "fuera del mapa: aviso fijo");
  const fijo = await ev("document.getElementById('viaje-en-curso').textContent");
  ok(fijo === "Viaje en curso en la 12 · Ver", `texto del aviso fijo: ${fijo}`);
  await ev("document.getElementById('viaje-en-curso').click()");
  ok(await esperarA(c, "!document.getElementById('vista-mapa').hidden && document.getElementById('viaje-en-curso').hidden && document.querySelectorAll('.seguimiento').length === 1", 15000),
    "el aviso lleva a la ruta del viaje (un solo bloque de seguimiento)");
  ok(await ev("document.querySelector('.seg-avisarme').getAttribute('aria-pressed') === 'true'"), "y sigue con «Avisarme» activado");
  if (NATIVO) ok(await ev("!__nativo.llamadas.some((l) => l[0] === 'removeWatcher')"), "nativo: el GPS en segundo plano no se ha apagado al salir");
  ok(await esperarA(c, "document.querySelector('.seg-fase').textContent === 'En la guagua'", 60000), "fase: en la guagua");
  // Bloque 4: en la guagua, el punto del mapa va pegado a la línea de la ruta (metros al trazo más cercano)
  const aLaLinea = await ev(`import('./src/mapa.js').then(async (x) => { const M = x.mapaActual(); const pos = await M.getSource('posicion').getData();
    if (!pos?.geometry) return null; const p = pos.geometry.coordinates, kx = Math.cos(p[1] * Math.PI / 180) * 111320, ky = 110574;
    const ls = (await M.getSource('ruta').getData()).features.flatMap((f) => f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates);
    let mejor = Infinity;
    for (const l of ls) for (let i = 0; i + 1 < l.length; i++) {
      const ax = (l[i][0] - p[0]) * kx, ay = (l[i][1] - p[1]) * ky, dx = (l[i + 1][0] - l[i][0]) * kx, dy = (l[i + 1][1] - l[i][1]) * ky, L = dx * dx + dy * dy;
      const u = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
      mejor = Math.min(mejor, Math.hypot(ax + u * dx, ay + u * dy));
    }
    return mejor; })`);
  ok(aLaLinea !== null && aLaLinea < 1, `en la guagua, el punto del mapa va sobre la línea (a ${aLaLinea?.toFixed(2)} m)`);
  // Tarjeta flotante: texto de la tarjeta (título | detalle | llegada) y su color de fondo
  const tarjeta = "(() => { const t = document.querySelector('#mapa-contenido > .mapa > .seg-tarjeta'); return t && !t.hidden ? "
    + "['.seg-tarjeta-titulo', '.seg-tarjeta-detalle', '.seg-tarjeta-llegada'].map((s) => t.querySelector(s)).filter((e) => !e.hidden).map((e) => e.textContent).join(' | ') : null; })()";
  // Líneas que ocupa la tarjeta: la 1.ª (título y llegada) y las del detalle; como mucho 3
  const lineas = "(() => { const t = document.querySelector('#mapa-contenido > .mapa > .seg-tarjeta'), alto = (s) => t.querySelector(s).getBoundingClientRect().height,"
    + " lh = (s) => parseFloat(getComputedStyle(t.querySelector(s)).lineHeight); return Math.round(alto('.seg-tarjeta-cabecera') / lh('.seg-tarjeta-cabecera'))"
    + " + Math.round(alto('.seg-tarjeta-detalle') / lh('.seg-tarjeta-detalle')); })()";
  const fondo = "getComputedStyle(document.querySelector('.seg-tarjeta')).backgroundColor";
  // Color esperado: el de la variable del tema, resuelto en un elemento de prueba
  const color = (v) => `(() => { const d = document.body.appendChild(document.createElement('div')); d.style.background = 'var(${v})';
    const c = getComputedStyle(d).backgroundColor; d.remove(); return c; })()`;
  ok(await esperarA(c, "document.querySelector('.seg-tarjeta')?.dataset.tipo === 'preparate' && !document.querySelector('.seg-tarjeta').hidden", 150000), "tarjeta: aviso de bajada");
  const prep = await ev(tarjeta);
  ok(/^Prepárate \| Te bajas en Castillo de La Luz \| llega \d\d:\d\d( \(([+−]\d+|en hora)\))?$/.test(prep), `1.er aviso: ${prep}`);
  const l1 = await ev(lineas);
  ok(l1 <= 3, `«Prepárate» en ${l1} líneas (3 como mucho)`);
  // El mapa encuadra la parada de bajada por debajo de la tarjeta (antes la tapaba con su etiqueta)
  const debajo = `import('./src/mapa.js').then(async (x) => { const M = x.mapaActual(); if (M.isMoving()) return null;
    const f = (await M.getSource('paradas').getData()).features.at(-1), p = M.project(f.geometry.coordinates);
    const t = document.querySelector('.seg-tarjeta').getBoundingClientRect(), m = M.getContainer().getBoundingClientRect();
    return Math.round(m.top + p.y - t.bottom); })`;
  ok(await esperarA(c, `${debajo}.then((d) => d !== null && d >= 40)`, 5000), `tras «Prepárate», la parada de bajada queda debajo de la tarjeta (a ${await ev(debajo)} px)`);
  const amarillo = await ev(fondo), esperado = await ev(color("--preparate-fondo"));
  ok(amarillo === esperado && ["rgb(251, 188, 4)", "rgb(253, 214, 99)"].includes(amarillo), `«Prepárate» en amarillo: ${amarillo}`);
  const n = await ev("document.querySelectorAll('.mapa-parada.pasada').length");
  ok(n === 6, `«Prepárate» con 6 paradas pasadas, sin pasar aún la penúltima: ${n}`);
  // Arriba, sobre el mapa, y sigue en su sitio aunque se desplace la lista
  const sitio = "(() => { const t = document.querySelector('.seg-tarjeta').getBoundingClientRect(), m = document.querySelector('.mapa').getBoundingClientRect();"
    + " return t.top >= m.top && t.top - m.top <= 16 && t.bottom < m.bottom ? Math.round(t.top) : null; })()";
  const arriba = await ev(sitio);
  await ev("document.querySelector('.mapa-lista').scrollTop = 1e6");
  ok(arriba !== null && (await ev(sitio)) === arriba, `tarjeta arriba del mapa, fija al desplazar la lista (top ${arriba})`);
  // «Avisarme», sobre el mapa abajo a la izquierda, también fijo al desplazar la lista
  const sitioBoton = "(() => { const b = document.querySelector('.seg-avisarme'), m = document.querySelector('.mapa'); if (!b || !m.contains(b)) return null;"
    + " const r = b.getBoundingClientRect(), q = m.getBoundingClientRect(); return r.left - q.left <= 16 && q.bottom - r.bottom <= 40 && r.top > q.top + q.height / 2 ? Math.round(r.top) : null; })()";
  const abajo = await ev(sitioBoton);
  await ev("document.querySelector('.mapa-lista').scrollTop = 0");
  ok(abajo !== null && (await ev(sitioBoton)) === abajo, `«Avisarme» sobre el mapa, abajo a la izquierda, fijo al desplazar la lista (top ${abajo})`);
  ok(await ev(`(() => { const a = document.querySelector('.seg-avisarme').getBoundingClientRect(), b = document.querySelector('.mapa-recalcular'), r = b?.getBoundingClientRect();
    return !!r && r.left >= a.right && r.left - a.right < 20 && Math.abs((r.top + r.bottom) / 2 - (a.top + a.bottom) / 2) < 2
      && b.textContent === '' && b.getAttribute('aria-label') === 'Recalcular desde aquí'; })()`), "«Recalcular desde aquí»: icono redondo a la derecha de «Avisarme», en su fila, sin texto y con aria-label");
  ok(await esperarA(c, "document.querySelector('.seg-tarjeta').dataset.tipo === 'timbre'", 60000), "2.º aviso");
  const aviso = await ev(tarjeta);
  ok(/^Toca el timbre \| La próxima es Castillo de La Luz \| llega \d\d:\d\d/.test(aviso), `texto del 2.º aviso: ${aviso}`);
  const l2 = await ev(lineas);
  ok(l2 <= 3, `«Toca el timbre» en ${l2} líneas (3 como mucho)`);
  const rojo = await ev(fondo), esperadoRojo = await ev(color("--timbre-fondo"));
  ok(rojo === esperadoRojo && ["rgb(217, 48, 37)", "rgb(242, 139, 130)"].includes(rojo), `«Toca el timbre» en rojo: ${rojo}`);
  // Las ventanas del mapa (tarjeta de una parada, sitios) van encima de la tarjeta de avisos: las 2
  // en el mapa (mismo contexto de apilado) y las ventanas con más z-index
  ok(await ev(`(() => { const t = document.querySelector('.seg-tarjeta'), m = t.parentElement, p = document.createElement('div');
    p.className = 'maplibregl-popup'; m.append(p); const z = +getComputedStyle(p).zIndex; p.remove();
    return m.classList.contains('mapa') && z > +getComputedStyle(t).zIndex; })()`), "las ventanas del mapa van encima de la tarjeta de avisos");
  const T = "700,250,700,250,700,800,700,250,700,250,700";
  if (!NATIVO) {
    const vib = await ev("JSON.stringify(window.vibraciones)");
    ok(vib === `[[50],[500,250,500,250,500],[${T}]]`, `vibraciones (al activar, «Prepárate», «Toca el timbre»): ${vib}`);
  }
  ok(await ev("document.querySelector('.mapa-parada:not(.pasada) .seg-hora').textContent.includes('prevista')"), "las paradas que quedan llevan la hora prevista");
  // Bloque 5: y los minutos que faltan ("prevista 17:58 · en 2 min"); las pasadas, no
  const quedan = await ev("[...document.querySelectorAll('.mapa-parada:not(.pasada) .seg-hora')].map((s) => s.textContent.trim())");
  ok(quedan.length > 0 && quedan.every((x) => /^prevista \d\d:\d\d · (en \d+ min|ahora)$/.test(x)), `minutos hasta cada parada: ${quedan.join(" | ")}`);
  ok(await ev("[...document.querySelectorAll('.mapa-parada.pasada .seg-hora')].every((s) => !s.textContent.includes('min'))"), "las paradas pasadas no llevan minutos");
  const desfase = await ev("document.querySelector('.seg-desfase')?.textContent ?? ''");
  ok(/· [+−]?\d+ min|en hora/.test(desfase), `desfase en la cabecera del tramo: ${desfase}`);
  ok(await ev("document.querySelector('.seg-llegada').textContent.startsWith('Llegada al destino: ')"), "llegada al destino");
  if (NATIVO) {
    // Los 2 avisos, como notificación aunque la app esté delante (vibran y suenan con su canal):
    // ni Haptics ni navigator.vibrate (tampoco la vibración corta, porque se han encendido solos)
    await esperarA(c, "__nativo.llamadas.filter((l) => l[0] === 'aviso').length >= 2", 10000);
    const av = await ev("JSON.stringify(__nativo.llamadas.filter((l) => l[0] === 'aviso').map((l) => l[1].split(':')[0]))");
    ok(av === '["Prepárate","Toca el timbre"]', `nativo: los 2 avisos como notificación con la app delante: ${av}`);
    ok(await ev("!window.vibraciones && !__nativo.haptics"), "nativo: sin Haptics ni navigator.vibrate");
    const reg = await ev("(() => { const r = JSON.parse(localStorage.getItem('guaguas.registro_viaje.v1')); return r && `${r.linea}|${r.solo}|${r.mapa > 0}|${r.avisos.map((a) => a.tipo + ':' + a.via).join(',')}|${/lat|lon/.test(JSON.stringify(r))}`; })()");
    ok(reg === "12|true|true|preparate:notificacion,timbre:notificacion|false", `nativo: registro del viaje, sin coordenadas: ${reg}`);
  }
  // El trayecto acaba a 100 m del destino sin llegar: a los 60 s (1,5 s a x40) sin posiciones, llegada sin señal
  ok(await esperarA(c, "document.querySelector('.seg-fase').textContent === 'Has llegado'", 90000), "fase: has llegado (pérdida de señal al final)");
  const pasadas = await ev("[...document.querySelectorAll('.mapa-parada.pasada')].map((b) => b.querySelector('.seg-hora').textContent.trim())");
  ok(pasadas.length === 8, `8 paradas pasadas: ${pasadas.join(" | ")}`);
  ok(pasadas[0] === "11:00 (−2)", `subida a las 11:00 (−2): ${pasadas[0]}`);
  ok(pasadas[7] === "llegada sin señal", `Castillo de La Luz: ${pasadas[7]}`);
  const sinSenal = await ev(tarjeta);
  ok(sinSenal === "Llegada sin señal | Castillo de La Luz", `tarjeta: ${sinSenal}`);
  ok(await ev("document.getElementById('viaje-en-curso').hidden && document.querySelector('.seg-avisarme').getAttribute('aria-pressed') === 'false'"),
    "al llegar acaba el viaje en curso (sin aviso fijo y «Avisarme» desactivado)");
  if (NATIVO) {
    // Al llegar (aquí, sin señal: lo detecta el reloj) se apaga
    const ll = await ev("JSON.stringify(__nativo.llamadas.filter((l) => l[0] !== 'aviso'))");
    ok(ll === '[["pedirNotificaciones"],["addWatcher","Siguiendo tu viaje en la 12"],["removeWatcher","w2"]]', `nativo: apagado al llegar: ${ll}`);
    const viva = await ev("JSON.stringify(__nativo.viva)");
    ok(viva === "[true,false]", `nativo: al llegar deja de mantener viva la web: ${viva}`);
  }
  // Mapa: trozos hechos y paradas pasadas
  const mapa = await ev(`import('./src/mapa.js').then(async (x) => { const M = x.mapaActual(); if (!M) return null;
    const l = (await M.getSource('ruta').getData()).features, p = (await M.getSource('paradas').getData()).features;
    return { hecho: l.filter((f) => f.properties.hecho).length, pendiente: l.filter((f) => f.properties.hecho === false).length,
      pasadas: p.filter((f) => f.properties.pasada).length, op: M.getPaintProperty('ruta-guagua', 'line-opacity') }; })`);
  ok(mapa && mapa.hecho >= 1 && mapa.pendiente === 0 && mapa.pasadas === 8, `mapa: ${JSON.stringify(mapa)}`);
  const guardado = await ev("JSON.parse(localStorage.getItem('guaguas.seguimiento.v1'))");
  ok(Object.keys(guardado ?? {}).join() === FECHA, `horas de paso guardadas con la fecha de la consulta: ${Object.keys(guardado ?? {})}`);
  if (NATIVO) {
    // Copia de los favoritos: la WebView no hace descargas; va por Nativo.guardarFichero/abrirFichero
    await c.enviar("Page.navigate", { url: `http://127.0.0.1:${PUERTO}/` });
    ok(await esperarA(c, "!document.getElementById('btn-buscar').disabled", 30000), "nativo: app abierta de nuevo");
    await ev("document.querySelector('#barra-inferior [data-seccion=favoritos]').click()");
    ok(await esperarA(c, "!document.getElementById('vista-favoritos').hidden", 3000), "nativo: pantalla de favoritos");
    const boton = (t) => `[...document.querySelectorAll('#vista-favoritos button')].find((b) => b.textContent === '${t}')`;
    await ev(`__nativo.abrir = ${JSON.stringify(JSON.stringify({ app: "guaguas", tipo: "favoritos", version: 2, exportado: FECHA,
      favoritos: [{ tipo: "lugar", nombre: "Intercambiador", lugar: { nombre: "Intercambiador Santa Catalina", ids: ["MUN:20"] } }] }))}; 0`);
    await ev(`${boton("Importar")}.click()`);
    ok(await esperarA(c, "document.getElementById('favoritos-estado')?.textContent.startsWith('Importados: 1 nuevo')", 5000),
      "nativo: «Importar» abre el selector de documentos y añade el favorito");
    await ev(`${boton("Exportar")}.click()`);
    ok(await esperarA(c, "document.getElementById('favoritos-estado')?.textContent.startsWith('Copia guardada: guaguas-favoritos-')", 5000),
      "nativo: «Exportar» va por «Guardar como» de Android");
    const copia = await ev("JSON.parse(__nativo.guardado)");
    ok(copia.app === "guaguas" && copia.favoritos.length === 1 && copia.favoritos[0].nombre === "Intercambiador",
      `nativo: la copia lleva el favorito (${copia.favoritos.map((f) => f.nombre).join(", ")})`);
    ok(await ev("!document.querySelector('a[download]')"), "nativo: sin el enlace de descarga de la web");

    // Atajo "Ir a casa": la casa de destino, el GPS de origen, la hora de ahora, y busca
    await ev("document.querySelector('[aria-label=\"Marcar «Intercambiador» como tu casa\"]').click()");
    await c.enviar("Browser.grantPermissions", { permissions: ["geolocation"], origin: `http://127.0.0.1:${PUERTO}` });
    await c.enviar("Emulation.setGeolocationOverride", { latitude: 28.1003, longitude: -15.4137, accuracy: 20 }); // Mercado de Vegueta
    const aCasa = "document.getElementById('destino').value === 'Intercambiador' && document.getElementById('origen').value.startsWith('Mi ubicación') "
      + "&& !document.getElementById('vista-inicio').hidden && document.querySelectorAll('.ruta').length > 0";
    await ev("document.getElementById('hora').value = '05:00'; 0");
    await ev("__nativo.atajo()");
    ok(await esperarA(c, aCasa, 30000), "nativo: atajo con la app abierta (desde favoritos): vuelve al buscador y busca a casa");
    ok(await ev(`document.getElementById('hora').value !== '05:00'`), `nativo: el atajo pone la hora de ahora (${await ev("document.getElementById('hora').value")})`);
    ok(await ev("__nativo.accion === null"), "nativo: la acción del atajo se atiende una sola vez");
    await ev("sessionStorage.setItem('nativo_accion', 'casa'); 0");
    await c.enviar("Page.navigate", { url: `http://127.0.0.1:${PUERTO}/` });
    ok(await esperarA(c, aCasa, 40000), "nativo: app abierta con el atajo: busca a casa al cargar");
    // Sin casa: lo explica
    await ev("document.querySelector('#barra-inferior [data-seccion=favoritos]').click()");
    await ev("document.querySelector('[aria-label=\"«Intercambiador» es tu casa: toca para quitarla\"]').click()");
    await ev("__nativo.atajo()");
    ok(await esperarA(c, "!document.getElementById('vista-inicio').hidden && document.getElementById('estado').textContent.includes('marca un favorito como tu casa')", 10000),
      "nativo: atajo sin casa: vuelve al buscador y explica cómo marcarla");
  }
  const p = problemas(c).filter((t) => !/Simulación del GPS/.test(t ?? ""));
  ok(p.length === 0, `sin errores ni infracciones de la CSP${p.length ? `: ${p.join(" | ")}` : ""}`);
} finally {
  chrome.kill();
  servidor.kill();
  normal.servidor.kill();
}
