// Interfaz de promesas para hablar con el Web Worker del router desde la página.

export class ClienteRouter {
  /**
   * Crea el Worker (módulo).
   * @param {string|URL} urlWorker URL de worker.js.
   */
  constructor(urlWorker) {
    this.worker = new Worker(urlWorker, { type: "module" });
    this.siguiente = 1;
    this.pendientes = new Map();
    this.worker.onmessage = (ev) => {
      const { id, ok, resultado, error } = ev.data;
      const p = this.pendientes.get(id);
      if (!p) return;
      this.pendientes.delete(id);
      if (ok) p.resolver(resultado);
      else p.rechazar(new Error(error));
    };
    this.worker.onerror = (ev) => {
      // Error al cargar el propio Worker (p. ej. un módulo que no existe): falla todo lo pendiente
      for (const p of this.pendientes.values()) p.rechazar(new Error(ev.message || "Error en el Worker"));
      this.pendientes.clear();
    };
  }

  /**
   * Envía un mensaje y espera la respuesta.
   * @param {string} tipo cargar | info | buscar | lineas | recorridos | planificar | mapa | explicar.
   * @param {object} [datos] resto del mensaje.
   * @returns {Promise<any>}
   */
  llamar(tipo, datos = {}) {
    const id = this.siguiente++;
    return new Promise((resolver, rechazar) => {
      this.pendientes.set(id, { resolver, rechazar });
      this.worker.postMessage({ id, tipo, ...datos });
    });
  }
}
