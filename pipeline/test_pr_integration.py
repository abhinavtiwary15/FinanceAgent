#!/usr/bin/env python3
"""Run the durable local import contract against disposable loopback fixtures."""

from pathlib import Path
import subprocess


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    raise SystemExit(subprocess.run(["node", "--test", "tests/ingest/import-workflow.test.cjs"], cwd=root).returncode)
