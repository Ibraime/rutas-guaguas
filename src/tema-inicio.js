// Tema de la app (Claro u Oscuro): se aplica ANTES de pintar la página, para que no haya un
// destello del otro tema. Es un script clásico (los módulos se ejecutan después de pintar) y va
// en un fichero aparte (la CSP no deja código en línea). Misma clave que src/tema.js.
// La primera vez (sin tema guardado) toma el del sistema y lo guarda: desde ahí, siempre el
// último elegido. Si no se puede guardar, vale el del sistema hasta cerrar la app.
(() => {
  const CLAVE = "guaguas.tema.v1";
  let tema = null;
  try {
    tema = localStorage.getItem(CLAVE);
  } catch {
    // almacenamiento bloqueado: el del sistema
  }
  if (tema !== "claro" && tema !== "oscuro") {
    tema = globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "oscuro" : "claro";
    try {
      localStorage.setItem(CLAVE, tema);
    } catch {
      // no se puede guardar: se vuelve a tomar del sistema la próxima vez
    }
  }
  document.documentElement.dataset.tema = tema;
})();
