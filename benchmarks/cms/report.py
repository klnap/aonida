"""Extract and aggregate completed observations without including private server logs."""
import csv
import json
import statistics
from math import ceil
import sys
from collections import defaultdict
from pathlib import Path

source, out = map(Path, sys.argv[1:])
out.mkdir(parents=True, exist_ok=True)
records = []
if source.is_file():
    records = [json.loads(line) for line in source.read_text().splitlines()]
else:
    for path in sorted(source.iterdir()):
        for line in path.read_text().splitlines():
            if line.startswith("RESULT "):
                record = json.loads(line[7:])
                if path.name.startswith("optimized-"):
                    record["who"] = "optimized"
                records.append(dict(record, source=path.name))
    (out / "samples.jsonl").write_text("".join(
        json.dumps(r, separators=(",", ":")) + "\n" for r in records))

complete = {r["source"] for r in records if r.get("name") == "recovered"}
groups = defaultdict(list)
for row in records:
    if "us" not in row:
        continue
    assert len(row["us"]) == row.get("ok", len(row["us"]))
    if row["mode"] == "pressure" and row["source"] not in complete:
        continue  # interrupted run retained in the raw evidence
    key = row["mode"], row["size"], row["name"], row.get("c", ""), row["who"]
    groups[key].append(row)


def median(values):
    return round(statistics.median(values), 3) if values else ""


with (out / "summary.csv").open("w") as handle:
    table = csv.writer(handle, lineterminator="\n")
    table.writerow(["mode", "rows", "case", "c", "participant", "runs", "successes", "errors",
                    "p50_ms", "min_p50", "max_p50", "p95_ms", "rps", "bytes_per_success",
                    "cpu_ms_per_success", "rss_MiB"])
    for key, group in sorted(groups.items()):
        medians = [sorted(r["us"])[(len(r["us"]) - 1) // 2] / 1000 for r in group if r["us"]]
        n = sum(len(r["us"]) for r in group)
        errors = sum(r.get("n", len(r["us"])) for r in group) - n
        values = [*key, len(group), n, errors, median(medians),
                  min(medians, default=""), max(medians, default="")]
        for col in ["p95", "rps", "bytes", "cpuMs", "rss"]:
            data = []
            for r in group:
                if col == "p95":
                    if len(r["us"]) >= 40:
                        data.append(sorted(r["us"])[ceil(.95 * len(r["us"])) - 1] / 1000)
                    continue
                if col not in r or r[col] is None:
                    continue
                if col == "bytes" and not r[col]:
                    continue
                divisor = {"cpuMs": len(r["us"]), "bytes": len(r["us"]), "rss": 1048576}.get(col, 1)
                if divisor:
                    data.append(r[col] / divisor)
            values.append(median(data))
        table.writerow(values)
