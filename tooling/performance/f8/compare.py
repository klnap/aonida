"""Recompute historical F8 masks independently of the stored decisions."""
import csv
import json
import math
from collections import Counter
from pathlib import Path
from statistics import median

REGISTER = Path(__file__).resolve().parents[3] / "docs/architecture/cache-audit/f8-gates.csv"
HEADER = "id,metric,limit,baseline1,candidate1,baseline2,candidate2,breach".split(",")


def number(value):
    result = float(value)
    if not math.isfinite(result) or result < 0:
        raise ValueError("Expected a finite nonnegative measurement")
    return result


def classify(stream):
    rows = csv.reader(stream, strict=True)
    if next(rows, None) != HEADER:
        raise ValueError("Unexpected F8 columns")
    seen = set()
    comparisons = []
    for workload, metric, limit, b1, c1, b2, c2, stored in rows:
        key = workload, metric
        if not workload.strip() or metric not in {"rate", "p95", "acq95", "body", "rss"} or key in seen:
            raise ValueError(f"Invalid or duplicate comparison {key}")
        seen.add(key)
        threshold = number(limit)
        values = list(map(number, (b1, c1, b2, c2)))
        failed = [v < threshold if metric == "rate" else v > threshold for v in values]
        mask = "".join("X" if flag else "-" for flag in failed)
        if mask != stored:
            raise ValueError(f"Stored mask mismatch for {key}, expected {mask}")
        group = "baseline" if any(failed[::2]) else ("clear", "single", "repeat")[sum(failed)]
        comparisons.append(dict(id=workload, metric=metric, limit=threshold, baseline=values[::2],
                                candidate=values[1::2], mask=mask, group=group))
    if len(seen) != 310:
        raise ValueError(f"Expected 310 comparisons, found {len(seen)}")
    return dict(historical=Counter(row["group"] for row in comparisons), comparisons=comparisons)


def summarize(rounds, *, expected_rounds=None, expected_samples=None):
    """One homogeneous cell, with None for missing rounds and failed observations."""
    reports = []
    for samples in rounds:
        if samples is None:
            reports.append(None)
            continue
        ordered = sorted(number(value) for value in samples if value is not None)
        count = len(ordered)
        result = dict(samples=len(samples), failures=len(samples) - count)
        if count:
            for rank in (50, 95, 99) if count >= 1000 else (50, 95):
                result[f"p{rank}"] = ordered[(rank * count - 1) // 100]
        reports.append(result)
    complete = bool(reports) and (expected_rounds is None or len(reports) == expected_rounds) and all(
        row and row["samples"] and not row["failures"]
        and (expected_samples is None or row["samples"] == expected_samples)
        for row in reports
    )
    summary = {}
    if complete:
        for key in ("p50", "p95", "p99"):
            if all(key in row for row in reports):
                values = [row[key] for row in reports]
                summary[key] = dict(low=min(values), median=median(values), high=max(values))
    return dict(rounds=reports, summary=summary, complete=complete)


if __name__ == "__main__":
    with REGISTER.open(encoding="utf-8", newline="") as source:
        print(json.dumps(classify(source), indent=2))
