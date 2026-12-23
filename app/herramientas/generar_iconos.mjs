// Genera los iconos PNG de la app desde app/herramientas/icono.svg, rasterizándolo en el Chrome
// sin ventana de las pruebas (sin dependencias nuevas). El icono pequeño de las notificaciones
// es otra cosa: una silueta de un solo color (res/drawable/ic_aviso.xml, a mano).
//
// Salida:
//   app/iconos/: icono-32.png (favicon), icono-192.png e icono-512.png (esquinas redondeadas) e
//     icono-maskable-512.png (cuadrado entero, con margen: Android lo recorta como quiere).
//   android_app/android/app/src/main/res/mipmap-*/: ic_launcher.png (cuadrado redondeado),
//     ic_launcher_round.png (redondo) e ic_launcher_foreground.png (capa del icono adaptativo:
//     108 dp, de los que se ven unos 72 en el centro).
//   res/drawable*/splash.png: pantalla de arranque (el icono en el centro sobre el degradado del
//     cielo), con los tamaños de las de Capacitor.
//
// Uso (en la raíz): node app/herramientas/generar_iconos.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { abrirChrome, evaluar } from "./cdp.mjs";

const SVG = readFileSync("app/herramientas/icono.svg", "utf-8");
const WEB = "app/iconos";
const RES = "android_app/android/app/src/main/res";
const DENSIDADES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
// Pantallas de arranque: carpeta y [ancho, alto] (los de Capacitor)
const ARRANQUES = { "drawable": [480, 320], "drawable-land-mdpi": [480, 320], "drawable-land-hdpi": [800, 480],
  "drawable-land-xhdpi": [1280, 720], "drawable-land-xxhdpi": [1600, 960], "drawable-land-xxxhdpi": [1920, 1280],
  "drawable-port-mdpi": [320, 480], "drawable-port-hdpi": [480, 800], "drawable-port-xhdpi": [720, 1280],
  "drawable-port-xxhdpi": [960, 1600], "drawable-port-xxxhdpi": [1280, 1920] };

/**
 * SVG con otro viewBox: el cuadro 0-512 del diseño con `margen` veces su lado alrededor.
 * @param {number} margen 0 = el diseño tal cual; 0.25 = un cuarto de lado por cada borde.
 * @returns {string}
 */
function conMargen(margen) {
  const m = 512 * margen;
  return SVG.replace('viewBox="0 0 512 512"', `viewBox="${-m} ${-m} ${512 + 2 * m} ${512 + 2 * m}"`);
}

const { chrome, c } = await abrirChrome(9351);
/**
 * PNG del SVG a `lado` píxeles, recortado con una forma.
 * @param {string} svg texto del SVG.
 * @param {number} lado píxeles.
 * @param {"cuadrado"|"redondeado"|"circulo"} forma recorte (transparente fuera).
 * @returns {Promise<Buffer>}
 */
async function png(svg, lado, forma) {
  const datos = await evaluar(c, `(async () => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64," + ${JSON.stringify(Buffer.from(svg).toString("base64"))};
    await img.decode();
    const lienzo = document.createElement("canvas");
    lienzo.width = lienzo.height = ${lado};
    const g = lienzo.getContext("2d");
    const forma = ${JSON.stringify(forma)}, l = ${lado};
    g.beginPath();
    if (forma === "circulo") g.arc(l / 2, l / 2, l / 2, 0, 2 * Math.PI);
    else if (forma === "redondeado") g.roundRect(0, 0, l, l, l * 0.2);
    else g.rect(0, 0, l, l);
    g.clip();
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, l, l);
    return lienzo.toDataURL("image/png").split(",")[1];
  })()`);
  return Buffer.from(datos, "base64");
}

/**
 * PNG de la pantalla de arranque: degradado del cielo y el icono (redondeado) en el centro.
 * @param {number} ancho píxeles.
 * @param {number} alto píxeles.
 * @returns {Promise<Buffer>}
 */
async function arranque(ancho, alto) {
  const datos = await evaluar(c, `(async () => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64," + ${JSON.stringify(Buffer.from(SVG).toString("base64"))};
    await img.decode();
    const [w, h] = [${ancho}, ${alto}], lienzo = document.createElement("canvas");
    lienzo.width = w; lienzo.height = h;
    const g = lienzo.getContext("2d"), fondo = g.createLinearGradient(0, 0, 0, h);
    fondo.addColorStop(0, "#ff7043");
    fondo.addColorStop(1, "#ffca28");
    g.fillStyle = fondo;
    g.fillRect(0, 0, w, h);
    const l = Math.round(Math.min(w, h) * 0.32), x = (w - l) / 2, y = (h - l) / 2;
    g.beginPath();
    g.roundRect(x, y, l, l, l * 0.2);
    g.clip();
    g.imageSmoothingQuality = "high";
    g.drawImage(img, x, y, l, l);
    return lienzo.toDataURL("image/png").split(",")[1];
  })()`);
  return Buffer.from(datos, "base64");
}

try {
  const escritos = [];
  const escribir = (ruta, b) => { writeFileSync(ruta, b); escritos.push(ruta); };
  for (const l of [32, 192, 512]) escribir(join(WEB, `icono-${l}.png`), await png(SVG, l, "redondeado"));
  // Maskable: lo importante, en el círculo central del 80 % (el diseño entero, en el 80 %)
  escribir(join(WEB, "icono-maskable-512.png"), await png(conMargen(0.125), 512, "cuadrado"));
  for (const [d, f] of Object.entries(DENSIDADES)) {
    const carpeta = join(RES, `mipmap-${d}`);
    escribir(join(carpeta, "ic_launcher.png"), await png(SVG, 48 * f, "redondeado"));
    escribir(join(carpeta, "ic_launcher_round.png"), await png(SVG, 48 * f, "circulo"));
    // Adaptativo: 108 dp, de los que se ven los 72 del centro = el diseño
    escribir(join(carpeta, "ic_launcher_foreground.png"), await png(conMargen(0.25), 108 * f, "cuadrado"));
  }
  for (const [carpeta, [w, h]] of Object.entries(ARRANQUES)) escribir(join(RES, carpeta, "splash.png"), await arranque(w, h));
  console.log(`${escritos.length} iconos:\n${escritos.join("\n")}`);
} finally {
  chrome.kill();
}
