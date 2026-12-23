"""Validación de un GTFS con el MobilityData GTFS Validator (Java 17+).

Este módulo NO instala Java. Si no encuentra un Java válido o el .jar, devuelve
estado "pendiente" con las instrucciones para prepararlo.

Uso directo:
    python -m pipeline.validar                 -> valida datos/gtfs/municipales
    python -m pipeline.validar --descargar-jar -> descarga el .jar y verifica su SHA-256
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
from collections import Counter
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from pipeline.config import cargar_config, ruta_proyecto
from pipeline.descargar_municipales import calcular_sha256, descargar_url

COMANDO_INSTALAR_JAVA = "winget install --id EclipseAdoptium.Temurin.21.JRE -e"
# Rutas típicas de JDK/JRE modernos en Windows; útiles cuando en el PATH va primero
# un Java antiguo (p. ej. el javapath de Oracle Java 8).
PATRONES_JAVA_WINDOWS = [
    r"C:\Program Files\Eclipse Adoptium\*\bin\java.exe",
    r"C:\Program Files\Microsoft\jdk-*\bin\java.exe",
    r"C:\Program Files\Java\jdk-*\bin\java.exe",
    r"C:\Program Files\Zulu\*\bin\java.exe",
]


@dataclass
class JavaEncontrado:
    """Un ejecutable de Java y su versión principal (None si no se pudo leer)."""

    ruta: str
    version: int | None


@dataclass
class ResultadoValidacion:
    """Resultado de validar_gtfs().

    estado: "ok" (validó; puede haber errores en el feed), "pendiente" (falta Java o
    el .jar) o "fallo" (el validador no terminó correctamente).
    """

    estado: str
    mensaje: str
    errores: int = 0
    avisos: int = 0
    info: int = 0
    codigos: list[tuple[str, str, int]] = field(default_factory=list)
    ruta_informe: str | None = None
    java: list[JavaEncontrado] = field(default_factory=list)


def version_java(salida: str) -> int | None:
    """Extrae la versión principal de la salida de `java -version`.

    Admite el esquema antiguo ("1.8.0_511" -> 8) y el moderno ("17.0.2" -> 17, "21" -> 21).

    Parámetros:
        salida: texto de stdout+stderr de `java -version`.
    """
    m = re.search(r'version "(\d+)(?:\.(\d+))?', salida)
    if not m:
        return None
    principal = int(m.group(1))
    return int(m.group(2) or 0) if principal == 1 else principal


def _consultar_version(ruta: str) -> int | None:
    """Ejecuta `<ruta> -version` y devuelve la versión principal.

    Parámetros:
        ruta: ejecutable de Java.
    """
    try:
        r = subprocess.run([ruta, "-version"], capture_output=True, text=True, errors="replace", timeout=20)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return version_java(r.stdout + r.stderr)


def candidatos_java(config: dict[str, Any]) -> list[str]:
    """Lista ejecutables de Java candidatos, sin duplicados y por orden de preferencia.

    Orden: [validador].java de config.toml, JAVA_HOME, rutas típicas de Windows, PATH.

    Parámetros:
        config: configuración cargada.
    """
    rutas: list[str] = []
    if config["validador"].get("java"):
        rutas.append(config["validador"]["java"])
    if os.environ.get("JAVA_HOME"):
        rutas.append(str(Path(os.environ["JAVA_HOME"]) / "bin" / "java.exe"))
    for patron in PATRONES_JAVA_WINDOWS:
        rutas.extend(sorted(glob.glob(patron), reverse=True))
    if shutil.which("java"):
        rutas.append(shutil.which("java"))

    vistos, unicos = set(), []
    for r in rutas:
        clave = os.path.normcase(os.path.abspath(r))
        if clave not in vistos and Path(r).exists():
            vistos.add(clave)
            unicos.append(r)
    return unicos


def buscar_java(config: dict[str, Any]) -> tuple[str | None, list[JavaEncontrado]]:
    """Devuelve el primer Java con versión >= mínima y la lista de todos los revisados.

    Parámetros:
        config: configuración cargada.
    """
    minima = config["validador"]["java_version_minima"]
    revisados = [JavaEncontrado(r, _consultar_version(r)) for r in candidatos_java(config)]
    valido = next((j.ruta for j in revisados if j.version and j.version >= minima), None)
    return valido, revisados


def resumir_informe(informe: dict[str, Any]) -> tuple[Counter, list[tuple[str, str, int]]]:
    """Cuenta avisos por severidad en un report.json del validador.

    Parámetros:
        informe: contenido de report.json ya parseado.

    Devuelve (contador por severidad, lista (severidad, código, total) ordenada de
    más grave a menos y, dentro de cada severidad, por total descendente).
    """
    por_severidad: Counter = Counter()
    codigos = []
    for aviso in informe.get("notices", []):
        sev = aviso.get("severity", "DESCONOCIDA")
        total = int(aviso.get("totalNotices", 0))
        por_severidad[sev] += total
        codigos.append((sev, aviso.get("code", "?"), total))
    orden = {"ERROR": 0, "WARNING": 1, "INFO": 2}
    codigos.sort(key=lambda c: (orden.get(c[0], 3), -c[2]))
    return por_severidad, codigos


def validar_gtfs(config: dict[str, Any], entrada: Path, salida: Path) -> ResultadoValidacion:
    """Ejecuta el validador sobre un GTFS (carpeta o ZIP) y resume el informe.

    Parámetros:
        config: configuración cargada.
        entrada: carpeta extraída o ZIP del GTFS.
        salida: carpeta donde el validador deja report.json y report.html.
    """
    cfg = config["validador"]
    java, revisados = buscar_java(config)
    jar = ruta_proyecto(cfg["jar"])

    pendientes = []
    if not java:
        vistos = ", ".join(f"{Path(j.ruta).name} v{j.version}" for j in revisados) or "ninguno"
        pendientes.append(
            f"Falta Java {cfg['java_version_minima']}+ (encontrados: {vistos}). "
            f"Instálalo con: {COMANDO_INSTALAR_JAVA}"
        )
    if not jar.exists():
        pendientes.append(f"Falta el validador ({jar.name}). Descárgalo con: python -m pipeline.validar --descargar-jar")
    if pendientes:
        return ResultadoValidacion("pendiente", " | ".join(pendientes), java=revisados)

    salida.mkdir(parents=True, exist_ok=True)
    # Se pasa la lista de argumentos sin shell: no hay riesgo de inyección por rutas.
    comando = [java, "-jar", str(jar), "-i", str(entrada), "-o", str(salida), "-c", cfg["pais"], "-svu"]
    try:
        r = subprocess.run(comando, capture_output=True, text=True, errors="replace", timeout=cfg["timeout_s"])
    except subprocess.TimeoutExpired:
        return ResultadoValidacion("fallo", f"El validador superó {cfg['timeout_s']} s", java=revisados)

    ruta_informe = salida / "report.json"
    if r.returncode != 0 or not ruta_informe.exists():
        cola = (r.stderr or r.stdout).strip()[-800:]
        return ResultadoValidacion("fallo", f"Código {r.returncode}. {cola}", java=revisados)

    por_sev, codigos = resumir_informe(json.loads(ruta_informe.read_text(encoding="utf-8")))
    return ResultadoValidacion(
        "ok",
        "Validación completada",
        errores=por_sev["ERROR"],
        avisos=por_sev["WARNING"],
        info=por_sev["INFO"],
        codigos=codigos,
        ruta_informe=str(salida / "report.html"),
        java=revisados,
    )


def descargar_jar(config: dict[str, Any]) -> Path:
    """Descarga el .jar del validador y verifica su SHA-256 antes de guardarlo.

    Si el hash no coincide con el de config.toml, no se guarda nada: un .jar
    alterado ejecutaría código arbitrario en el PC.

    Parámetros:
        config: configuración cargada.
    """
    cfg = config["validador"]
    destino = ruta_proyecto(cfg["jar"])
    d = descargar_url(
        cfg["url_jar"], config["proyecto"]["user_agent"], timeout_s=120,
        reintentos=3, espera_s=5, tamano_maximo_bytes=200 * 1024 * 1024,
    )
    sha = calcular_sha256(d.contenido)
    if sha != cfg["sha256_jar"]:
        raise RuntimeError(f"SHA-256 no coincide: esperado {cfg['sha256_jar']}, obtenido {sha}")
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_bytes(d.contenido)
    return destino


def main() -> None:
    """Punto de entrada de línea de comandos (ver docstring del módulo)."""
    parser = argparse.ArgumentParser(description="Validador GTFS (MobilityData)")
    parser.add_argument("--descargar-jar", action="store_true", help="descarga y verifica el .jar")
    args = parser.parse_args()
    config = cargar_config()
    if args.descargar_jar:
        print(f"Validador guardado en {descargar_jar(config)} (SHA-256 verificado)")
        return
    gtfs = ruta_proyecto(config["rutas"]["gtfs"])
    print(json.dumps(asdict(validar_gtfs(config, gtfs / "municipales", gtfs / "validacion" / "municipales")),
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
