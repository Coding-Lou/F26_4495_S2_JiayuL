#!/usr/bin/env python3
"""Runs every panel query of the Performance Lab dashboards against Prometheus and reports
which panels return data (stdlib only).

    python3 deploy/perf-lab/grafana/check_panels.py [--prometheus http://127.0.0.1:9091] [--range 15m] [--only 07]

Variables are replaced the way a default dashboard load does: $scope=perf_lab, $run=.*, $instance=.*,
$__rate_interval=1m, $__range=<range>. Output: one line per panel, DATA / EMPTY / ERROR, and a
summary; exit code 1 on an ERROR (an invalid query), never on EMPTY (a metric that has not been
produced yet is reported, not hidden).
"""
import glob
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

here = os.path.dirname(os.path.abspath(__file__))
prom = "http://127.0.0.1:9091"
rng = "15m"
only = ""
args = sys.argv[1:]
while args:
    a = args.pop(0)
    if a == "--prometheus":
        prom = args.pop(0).rstrip("/")
    elif a == "--range":
        rng = args.pop(0)
    elif a == "--only":
        only = args.pop(0)  # file name prefix filter, for example 07 or 0[7-9]


def subst(expr):
    return (expr.replace("$__rate_interval", "1m").replace("$__range", rng).replace("$__interval", "1m")
            .replace("$scope", "perf_lab").replace("$run", ".*").replace("$instance", ".*"))


def query(expr):
    url = prom + "/api/v1/query?" + urllib.parse.urlencode({"query": subst(expr)})
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            body = json.load(r)
    except urllib.error.HTTPError as e:
        return "ERROR", e.read().decode()[:200]
    except Exception as e:  # noqa: BLE001
        return "ERROR", str(e)[:200]
    if body.get("status") != "success":
        return "ERROR", str(body)[:200]
    n = len(body["data"]["result"])
    return ("DATA" if n else "EMPTY"), n


errors = 0
for path in sorted(glob.glob(os.path.join(here, "dashboards", (only or "") + "*.json"))):
    dash = json.load(open(path))
    print(f"\n== {dash['title']} ({os.path.basename(path)})")
    total = with_data = 0
    for p in dash["panels"]:
        if p["type"] in ("row", "text"):
            continue
        results = [query(t["expr"]) for t in p.get("targets", [])]
        states = [r[0] for r in results]
        state = "ERROR" if "ERROR" in states else ("DATA" if "DATA" in states else "EMPTY")
        detail = ""
        if state == "ERROR":
            errors += 1
            detail = " | " + next(r[1] for r in results if r[0] == "ERROR")
        total += 1
        with_data += state == "DATA"
        series = [str(r[1]) for r in results if r[0] != "ERROR"]
        print(f"  {state:5} {p['title']}  [targets with data: {states.count('DATA')}/{len(states)}; series: {','.join(series)}]{detail}")
    print(f"  -> {with_data}/{total} panels return data")
sys.exit(1 if errors else 0)
