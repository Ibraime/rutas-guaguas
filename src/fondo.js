// Fondo del mapa guardado EN EL MÓVIL (PMTiles, ~15 MB). Va en una caché aparte de la de la
// app: cambiar la app no obliga a descargarlo otra vez. Se descarga una sola vez por versión
// del mapa y se comprueba su SHA-256 antes de guardarlo. En la app nativa el fondo ya va dentro
// del APK: se lee de ahí cada vez y no se guarda otra copia en la caché.

import { esNativo } from "./nativo.js";

const PREFIJO = "guaguas-mapa-";
let enCurso = null;

/**
 * SHA-256 en hexadecimal.
 * @param {ArrayBuffer} datos bytes.
 * @returns {Promise<string>}
 */
async function sha256(datos) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", datos)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Información del mapa publicado.
 * @returns {Promise<{fichero: string, sha256: string, bytes: number, fecha: string}|null>} null si no hay mapa.
 */
export async function infoFondo() {
  const r = await fetch("datos/mapa.json");
  return r.ok ? r.json() : null;
}

/**
 * True si el fondo vigente ya está guardado en el móvil.
 * @param {object} info resultado de infoFondo().
 * @returns {Promise<boolean>}
 */
export async function fondoGuardado(info) {
  if (esNativo()) return true; // dentro del APK
  if (!("caches" in globalThis)) return false;
  return (await (await caches.open(PREFIJO + info.sha256.slice(0, 16))).match(info.fichero)) !== undefined;
}

/**
 * Devuelve el fondo del mapa; si no está en el móvil, lo descarga, lo verifica y lo guarda.
 * @returns {Promise<File|null>} null si no hay mapa publicado.
 */
export function obtenerFondo() {
  enCurso ??= obtener().catch((e) => { enCurso = null; throw e; });
  return enCurso;
}

/** Ver obtenerFondo(). */
async function obtener() {
  const info = await infoFondo();
  if (!info) return null;
  const nombre = PREFIJO + info.sha256.slice(0, 16);
  const cache = !esNativo() && "caches" in globalThis ? await caches.open(nombre) : null;
  const guardado = await cache?.match(info.fichero);
  if (guardado) return new File([await guardado.blob()], info.fichero);
  const r = await fetch(info.fichero);
  if (!r.ok) throw new Error(`No se pudo descargar el mapa (${r.status})`);
  const datos = await r.arrayBuffer();
  // En la app nativa el fichero va dentro del APK, que está firmado: no puede llegar cambiado ni a
  // medias, y la huella de 15 MB costaba tiempo en cada arranque. En la web sí se comprueba (llega por la red)
  if (!esNativo() && (await sha256(datos)) !== info.sha256) throw new Error("El mapa descargado no coincide con su huella SHA-256");
  if (cache) {
    try {
      await cache.put(info.fichero, new Response(datos));
      for (const k of await caches.keys()) {
        if (k.startsWith(PREFIJO) && k !== nombre) await caches.delete(k); // mapas antiguos
      }
    } catch (e) {
      console.warn("El mapa no se ha podido guardar en el móvil:", e); // p. ej. sin espacio: se usa igual
    }
  }
  return new File([datos], info.fichero);
}
