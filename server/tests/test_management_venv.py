from pathlib import Path
import pytest
from management_venv import venv_metadata


def site(root):
    p = root / "lib/python3.12/site-packages"
    p.mkdir(parents=True)
    return p


def test_only_declared_metadata(tmp_path: Path):
    p = site(tmp_path)
    for name in ["demo-1.2+cpu", "demo-2.1", "private-1.1"]:
        (p / (name + ".dist-info")).mkdir()
    (p / "__editable__.demo-1.2+cpu.pth").write_text("raise RuntimeError('never executed')")
    (p / "demo-1.2+cpu.dist-info/METADATA").write_text("secret")
    data = venv_metadata(tmp_path, ("demo",))
    assert "secret" not in str(data) and "private" not in str(data)
    assert [(r["version"], r["editable_marker"]) for r in data["layouts"][0]["distributions"]] == [
        ("1.2+cpu", True), ("2.1", False)]


@pytest.mark.parametrize("where", ["lib", "lib/python3.12", "lib/python3.12/site-packages",
                                   "lib/python3.12/site-packages/demo-1.dist-info"])
def test_symlink_rejected(tmp_path, where):
    p = site(tmp_path)
    (p / "demo-1.dist-info").mkdir()
    leaf = tmp_path / where
    leaf.rename(tmp_path / "moved")
    leaf.symlink_to(tmp_path / "moved", target_is_directory=True)
    with pytest.raises(ValueError):
        venv_metadata(tmp_path, ("demo",))


def test_partial_input_is_not_success(tmp_path):
    (tmp_path / "lib").mkdir()
    for i in range(65):
        (tmp_path / "lib" / str(i)).mkdir()
    with pytest.raises(ValueError, match="limit"):
        venv_metadata(tmp_path, ("demo",))
    with pytest.raises(ValueError):
        venv_metadata(tmp_path, ("../demo",))
