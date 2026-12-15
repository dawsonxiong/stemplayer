"""Read-only P9 reporting. See docs/reliability.md for credentials and coverage."""

import argparse
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal
import json
from pathlib import Path
import subprocess
import sys


def storage():
    info = json.loads(
        subprocess.check_output(
            ["pnpm", "wrangler", "r2", "bucket", "info", "stem-player-audio", "--json"]
        )
    )
    # Wrangler rounds units for display, even in JSON. This is an estimate.
    size, unit = info["bucket_size"].split()
    multiplier = 1000 ** ["B", "kB", "MB", "GB", "TB", "PB"].index(
        "kB" if unit == "KB" else unit
    )
    return {
        "objects": int(info["object_count"]),
        "size": info["bucket_size"],
        "total_bytes": int(Decimal(size) * multiplier),
    }


def costs(period):
    raw = subprocess.check_output(
        ["modal", "billing", "report", "--for", period, "--show-resources", "--json"]
    )
    totals = Counter()
    for row in json.loads(raw):
        if row["description"] == "stem-demucs" and row.get("environment") == "main":
            totals[row["resource"]] += Decimal(row["cost"])
    return {
        "period": period,
        "posted_usd": {k: str(v) for k, v in totals.items()},
        "total_usd": str(sum(totals.values())),
    }


def cache(stream):
    # Wrangler emits a succession of pretty-printed JSON objects. Discard
    # request headers, URLs and all unrelated console logs.
    counts = Counter()
    limits = Counter()
    buf = ""
    try:
        for line in stream:
            if not buf and not line.lstrip().startswith("{"):
                continue
            buf += line
            try:
                row = json.loads(buf)
            except json.JSONDecodeError:
                if len(buf) > 2_000_000:
                    raise ValueError("Unexpected tail data")
                continue
            buf = ""
            for log in row.get("logs", []):
                for event in log.get("message", []):
                    if isinstance(event, str) and event.startswith("{"):
                        try:
                            event = json.loads(event)
                        except json.JSONDecodeError:
                            continue
                    if not isinstance(event, dict):
                        continue
                    if event.get("event") == "song_cache" and event.get("result") in {
                        "hit",
                        "reuse",
                        "miss",
                    }:
                        counts[event["result"]] += 1
                    if event.get("event") == "song_limit" and event.get("action") in {
                        "ticket",
                        "split",
                        "warm",
                    }:
                        limits[event["action"]] += 1
    except KeyboardInterrupt:
        pass
    n = sum(counts.values())
    return {
        "observed": n,
        "lookups": dict(counts),
        "hit_rate": counts["hit"] / n if n else None,
        "denied": dict(limits),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["storage", "cost", "cache"])
    parser.add_argument("--period", default="today")
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    if args.mode == "cost":
        report = costs(args.period)
    elif args.mode == "cache":
        report = cache(sys.stdin)
    else:
        report = storage()
        if args.previous:
            report["growth_bytes"] = (
                report["total_bytes"]
                - json.loads(args.previous.read_text())["total_bytes"]
            )
    print(
        json.dumps(
            {"as_of": datetime.now(timezone.utc).isoformat(), **report}, indent=2
        )
    )


if __name__ == "__main__":
    main()
