"""Run the offline preview scenarios or check the actual Windows archive."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
from time import monotonic

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
ACCEPTANCE = TOOLS / "acceptance-test.py"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", choices=("preview", "acceptance"))
    args = parser.parse_args()
    if not __debug__ or os.environ.get("PYTHONOPTIMIZE"):
        parser.error("Use a normal Python process. These scenarios rely on assertions.")
    if args.suite == "acceptance":
        paths = [ACCEPTANCE]
        inputs = ("Weave-Windows-x64.zip", "Weave-Acceptance.html")
    else:
        paths = sorted(p for p in TOOLS.glob("*-test.py") if p != ACCEPTANCE)
        inputs = ("Weave-Preview.html",)
    if not paths:
        parser.error("No browser scenarios found")
    for name in inputs:
        path = ROOT / "dist" / name
        if not path.is_file() or not path.stat().st_size:
            parser.error(f"Missing or empty input: dist/{name}")
    failed = []
    for path in paths:
        print(f"Running {path.name}", flush=True)
        start = monotonic()
        # Keep each scenario in its own interpreter, including its browser teardown.
        result = subprocess.run([sys.executable, str(path)], cwd=ROOT)
        if result.returncode:
            failed.append(path.name)
        print(f"{path.name} exited {result.returncode} in {monotonic()-start:.1f}s", flush=True)
    print(f"{args.suite}: {len(paths) - len(failed)}/{len(paths)} scenarios passed")
    if failed:
        raise SystemExit("Failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
