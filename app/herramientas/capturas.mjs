// Capturas de la app como en un móvil (412 px, escala 2), con Chrome sin ventana y el
// protocolo de DevTools (WebSocket nativo de Node 22+; sin dependencias). Recoge también
// los errores de consola y las infracciones de la CSP. Herramienta de pruebas: no se publica.
//
// Uso: node app/herramientas/capturas.mjs <fichero de URLs> <carpeta de salida>
//   Cada línea del fichero: "<nombre> <selector CSS que debe existir (puede tener espacios)> <url>"
// Solo cierra el Chrome que arranca este script (por su proceso hijo).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { abrirChrome, esperar, problemas as problemasDe } from "./cdp.mjs";

const [ficheroUrls, salida] = process.argv.slice(2);

const { chrome, c } = await abrirChrome();
try {
  for (const linea of readFileSync(ficheroUrls, "utf-8").split(/\r?\n/).filter(Boolean)) {
    // "<nombre> <selector, puede tener espacios> <url>" (la URL es el último campo), o bien
    // "<nombre>|<selector>|<url>|<acción JS>|<selector tras la acción>" para probar interacciones
    let nombre, selector, url, accion = null, selector2 = null;
    if (linea.includes("|")) {
      [nombre, selector, url, accion, selector2] = linea.split("|");
    } else {
      const partes = linea.split(" ");
      nombre = partes[0]; url = partes[partes.length - 1]; selector = partes.slice(1, -1).join(" ");
    }
    c.eventos.length = 0;
    await c.enviar("Page.navigate", { url: "about:blank" });
    await esperar(200);
    await c.enviar("Page.navigate", { url });
    let listo = false;
    for (let i = 0; i < 100 && !listo; i++) {
      await esperar(200);
      const r = await c.enviar("Runtime.evaluate", { expression: `!!document.querySelector(${JSON.stringify(selector)})` });
      listo = r.result.value === true;
    }
    if (accion) {
      await c.enviar("Runtime.evaluate", { expression: accion, awaitPromise: true });
      listo = false;
      for (let i = 0; i < 50 && !listo; i++) {
        await esperar(200);
        const r = await c.enviar("Runtime.evaluate", { expression: `!!document.querySelector(${JSON.stringify(selector2)})` });
        listo = r.result.value === true;
      }
    }
    await esperar(400); // animaciones y desplazamientos
    const medidas = await c.enviar("Runtime.evaluate", {
      expression: "JSON.stringify({ancho: document.documentElement.scrollWidth, alto: document.documentElement.scrollHeight})",
    });
    const { ancho, alto } = JSON.parse(medidas.result.value);
    if (!accion) await c.enviar("Runtime.evaluate", { expression: "window.scrollTo(0, 0)" });
    const foto = await c.enviar("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: 412, height: Math.min(alto, 4000), scale: 1 } });
    writeFileSync(join(salida, `${nombre}.png`), Buffer.from(foto.data, "base64"));
    const problemas = problemasDe(c);
    console.log(`${nombre}: ${listo ? "listo" : "NO apareció " + selector} | ancho de página ${ancho}px ` +
      `${ancho > 412 ? "(¡DESBORDA!)" : "(sin desbordar)"} | alto ${alto}px | problemas: ${problemas.length ? problemas.join(" || ") : "ninguno"}`);
  }
  c.cerrar();
} finally {
  chrome.kill();
}
