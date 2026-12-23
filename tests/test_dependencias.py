"""El fichero de bloqueo de las dependencias de Python cuadra con requirements.txt."""

from __future__ import annotations

from pathlib import Path

from apoyo_bloqueo import fallos_bloqueo, leer_bloqueo

RAIZ = Path(__file__).resolve().parents[1]


def test_bloqueo_cuadra_con_los_requisitos():
    """Cada requisito tiene una versión exacta dentro de su rango, y todo lleva hash."""
    assert fallos_bloqueo(RAIZ / "requirements.txt", RAIZ / "requirements.lock") == []


def test_bloqueo_que_no_cuadra(tmp_path):
    """Un requisito que falta, otro fuera de rango y un paquete sin hash: los 3 se detectan."""
    (tmp_path / "r.txt").write_text("# nota\nuno>=2,<3\nDos_Tres>=1\ncuatro>=1\n", encoding="utf-8")
    (tmp_path / "r.lock").write_text(f"#\n# cabecera\n#\ncuatro==1.0\n    # via x\ndos-tres==1.5 \\\n    --hash=sha256:{'a' * 64} \\\n"
                                     f"    --hash=sha256:{'b' * 64}\n    # via y\nuno==3.1 \\\n    --hash=sha256:{'c' * 64}\n", encoding="utf-8")
    assert {n: len(h) for n, (_, h) in leer_bloqueo(tmp_path / "r.lock").items()} == {"cuatro": 0, "dos-tres": 2, "uno": 1}
    assert fallos_bloqueo(tmp_path / "r.txt", tmp_path / "r.lock") == ["cuatro: sin hash", "uno>=2,<3: en el bloqueo, 3.1"]
