"""Compila la app nativa de Android (android_app/, Capacitor) e instala el APK por adb.

En un paso:
1. Copia la web y los datos (como servir_app.preparar) a android_app/publicar: app, Worker,
   red, trazos, sitios, grafo peatonal y fondo del mapa van DENTRO del APK (sin servidor).
2. `npx --no-install cap sync android`: los copia al proyecto Android y actualiza los plugins.
3. `gradlew assembleRelease`, firmado con la clave de [android] firma (fuera del repositorio).
   El versionCode sube solo en cada compilación (minutos desde 2026; android/app/build.gradle).
4. `adb install -r` en el móvil conectado (si hay uno; si no, solo deja el APK).

El APK lleva los datos dentro, para uso personal: es para el móvil de quien lo compila, nunca se publica.

Uso: python -m pipeline.app_android [--sin-instalar]
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from pipeline.config import RAIZ_PROYECTO, cargar_config
from pipeline.servir_app import preparar

CARPETA = RAIZ_PROYECTO / "android_app"
APK = CARPETA / "android" / "app" / "build" / "outputs" / "apk" / "release" / "app-release.apk"


def _sdk() -> Path:
    """Carpeta del Android SDK (ANDROID_HOME o la de Android Studio por defecto)."""
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    return Path(sdk) if sdk else Path(os.environ["LOCALAPPDATA"]) / "Android" / "Sdk"


def _ejecutar(cmd: list[str], cwd: Path, env: dict | None = None) -> None:
    """Ejecuta un comando y para si falla.

    Parámetros:
        cmd: comando y argumentos.
        cwd: carpeta de trabajo.
        env: entorno (None = el actual).
    """
    print(f"> {' '.join(cmd)}", flush=True)
    r = subprocess.run(cmd, cwd=cwd, env=env, shell=sys.platform == "win32" and cmd[0] == "npx")
    if r.returncode != 0:
        raise SystemExit(f"Falló: {' '.join(cmd)} (código {r.returncode})")


# Parches mínimos a dependencias de npm que el Android Gradle Plugin actual no acepta:
# (paquete, versión exacta, fichero, texto, sustituto). Solo se aplican a esa versión: con otra,
# compilar() para y avisa (hay que revisar si sigue haciendo falta).
PARCHES = [
    # AGP 9 ya no admite proguard-android.txt (lleva -dontoptimize); su sustituto es el -optimize
    ("@capacitor-community/background-geolocation", "1.3.2", "android/build.gradle",
     "getDefaultProguardFile('proguard-android.txt')", "getDefaultProguardFile('proguard-android-optimize.txt')"),
]


def parchear(carpeta: Path = CARPETA) -> list[str]:
    """Aplica PARCHES en <carpeta>/node_modules (idempotente y estricto).

    Falla (SystemExit) si la versión del paquete no es la del parche o si el fichero no tiene
    ni el texto a cambiar (una sola vez) ni el ya cambiado: así un cambio del plugin no pasa
    sin que nadie lo revise.

    Parámetros:
        carpeta: carpeta del proyecto nativo (android_app/; otra solo en los tests).

    Devuelve:
        los parches aplicados ahora (vacío si ya estaban).
    """
    import json

    hechos = []
    for paquete, version, fichero, viejo, nuevo in PARCHES:
        base = carpeta / "node_modules" / paquete
        v = json.loads((base / "package.json").read_text(encoding="utf-8"))["version"]
        if v != version:
            raise SystemExit(f"{paquete} {v}: el parche es para {version}; revisa si sigue haciendo falta (PARCHES)")
        f = base / fichero
        t = f.read_text(encoding="utf-8")
        n = t.count(viejo)
        if n == 1:
            f.write_text(t.replace(viejo, nuevo), encoding="utf-8")
            hechos.append(f"{paquete}/{fichero}")
        elif n > 1 or nuevo not in t:
            raise SystemExit(f"{paquete}/{fichero}: no encuentro la línea del parche (o sale {n} veces); revisa PARCHES")
    return hechos


def compilar(config: dict) -> Path:
    """Prepara la web, sincroniza Capacitor y compila el APK de release firmado.

    Parámetros:
        config: configuración cargada.
    Devuelve:
        la ruta del APK.
    """
    ca = config["android"]
    firma = Path(os.path.expanduser(ca["firma"]))
    if not firma.exists():
        raise SystemExit(f"Falta el fichero de la firma: {firma}")
    for p in parchear():
        print(f"Parche aplicado: {p}")
    preparar(config, CARPETA / "publicar")
    # --no-install: si falta @capacitor/cli, falla en vez de bajar de npm un paquete "cap" que no es Capacitor
    _ejecutar(["npx", "--no-install", "cap", "sync", "android"], CARPETA)
    env = dict(os.environ, JAVA_HOME=str(Path(ca["jdk"])), ANDROID_HOME=str(_sdk()))
    gradlew = CARPETA / "android" / ("gradlew.bat" if sys.platform == "win32" else "gradlew")
    _ejecutar([str(gradlew), "assembleRelease", f"-PfirmaPropiedades={firma.as_posix()}", "--console=plain"],
              CARPETA / "android", env)
    if not APK.exists():
        raise SystemExit(f"No se ha generado {APK}")
    return APK


def instalar(apk: Path) -> bool:
    """Instala el APK en el móvil conectado por adb (sustituye la versión anterior, conserva los datos).

    Parámetros:
        apk: fichero.
    Devuelve:
        True si se ha instalado; False si no hay ningún móvil conectado.
    """
    adb = shutil.which("adb") or str(_sdk() / "platform-tools" / "adb.exe")
    salida = subprocess.run([adb, "devices"], capture_output=True, text=True).stdout
    if not [l for l in salida.splitlines()[1:] if l.strip().endswith("device")]:
        print("Ningún móvil conectado por adb (depuración USB activada): APK sin instalar.")
        return False
    _ejecutar([adb, "install", "-r", str(apk)], RAIZ_PROYECTO)
    return True


def main() -> int:
    """Compila y, salvo --sin-instalar, instala."""
    apk = compilar(cargar_config())
    print(f"APK: {apk} ({apk.stat().st_size / 1e6:.1f} MB)")
    if "--sin-instalar" not in sys.argv[1:]:
        instalar(apk)
    return 0


if __name__ == "__main__":
    sys.exit(main())
