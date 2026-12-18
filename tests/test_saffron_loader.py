import subprocess
import sys
from pathlib import Path


def test_loader_refuses_to_overwrite_existing_source(tmp_path: Path) -> None:
    source = tmp_path / "source.sqlite"
    source.write_bytes(b"existing source")
    loader = Path(__file__).resolve().parents[1] / "data/load_saffron.py"
    result = subprocess.run(
        [sys.executable, str(loader), "--pack", str(tmp_path), "--out", str(source)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0
    assert "Output already exists" in result.stderr
    assert source.read_bytes() == b"existing source"
