// Mide en Chrome, con la CPU 4 veces más lenta (como un móvil de gama media), lo que cuesta el
// grafo peatonal: descomprimir, comprobar (SHA-256) y decodificar peatonal.bin.gz, y 40 caminos de unos 2 km entre
// puntos libres (enganche + Dijkstra hasta corte_m desde cada punto, y el camino para el mapa).
// Publica en datos/pruebas/medir_peatonal/publicar con servirPrueba (nunca datos/publicar).
//
// Uso (desde la raíz del proyecto): node app/herramientas/medir_peatonal.mjs

import { abrirChrome, esperar, evaluar, servirPrueba } from "./cdp.mjs";

const PUERTO = 8779;
const BASE = `http://127.0.0.1:${PUERTO}/`;

const { servidor } = servirPrueba("medir_peatonal", PUERTO);
const { chrome, c } = await abrirChrome(9338);
try {
  let arriba = false;
  for (let i = 0; i < 100 && !arriba; i++) { await esperar(200); arriba = await fetch(BASE).then((r) => r.ok).catch(() => false); }
  if (!arriba) throw new Error("El servidor local no arrancó");
  // Una página vacía del mismo origen (sin la app, que usaría la CPU a la vez)
  await c.enviar("Page.navigate", { url: BASE + "manifest.webmanifest" });
  await esperar(1500);
  await c.enviar("Emulation.setCPUThrottlingRate", { rate: 4 });
  const r = await evaluar(c, `(async () => {
    const P = await import('/src/peatonal.js');
    const gz = await (await fetch('/datos/peatonal.bin.gz')).arrayBuffer();
    const des = async () => new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    // 5 veces: la 1.ª, en frío (sin el código optimizado)
    const carga = [];
    let g = null;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now(), bin = await des(), t1 = performance.now();
      await crypto.subtle.digest('SHA-256', bin);
      const t2 = performance.now();
      g = P.leerPeatonal(bin);
      carga.push({ descomprimir: t1 - t0, sha256: t2 - t1, decodificar: performance.now() - t2 });
    }
    // 40 parejas de nodos a 1,8-2,2 km en recta con camino (semilla fija)
    let sem = 12345;
    const azar = (n) => { sem = (sem * 1103515245 + 12345) % 2147483648; return sem % n; };
    const pt = (n) => [g.latE5[n] / 1e5, g.lonE5[n] / 1e5];
    const caminos = [];
    for (let intentos = 0; caminos.length < 40 && intentos < 100000; intentos++) {
      const a = azar(g.x.length), b = azar(g.x.length);
      const d = Math.hypot(g.x[a] - g.x[b], g.y[a] - g.y[b]);
      if (d < 1800 || d > 2200) continue;
      const t0 = performance.now();
      const o = P.desdePunto(g, ...pt(a)), t1 = performance.now();
      const de = P.desdePunto(g, ...pt(b)), t2 = performance.now();
      const cam = P.caminoDesde(g, o, { pie: de }), t3 = performance.now();
      if (!cam) continue;
      caminos.push({ recta: d, dm: cam.dm, desde: t1 - t0, hasta: t2 - t1, camino: t3 - t2, total: t3 - t0 });
    }
    return { nodos: g.x.length, aristas: g.a.length, carga, caminos };
  })()`);
  await c.enviar("Emulation.setCPUThrottlingRate", { rate: 1 });
  const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const f = (x) => `${Math.round(x)} ms`;
  console.log(`Grafo: ${r.nodos} nodos, ${r.aristas} aristas. CPU x4.`);
  console.log(`Descomprimir: 1.ª ${f(r.carga[0].descomprimir)}, mediana de 5 ${f(med(r.carga.map((x) => x.descomprimir)))}`);
  console.log(`SHA-256:      1.ª ${f(r.carga[0].sha256)}, mediana de 5 ${f(med(r.carga.map((x) => x.sha256)))}`);
  console.log(`Decodificar:  1.ª ${f(r.carga[0].decodificar)}, mediana de 5 ${f(med(r.carga.map((x) => x.decodificar)))}`);
  const ks = r.caminos;
  console.log(`${ks.length} caminos (recta ${Math.round(Math.min(...ks.map((k) => k.recta)))}-${Math.round(Math.max(...ks.map((k) => k.recta)))} m; `
    + `por calles ${Math.round(med(ks.map((k) => k.dm)) / 10)} m de mediana):`);
  for (const k of ["desde", "camino", "total"]) {
    const xs = ks.map((x) => x[k]);
    console.log(`  ${{ desde: "desdePunto (1 punto)", camino: "caminoDesde (dibujo)", total: "2 puntos + dibujo" }[k].padEnd(24)} mediana ${f(med(xs))}, máximo ${f(Math.max(...xs))}`);
  }
} finally {
  chrome.kill();
  servidor.kill();
}
