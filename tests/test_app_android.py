"""Tests del parche de app_android (sin red, sobre una copia falsa de node_modules)."""

import json

import pytest

from pipeline import app_android


def _falso(tmp_path, version, texto):
    """Crea un node_modules falso con el paquete parcheado.

    Parámetros:
        tmp_path: carpeta temporal de pytest.
        version: versión que declara el package.json falso.
        texto: contenido del fichero que toca el parche.
    """
    paquete, _, fichero, _, _ = app_android.PARCHES[0]
    base = tmp_path / "node_modules" / paquete
    (base / fichero).parent.mkdir(parents=True, exist_ok=True)
    (base / "package.json").write_text(json.dumps({"version": version}), encoding="utf-8")
    (base / fichero).write_text(texto, encoding="utf-8")
    return base / fichero


def test_parche_aplica_y_es_idempotente(tmp_path):
    _, version, _, viejo, nuevo = app_android.PARCHES[0]
    f = _falso(tmp_path, version, f"a\n{viejo}\nb\n")
    assert len(app_android.parchear(tmp_path)) == 1
    assert nuevo in f.read_text(encoding="utf-8") and viejo not in f.read_text(encoding="utf-8")
    assert app_android.parchear(tmp_path) == []


def test_parche_falla_si_no_encuentra_la_linea(tmp_path):
    _, version, _, _, _ = app_android.PARCHES[0]
    _falso(tmp_path, version, "otra cosa\n")
    with pytest.raises(SystemExit):
        app_android.parchear(tmp_path)


def test_parche_falla_con_otra_version(tmp_path):
    _, _, _, viejo, _ = app_android.PARCHES[0]
    _falso(tmp_path, "9.9.9", viejo)
    with pytest.raises(SystemExit):
        app_android.parchear(tmp_path)


def test_npx_no_instala_nada(tmp_path, monkeypatch):
    """Todas las llamadas a npx llevan --no-install: sin @capacitor/cli, "cap" es otro paquete de npm."""
    hechas = []
    (tmp_path / "firma").write_text("", encoding="utf-8")
    (tmp_path / "x.apk").write_text("", encoding="utf-8")
    monkeypatch.setattr(app_android, "parchear", lambda: [])
    monkeypatch.setattr(app_android, "preparar", lambda *_: None)
    monkeypatch.setattr(app_android, "_sdk", lambda: tmp_path)
    monkeypatch.setattr(app_android, "APK", tmp_path / "x.apk")
    monkeypatch.setattr(app_android, "_ejecutar", lambda cmd, *_: hechas.append(cmd))
    app_android.compilar({"android": {"firma": str(tmp_path / "firma"), "jdk": "jdk"}})
    npx = [c for c in hechas if c[0] == "npx"]
    assert len(hechas) == 2 and npx == [["npx", "--no-install", "cap", "sync", "android"]]


def test_gradle_con_hash_y_sin_plugins_que_no_se_usan():
    """La distribución de Gradle va fijada por versión y SHA-256, y no se baja el plugin de Google Services."""
    import re

    android = app_android.CARPETA / "android"
    p = (android / "gradle" / "wrapper" / "gradle-wrapper.properties").read_text(encoding="utf-8")
    assert re.search(r"^distributionUrl=https\\://services\.gradle\.org/distributions/gradle-[\d.]+-(all|bin)\.zip$", p, re.M)
    assert re.search(r"^distributionSha256Sum=[0-9a-f]{64}$", p, re.M)
    for f in (android / "build.gradle", android / "app" / "build.gradle"):
        assert "google-services" not in f.read_text(encoding="utf-8")


def test_el_proveedor_de_ficheros_solo_comparte_la_carpeta_de_fotos():
    """Ninguna ruta abierta (".", vacía o la raíz) en el FileProvider, que además no está exportado."""
    import xml.etree.ElementTree as ET

    main = app_android.CARPETA / "android" / "app" / "src" / "main"
    rutas = [(x.tag, x.get("path")) for x in ET.parse(main / "res" / "xml" / "file_paths.xml").getroot()]
    assert rutas == [("external-files-path", "Pictures/")]
    a = "{http://schemas.android.com/apk/res/android}"
    proveedores = ET.parse(main / "AndroidManifest.xml").getroot().findall(".//provider")
    assert [(p.get(a + "name"), p.get(a + "exported")) for p in proveedores] == [("androidx.core.content.FileProvider", "false")]


def test_version_fijada_en_package_json():
    paquete, version, _, _, _ = app_android.PARCHES[0]
    dep = json.loads((app_android.CARPETA / "package.json").read_text(encoding="utf-8"))["dependencies"][paquete]
    assert dep == version


def test_sonidos_de_los_avisos(tmp_path):
    """Los 2 WAV de los canales: mono, 16 bits, 22.050 Hz y duración del patrón."""
    import wave

    from pipeline import sonidos_avisos

    hechos = {f.name: f for f in sonidos_avisos.generar(tmp_path)}
    assert set(hechos) == {"aviso_preparate.wav", "aviso_timbre.wav"}
    duracion = {}
    for nombre, f in hechos.items():
        with wave.open(str(f)) as w:
            assert (w.getnchannels(), w.getsampwidth(), w.getframerate()) == (1, 2, 22050)
            duracion[nombre] = w.getnframes() / w.getframerate()
    assert abs(duracion["aviso_preparate.wav"] - 0.48) < 0.01
    assert abs(duracion["aviso_timbre.wav"] - 1.5) < 0.01
    # Los del repo son los que genera el script
    for nombre, f in hechos.items():
        assert (sonidos_avisos.CARPETA / nombre).read_bytes() == f.read_bytes()
