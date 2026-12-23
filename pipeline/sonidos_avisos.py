"""Sonidos de los avisos de bajada de la app nativa (canales de Nativo.java).

Genera en android_app/android/app/src/main/res/raw/ 2 WAV mono de 16 bits a 22.050 Hz:
    aviso_preparate.wav   2 tonos suaves de 660 Hz.
    aviso_timbre.wav      2 veces 2 pitidos de 880 Hz (los de pitar() de app/src/enruta.js).

Si cambian, los canales necesitan un id nuevo (Android no deja cambiar el sonido de un canal ya
creado): ver CANAL_PREPARATE y CANAL_TIMBRE en Nativo.java.

Uso: python -m pipeline.sonidos_avisos
"""

from __future__ import annotations

import math
import struct
import wave
from pathlib import Path

from pipeline.config import RAIZ_PROYECTO

R = 22050
CARPETA = RAIZ_PROYECTO / "android_app" / "android" / "app" / "src" / "main" / "res" / "raw"


def tono(frec: float, dur: float, vol: float) -> list[float]:
    """Muestras de un pitido con subida rápida (20 ms) y bajada suave hasta el final.

    Parámetros:
        frec: frecuencia (Hz).
        dur: duración (s).
        vol: volumen máximo (0-1).
    """
    out = []
    for i in range(int(R * dur)):
        t = i / R
        env = min(1.0, t / 0.02) * max(0.0, 1 - max(0.0, t - 0.02) / (dur - 0.02)) ** 2
        out.append(vol * env * math.sin(2 * math.pi * frec * t))
    return out


def silencio(dur: float) -> list[float]:
    """Muestras de silencio.

    Parámetros:
        dur: duración (s).
    """
    return [0.0] * int(R * dur)


def guardar(ruta: Path, muestras: list[float]) -> None:
    """Escribe un WAV mono de 16 bits.

    Parámetros:
        ruta: fichero de salida.
        muestras: valores entre -1 y 1.
    """
    with wave.open(str(ruta), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(R)
        w.writeframes(b"".join(struct.pack("<h", int(max(-1.0, min(1.0, x)) * 32767)) for x in muestras))


def generar(carpeta: Path = CARPETA) -> list[Path]:
    """Genera los 2 sonidos.

    Parámetros:
        carpeta: destino (res/raw del proyecto Android; otra solo en los tests).

    Devuelve:
        los ficheros escritos.
    """
    carpeta.mkdir(parents=True, exist_ok=True)
    preparate = tono(660, 0.18, 0.5) + silencio(0.12) + tono(660, 0.18, 0.5)
    timbre = (tono(880, 0.2, 0.8) + silencio(0.05) + tono(880, 0.2, 0.8) + silencio(0.3)) * 2
    hechos = []
    for nombre, m in (("aviso_preparate.wav", preparate), ("aviso_timbre.wav", timbre)):
        guardar(carpeta / nombre, m)
        hechos.append(carpeta / nombre)
    return hechos


if __name__ == "__main__":
    for f in generar():
        print(f"{f} ({f.stat().st_size} bytes)")
