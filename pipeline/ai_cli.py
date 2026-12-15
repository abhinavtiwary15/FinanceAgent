"""Keep the Python CLI entry points on the same grounded renderer as the API."""

import argparse
from pathlib import Path
import subprocess
import sys


def main(kind):
    parser = argparse.ArgumentParser(description=f"Generate grounded GST {kind} output with provenance.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--record", help="A JSON reconciliation record.")
    group.add_argument("--batch", action="store_true", help="Read a JSON array from standard input.")
    group.add_argument("--run-tests", action="store_true", help="Run the shared grounding regression suite.")
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    if args.run_tests:
        return subprocess.run(["node", "--test", "tests/agent/ai-grounding.test.cjs"], cwd=root).returncode
    payload = args.record.encode("utf-8") if args.record is not None else sys.stdin.buffer.read()
    return subprocess.run(["node", "server/ai/ai-cli.js", kind], cwd=root, input=payload).returncode
