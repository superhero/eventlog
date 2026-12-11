"""Run pgFormatter over every input in one process inside one disposable tools container."""
import json
import re
import subprocess
import sys
entries = json.load(sys.stdin)
try:
    result = subprocess.run(
        ["perl", "/qa-pgformat-allman.pl", "--batch", "--no-rcfile", "--no-extra-line", "--keyword-case", "2",
         "--function-case", "0", "--type-case", "2", "--spaces", "2"],
        input=json.dumps([entry["source"] for entry in entries]), text=True, capture_output=True, timeout=300, check=False,
    )
except subprocess.TimeoutExpired:
    print("pgFormatter exceeded 300 seconds", file=sys.stderr)
    sys.exit(1)
if result.returncode:
    failed = re.match(r"input (\d+): ", result.stderr)
    entry = entries[int(failed.group(1))] if failed else {"file": "pgFormatter"}
    print(f'{entry["file"]}:{entry.get("line", 1)}:1: pgFormatter failed: {result.stderr}', file=sys.stderr)
    sys.exit(result.returncode)
outputs = json.loads(result.stdout)
if len(outputs) != len(entries):
    print("pgFormatter output count mismatch", file=sys.stderr)
    sys.exit(1)
json.dump(outputs, sys.stdout)
