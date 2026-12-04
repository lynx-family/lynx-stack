#!/usr/bin/env python3
"""Compare two public hosts serving identical Lynx runtime bytes."""

import argparse
import csv
import hashlib
import json
import math
import os
import platform
import re
import statistics
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit


EXPECTED_SHA256 = "45904d9d065e5dd03d27d959145ea8d31f11f4331129a33b1c8aa020c307cf5e"
EXPECTED_SIZE = 41383256
SOURCES = {
    "volces": "https://lynx-genui-storage.tos-cn-beijing.volces.com/lynx_4_1_core_libs/liblynx_oss_amd64_linux.so",
    "github": "https://github.com/lynx-family/lynx-stack/releases/download/ci-download-probe-20261204/liblynx_oss_amd64_linux.so",
}
FIELDS = (
    "round", "source", "success", "curl_exit", "http_code", "error",
    "bytes", "sha256", "total_seconds", "dns_seconds", "connect_seconds",
    "tls_seconds", "first_byte_seconds", "remote_ip", "final_host",
    "redirects", "http_version",
)


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sanitize_error(error):
    # Redirects can contain signed asset URLs. Keep hosts, never their query strings.
    error = re.sub(r"https?://[^\s]+", lambda match: urlsplit(match[0]).hostname or "[url]", error)
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        value = os.getenv(key)
        if value:
            error = error.replace(value, "[proxy]")
    return error[:300]


def sample(round_number, source, directory):
    destination = directory / "runtime.so"
    destination.unlink(missing_ok=True)
    started = time.monotonic()
    command = [
        "curl", "--disable", "--location", "--fail", "--silent", "--show-error",
        "--retry", "0", "--connect-timeout", "20", "--max-time", "90",
        "--max-redirs", "10",
        "--proto", "=https", "--proto-redir", "=https",
        "--output", str(destination), "--write-out", "%{json}", SOURCES[source],
    ]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=100, check=False)
        metrics = json.loads(result.stdout) if result.stdout else {}
        exit_code = result.returncode
        error = result.stderr.strip() or metrics.get("errormsg") or ""
    except (subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
        metrics = {}
        exit_code = 124
        error = type(exc).__name__

    wall_seconds = round(time.monotonic() - started, 3)
    digest = file_sha256(destination) if destination.is_file() else ""
    size = destination.stat().st_size if destination.is_file() else 0
    final_host = urlsplit(metrics.get("url_effective") or "").hostname or ""
    row = {
        "round": round_number,
        "source": source,
        "success": exit_code == 0 and metrics.get("http_code") == 200
        and size == EXPECTED_SIZE and digest == EXPECTED_SHA256,
        "curl_exit": exit_code,
        "http_code": metrics.get("http_code", 0),
        "error": sanitize_error(error),
        "bytes": size,
        "sha256": digest,
        "total_seconds": metrics.get("time_total", wall_seconds),
        "dns_seconds": metrics.get("time_namelookup"),
        "connect_seconds": metrics.get("time_connect"),
        "tls_seconds": metrics.get("time_appconnect"),
        "first_byte_seconds": metrics.get("time_starttransfer"),
        "remote_ip": metrics.get("remote_ip"),
        "final_host": final_host,
        "redirects": metrics.get("num_redirects"),
        "http_version": metrics.get("http_version"),
    }
    destination.unlink(missing_ok=True)
    return row


def summary(rows, metadata):
    lines = [
        "# Identical runtime download comparison",
        "",
        f"Runner: `{metadata['runner']}`. Curl: `{metadata['curl_version']}`.",
        "No retries or local artifact cache; 20s connect timeout and 90s total deadline.",
        f"Every successful sample must match {EXPECTED_SIZE} bytes and `{EXPECTED_SHA256}`.",
        "",
        "| Source | Verified / attempted | Median success (s) | P95 success (s) |",
        "| --- | ---: | ---: | ---: |",
    ]
    for source in SOURCES:
        selected = [row for row in rows if row["source"] == source]
        durations = sorted(row["total_seconds"] for row in selected if row["success"])
        median = f"{statistics.median(durations):.3f}" if durations else "n/a"
        p95 = f"{durations[math.ceil(len(durations) * 0.95) - 1]:.3f}" if durations else "n/a"
        lines.append(f"| {source} | {len(durations)} / {len(selected)} | {median} | {p95} |")
    lines += ["", "Paired, alternating requests on this runner. A single sampling window does not establish a long-term failure rate.",
              "This uses curl, not the production reqwest client; the 90s success deadline also differs from production."]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=6)
    parser.add_argument("--replica", type=int, choices=(1, 2), default=1)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.rounds <= 12:
        parser.error("--rounds must be between 1 and 12")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    metadata = {
        "runner": os.getenv("RUNNER_NAME", platform.node()),
        "replica": args.replica,
        "run_id": os.getenv("GITHUB_RUN_ID"),
        "run_attempt": os.getenv("GITHUB_RUN_ATTEMPT"),
        "proxy_present": any(os.getenv(key) for key in ("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy")),
        "curl_version": subprocess.check_output(["curl", "--version"], text=True).splitlines()[0],
        "expected_sha256": EXPECTED_SHA256,
        "expected_size": EXPECTED_SIZE,
    }
    (args.output_dir / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(json.dumps(metadata), flush=True)

    rows = []
    with tempfile.TemporaryDirectory() as temporary, (args.output_dir / "results.csv").open("w", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=FIELDS)
        writer.writeheader()
        output.flush()
        for round_number in range(1, args.rounds + 1):
            # Alternate first source so changing network conditions do not favor one host.
            order = ("volces", "github") if (round_number + args.replica) % 2 == 0 else ("github", "volces")
            for source in order:
                row = sample(round_number, source, Path(temporary))
                rows.append(row)
                writer.writerow(row)
                output.flush()
                (args.output_dir / "summary.md").write_text(summary(rows, metadata))
                print(json.dumps(row), flush=True)
    for source in SOURCES:
        selected = [row for row in rows if row["source"] == source]
        passed = sum(row["success"] for row in selected)
        print(f"{source}: {passed}/{len(selected)} verified downloads", flush=True)
    # Keep failed samples visible in the artifact without failing the workflow.


if __name__ == "__main__":
    main()
