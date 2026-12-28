"""Verify the frozen historical F8 register from four read-only evidence directories."""
import csv
import json
import subprocess
import sys
from pathlib import Path

from compare import REGISTER, classify, number

CAPS = {"rate": "floorRate", "p95": "cap95", "rss": "rssCap", "body": "bodyCap", "acq95": "acq95Cap"}


def index(rows):
    result = {}
    for row in rows:
        key = row["id"]
        if not key or key in result:
            raise ValueError(f"Missing or duplicate workload {key}")
        result[key] = row
    return result


def verify(comparisons, limits, runs):
    if len(runs) != 4:
        raise ValueError("Expected control, candidate, repeat control and repeat candidate")
    for row in comparisons:
        key, metric = row["id"], row["metric"]
        cap = limits[key]
        if number(cap[CAPS[metric]]) != row["limit"]:
            raise ValueError(f"Changed limit for {key} {metric}")
        for i, run in enumerate(runs):
            observed = run[key]
            if observed["rounds"] != cap["rounds"] or int(observed["total"]) <= 0:
                raise ValueError(f"Incomplete rounds for {key} in run {i + 1}")
            expected = row["baseline" if i % 2 == 0 else "candidate"][i // 2]
            if number(observed[metric]) != expected:
                raise ValueError(f"Measurement mismatch for {key} {metric} in run {i + 1}")


def replay(root):
    # Same non-browser selection as m2-summary.py, without writing into the archive.
    script = REGISTER.with_name("c-summary.py").read_text(encoding="utf-8")
    script = script.replace("lines('browser')", "[]")
    runs, inventory = [], []
    for name in ("base", ".", "base2", "repeat"):
        directory = root / name
        output = subprocess.check_output([sys.executable, "-I", "-B", "-c", script], cwd=directory)
        if output != (directory / "results.csv").read_bytes():
            raise ValueError(f"Raw replay differs from archived summary in {name}")
        rows = index(csv.DictReader(output.decode("utf-8").splitlines()))
        runs.append(rows)
        with (directory / "core.jsonl").open(encoding="utf-8") as source:
            rejected = sum(len(item["rejected"]) for item in map(json.loads, source) if "key" in item)
        inventory.append(dict(series=name, workloads=len(rows), coreRejections=rejected,
                              samples=sum(int(row["total"]) for row in rows.values())))
    with REGISTER.open(encoding="utf-8", newline="") as source:
        report = classify(source)
    with REGISTER.with_name("c-results.csv").open(encoding="utf-8", newline="") as source:
        verify(report["comparisons"], index(csv.DictReader(source)), runs)
    return dict(historical=report["historical"], inventory=inventory)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: replay.py ARCHIVE")
    print(json.dumps(replay(Path(sys.argv[1])), indent=2))
