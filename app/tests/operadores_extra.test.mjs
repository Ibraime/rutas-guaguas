// Tests de los operadores adicionales, si los hay: los *.test.mjs de <carpeta>/tests/ de cada
// carpeta de la raíz con operador.toml (pipeline/operadores.py).

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
for (const d of readdirSync(RAIZ, { withFileTypes: true })) {
  const tests = join(RAIZ, d.name, "tests");
  if (!d.isDirectory() || !existsSync(join(RAIZ, d.name, "operador.toml")) || !existsSync(tests)) continue;
  for (const f of readdirSync(tests).filter((x) => x.endsWith(".test.mjs"))) await import(pathToFileURL(join(tests, f)).href);
}
