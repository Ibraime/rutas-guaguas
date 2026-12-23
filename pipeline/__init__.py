"""Pipeline de datos del planificador personal de guaguas (se ejecuta en el PC).

Un operador adicional vive en su propia carpeta de la raíz (la que tiene un ``operador.toml``, ver
pipeline/operadores.py). Su subcarpeta ``codigo/`` se suma aquí a la ruta de búsqueda del paquete:
sus módulos se importan y se lanzan como los demás (``python -m pipeline.<módulo>``) y, si la
carpeta no está, simplemente no existen. Un módulo de esta carpeta manda sobre otro del mismo nombre.
"""

from pathlib import Path as _Path

__path__ += [str(f.parent / "codigo") for f in sorted(_Path(__file__).resolve().parent.parent.glob("*/operador.toml"))]
