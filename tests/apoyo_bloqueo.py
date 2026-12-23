"""Comprobaciones de un fichero de bloqueo de pip (requirements.lock), sin red."""

from __future__ import annotations

import re
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name


def leer_bloqueo(ruta: Path) -> dict[str, tuple[str, list[str]]]:
    """Paquetes de un fichero de bloqueo: nombre normalizado -> (versión exacta, hashes SHA-256).

    Parámetros:
        ruta: requirements.lock generado con pip-compile --generate-hashes.
    """
    paquetes: dict[str, tuple[str, list[str]]] = {}
    for bloque in re.split(r"\n(?=[A-Za-z0-9])", ruta.read_text(encoding="utf-8")):
        if m := re.match(r"([A-Za-z0-9._-]+)==(\S+)", bloque):
            paquetes[canonicalize_name(m[1])] = (m[2], re.findall(r"--hash=sha256:([0-9a-f]{64})\b", bloque))
    return paquetes


def fallos_bloqueo(requisitos: Path, bloqueo: Path) -> list[str]:
    """Lo que no cuadra entre un requirements.txt y su fichero de bloqueo (lista vacía = bien).

    Parámetros:
        requisitos: requirements.txt con rangos.
        bloqueo: su requirements.lock.
    """
    paquetes = leer_bloqueo(bloqueo)
    fallos = [f"{n}: sin hash" for n, (_, hashes) in paquetes.items() if not hashes]
    for linea in requisitos.read_text(encoding="utf-8").splitlines():
        if not (linea := linea.split("#")[0].strip()):
            continue
        r = Requirement(linea)
        version = paquetes.get(canonicalize_name(r.name), (None,))[0]
        if version is None or version not in r.specifier:
            fallos.append(f"{linea}: en el bloqueo, {version}")
    return fallos
