#!/usr/bin/env python3
"""Generates the four Performance Lab Grafana dashboards (Python standard library only).

    python3 deploy/perf-lab/grafana/build_dashboards.py

writes deploy/perf-lab/grafana/dashboards/*.json. The JSON files are committed; this script is
their source. Every panel states what it measures, its unit and, where it matters, a threshold.
Panels exist only for metrics that exist (or are part of the documented contract: see
docs/performance-lab/SPEC.md section 1). Application-wide counters say so in the title.

Conventions
  * Datasource uid "prometheus" (provisioned).
  * Time range is the run window: the Lab deep-links with ?from=<epoch ms>&to=<epoch ms>.
  * Dashboard 2 has a textbox variable "run" (default .*): the k6 `testid` tag, so
    ?var-run=<runId> narrows k6 panels to one run. Server-side panels use the time range only.
  * Business rejections (HTTP 409) are never drawn as errors; 5xx / timeouts are.
"""
import json
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dashboards")
DS = {"type": "prometheus", "uid": "prometheus"}
APP = 'application="activity-service"'
API = APP + ',uri=~"/api/group-events.*"'
JOIN = APP + ',method="POST",uri=~"/api/group-events/.*/registrations"'

GREEN, YELLOW, RED, BLUE = "green", "#EAB839", "red", "blue"
RATE = "$__rate_interval"


def steps(*pairs):
    """thresholds: steps((None,'green'),(1,'red'))"""
    return {"mode": "absolute", "steps": [{"color": c, "value": v} for v, c in pairs]}


class Board:
    def __init__(self, uid, title, description, tags, variables=None):
        self.uid, self.title, self.description = uid, title, description
        self.tags = tags
        self.variables = variables or []
        self.panels = []
        self.y = 0
        self.x = 0
        self.row_h = 0
        self.next_id = 1

    def _pid(self):
        pid = self.next_id
        self.next_id += 1
        return pid

    def row(self, title):
        self._wrap()
        self.panels.append({"type": "row", "title": title, "id": self._pid(), "collapsed": False,
                            "gridPos": {"h": 1, "w": 24, "x": 0, "y": self.y}, "panels": []})
        self.y += 1

    def _wrap(self):
        if self.x:
            self.y += self.row_h
            self.x = 0
            self.row_h = 0

    def add(self, panel, w, h):
        if self.x + w > 24:
            self._wrap()
        panel["id"] = self._pid()
        panel["gridPos"] = {"h": h, "w": w, "x": self.x, "y": self.y}
        self.panels.append(panel)
        self.x += w
        self.row_h = max(self.row_h, h)
        if self.x >= 24:
            self._wrap()

    # ----- panel builders -------------------------------------------------------------------
    def stat(self, title, expr, unit="short", desc="", thresholds=None, w=4, h=4, decimals=None,
             legend="", color_mode="background", instant=True, mappings=None, calc="lastNotNull"):
        d = {"unit": unit, "thresholds": thresholds or steps((None, BLUE)),
             "color": {"mode": "thresholds"}, "mappings": mappings or []}
        if decimals is not None:
            d["decimals"] = decimals
        self.add({
            "type": "stat", "title": title, "description": desc, "datasource": DS,
            "targets": [{"refId": "A", "expr": expr, "legendFormat": legend, "instant": instant,
                         "range": not instant, "datasource": DS}],
            "fieldConfig": {"defaults": d, "overrides": []},
            "options": {"colorMode": color_mode, "graphMode": "none", "justifyMode": "center",
                        "textMode": "value", "reduceOptions": {"calcs": [calc], "fields": "", "values": False}},
        }, w, h)

    def ts(self, title, targets, unit="short", desc="", w=12, h=8, thresholds=None, stack=False,
           minimum=None, maximum=None, draw="line", fill=10, overrides=None):
        d = {"unit": unit, "color": {"mode": "palette-classic"},
             "custom": {"drawStyle": draw, "lineWidth": 1, "fillOpacity": fill, "showPoints": "never",
                        "spanNulls": False, "stacking": {"mode": "normal" if stack else "none", "group": "A"},
                        "thresholdsStyle": {"mode": "line" if thresholds else "off"}}}
        if thresholds:
            d["thresholds"] = thresholds
        if minimum is not None:
            d["min"] = minimum
        if maximum is not None:
            d["max"] = maximum
        tg = []
        for i, t in enumerate(targets):
            expr, legend = t[0], t[1]
            tg.append({"refId": chr(65 + i), "expr": expr, "legendFormat": legend, "datasource": DS})
        self.add({
            "type": "timeseries", "title": title, "description": desc, "datasource": DS,
            "targets": tg,
            "fieldConfig": {"defaults": d, "overrides": overrides or []},
            "options": {"legend": {"displayMode": "table", "placement": "bottom", "calcs": ["lastNotNull", "max"]},
                        "tooltip": {"mode": "multi", "sort": "desc"}},
        }, w, h)

    def table(self, title, expr, desc="", w=12, h=8, unit="short", organize=None):
        self.add({
            "type": "table", "title": title, "description": desc, "datasource": DS,
            "targets": [{"refId": "A", "expr": expr, "format": "table", "instant": True, "datasource": DS}],
            "fieldConfig": {"defaults": {"unit": unit}, "overrides": []},
            "options": {"showHeader": True},
            "transformations": organize or [],
        }, w, h)

    def heatmap(self, title, expr, desc="", w=12, h=8):
        self.add({
            "type": "heatmap", "title": title, "description": desc, "datasource": DS,
            "targets": [{"refId": "A", "expr": expr, "format": "heatmap", "legendFormat": "{{le}}", "datasource": DS}],
            "options": {"calculate": False, "yAxis": {"unit": "s"}, "color": {"scheme": "Oranges", "mode": "scheme"},
                        "cellGap": 1, "tooltip": {"show": True}},
            "fieldConfig": {"defaults": {"unit": "s"}, "overrides": []},
        }, w, h)

    def text(self, title, markdown, w=24, h=4):
        self.add({"type": "text", "title": title, "options": {"mode": "markdown", "content": markdown}}, w, h)

    # ----- output -----------------------------------------------------------------------------
    def build(self):
        self._wrap()
        return {
            "uid": self.uid, "title": self.title, "description": self.description, "tags": ["performance-lab"] + self.tags,
            "schemaVersion": 39, "version": 1, "editable": False, "graphTooltip": 1, "timezone": "browser",
            "refresh": "5s", "time": {"from": "now-15m", "to": "now"},
            "timepicker": {"refresh_intervals": ["5s", "10s", "30s", "1m"]},
            "templating": {"list": self.variables}, "annotations": {"list": []},
            "links": [{"type": "dashboards", "title": "Performance Lab", "tags": ["performance-lab"],
                       "asDropdown": True, "includeVars": False, "keepTime": True}],
            "panels": self.panels,
        }


def zero_if_up(expr):
    """PostgreSQL aggregates return no row when there is nothing to count. Show 0 only while the
    exporter is up (a measured zero); when it is down the panel stays empty (N/A), never 0."""
    return f"{expr} or (max(pg_up) == 1) * 0"


def pct(expr_num, expr_den):
    # A counter that was never incremented has no series: count it as 0 while the denominator is measured.
    return f"100 * (({expr_num}) or (({expr_den}) * 0)) / clamp_min(({expr_den}), 1)"


def zero_when(expr, anchor):
    """Counters appear on first use. Show a measured 0 while `anchor` is measured; otherwise stay empty (N/A)."""
    return f"({expr}) or (({anchor}) * 0)"


def quantiles(bucket, selector, qs=(0.5, 0.95, 0.99), rng=RATE, by=""):
    out = []
    for p in qs:
        grp = f"le{',' + by if by else ''}"
        out.append((f"histogram_quantile({p}, sum by ({grp}) (rate({bucket}{{{selector}}}[{rng}])))", f"p{int(p * 100)}"))
    return out


SCOPE_VAR = {"name": "scope", "label": "Event scope", "type": "custom", "current": {"text": "perf_lab", "value": "perf_lab"},
             "query": "perf_lab,all", "options": [{"text": "perf_lab", "value": "perf_lab", "selected": True},
                                                  {"text": "all", "value": "all", "selected": False}],
             "description": "perf_lab: only events titled 'Perf-Lab ...' (created by the Lab). all: every event in activity_db."}
RUN_VAR = {"name": "run", "label": "k6 run id (testid regex)", "type": "textbox", "query": ".*",
           "current": {"text": ".*", "value": ".*"}, "options": [{"text": ".*", "value": ".*", "selected": True}],
           "description": "k6 `testid` tag; the Lab deep-links with ?var-run=<runId>. .* shows every run in the time range."}


# =============================================================================================
def business():
    b = Board("perf-business", "1 - Group Event Business Correctness",
              "Is registration correct? Authoritative PostgreSQL state (activity_db, read-only) and the "
              "application's own admission / fulfilment counters. No overselling, no duplicates, seats conserved.",
              ["business"], [SCOPE_VAR])
    b.text("How to read this dashboard",
           "**Authoritative state** comes from PostgreSQL (`postgres-exporter`, SELECT-only) for the chosen *Event scope*; "
           "it is what the correctness invariants are checked against. **Application-wide counters** (second section) are "
           "Micrometer counters of the whole activity-service process since it started: they include every event and every "
           "caller, not one run. The per-run PASS/FAIL verdict and per-event Redis inventory come from the Lab's verifier "
           "(no per-event Prometheus labels, by design). Set the time range to the run window.", h=4)

    b.row("Authoritative state: PostgreSQL (scope = $scope)")
    sc = '{scope="$scope"}'
    b.stat("Confirmed registrations", zero_if_up(f'sum(pg_groupevent_registrations_count{{scope="$scope",status="CONFIRMED"}})'),
           desc="Registrations in status CONFIRMED in PostgreSQL for the chosen scope (authoritative).", w=4)
    b.stat("Total capacity", zero_if_up(f"sum(pg_groupevent_events_capacity{sc})"), w=4,
           desc="Sum of group_events.capacity (authoritative capacity) for events in scope, all statuses.")
    b.stat("Seats taken (persisted)", zero_if_up(f"sum(pg_groupevent_events_seats_taken{sc})"), w=4,
           desc="Sum of group_events.seats_taken. Equals the CONFIRMED count when no work is in flight.")
    b.stat("Oversold seats", zero_if_up(f"sum(pg_groupevent_invariants_oversold_seats{sc})"), w=4,
           thresholds=steps((None, GREEN), (1, RED)),
           desc="Sum over events of max(0, active registrations - capacity). MUST be 0. Red = overselling.")
    b.stat("Duplicate active registrations", zero_if_up(f"sum(pg_groupevent_invariants_duplicate_active_registrations{sc})"), w=4,
           thresholds=steps((None, GREEN), (1, RED)),
           desc="Participants holding more than one active registration for one event. MUST be 0 "
                "(also enforced by a partial unique index).")
    b.stat("Events: seats_taken != CONFIRMED", zero_if_up(f"sum(pg_groupevent_invariants_seats_taken_mismatch_events{sc})"), w=4,
           thresholds=steps((None, GREEN), (1, YELLOW)),
           desc="Events whose persisted seats_taken differs from their CONFIRMED registrations. Must be 0 when quiescent; "
                "may flicker non-zero for an instant while a registration is being committed.")

    b.ts("Registrations by status (PostgreSQL)",
         [(f'sum by (status) (pg_groupevent_registrations_count{sc})', "{{status}}")],
         desc="Registrations per status over time, from PostgreSQL. CONFIRMED rises as the consumer fulfils admissions; "
              "FAILED are permanent rejections that released their seat.", w=12)
    b.ts("Seats: capacity vs persisted seats taken (PostgreSQL)",
         [(f"sum(pg_groupevent_events_capacity{sc})", "capacity"),
          (f"sum(pg_groupevent_events_seats_taken{sc})", "seats taken"),
          (f'sum(pg_groupevent_registrations_count{{scope="$scope",status="CONFIRMED"}})', "confirmed registrations")],
         desc="Seats taken must never exceed capacity (a DB CHECK enforces it), and must equal confirmed registrations "
              "once the consumer has caught up.", w=12)
    b.ts("Failed registrations by reason (PostgreSQL)",
         [(f'sum by (reason) (pg_groupevent_failed_count{sc})', "{{reason}}")],
         desc="FAILED registrations by failure_reason (CANCELLED, NOT_OPEN, CLOSED, FULL, EVENT_NOT_FOUND, PROCESSING_FAILED). "
              "Each one released its seat (compensation).", w=12)
    b.ts("Events by status (PostgreSQL)",
         [(f'sum by (status) (pg_groupevent_events_events{sc})', "{{status}}")],
         desc="Number of events in scope per status (OPEN, CANCELLED, COMPLETED).", w=12)

    b.row("Application-wide counters (whole activity-service process, all events; NOT a single run)")
    adm = "groupevent_admission_total"
    b.ts("Admission outcomes per second (application-wide)",
         [(f"sum by (outcome) (rate({adm}[{RATE}]))", "{{outcome}}")], unit="reqps",
         desc="Result of the atomic Redis admission per second. admitted = seat reserved; full/not_open/closed/cancelled = "
              "business rejections (HTTP 409, expected); duplicate = idempotent repeat; unavailable = Redis unreachable (503).",
         w=12, stack=True)
    b.ts("Admitted vs confirmed (application-wide, increase per interval)",
         [(f'sum(increase({adm}{{outcome="admitted"}}[{RATE}]))', "admitted (seat reserved in Redis)"),
          (f'sum(increase(groupevent_fulfillment_total{{result="confirmed"}}[{RATE}]))', "confirmed (committed in PostgreSQL)")],
         desc="Every admission should be followed by a confirmation (or a permanent failure). The confirmed line trails the "
              "admitted line while the consumer works through the stream.", w=12)
    anchor = f"sum(increase({adm}[$__range]))"
    for title, outcome, desc in [
        ("Admitted", "admitted", "Admissions that reserved a seat, over the selected time range."),
        ("Rejected: FULL", "full", "Joins rejected because no seat was left (HTTP 409 FULL). A business rule, not an error."),
        ("Duplicates (idempotent)", "duplicate", "Repeat joins by an already-admitted participant (HTTP 200)."),
    ]:
        b.stat(title + " (range)", zero_when(f'sum(increase({adm}{{outcome="{outcome}"}}[$__range]))', anchor), w=4, decimals=0, desc=desc)
    b.stat("Admission unavailable (range)", zero_when(f'sum(increase({adm}{{outcome="unavailable"}}[$__range]))', anchor), w=4, decimals=0,
           thresholds=steps((None, GREEN), (1, RED)),
           desc="Redis unreachable during admission (HTTP 503). Infrastructure failure: should be 0.")
    b.stat("Release failures (range)", "sum(increase(groupevent_redis_release_failed_total[$__range]))", w=4, decimals=0,
           thresholds=steps((None, GREEN), (1, RED)),
           desc="Redis seat release failed after a committed cancel/failure: a seat may be short until repaired. Should be 0.")
    b.stat("Dead-lettered (range)", "sum(increase(groupevent_fulfillment_dead_lettered_total[$__range]))", w=4, decimals=0,
           thresholds=steps((None, GREEN), (1, RED)),
           desc="Stream entries that exhausted their delivery attempts and were moved to the dead-letter stream.")

    b.ts("Fulfilment results per second (application-wide)",
         [(f"sum by (result) (rate(groupevent_fulfillment_total[{RATE}]))", "{{result}}")], unit="reqps",
         desc="What the stream consumer did with admissions: confirmed = new registration committed; already_active = redelivered "
              "duplicate (no new seat); not_admitted = admission withdrawn before fulfilment.", w=12, stack=True)
    b.ts("Permanent failures and compensation per second (application-wide)",
         [(f"sum by (reason) (rate(groupevent_fulfillment_failed_total[{RATE}]))", "failed: {{reason}}"),
          (f"sum by (result, path) (rate(groupevent_compensation_total[{RATE}]))", "compensation {{result}} ({{path}})")],
         unit="reqps",
         desc="A failed fulfilment records FAILED and releases the Redis seat (compensation applied). "
              "skipped = nothing to release (idempotent).", w=12)
    b.ts("Registration latency: admission to CONFIRMED (application-wide)",
         quantiles("groupevent_registration_latency_seconds_bucket", ""), unit="s",
         desc="Time from the stream entry (admission) to the committed registration, from the real histogram. Only CONFIRMED "
              "fulfilments are timed. Series appear after the first confirmation.", w=12,
         thresholds=steps((None, GREEN), (2, YELLOW), (10, RED)))
    b.ts("Mean registration latency (application-wide)",
         [(f"rate(groupevent_registration_latency_seconds_sum[{RATE}]) / clamp_min(rate(groupevent_registration_latency_seconds_count[{RATE}]), 1e-9)", "mean"),
          ("max_over_time(groupevent_registration_latency_seconds_max[1m])", "max (1 min window)")], unit="s",
         desc="Mean and recent maximum of the admission-to-confirmed time.", w=12)
    return b.build()


# =============================================================================================
def load():
    b = Board("perf-load", "2 - Load Test and API Performance",
              "How fast and how stable is the API under load? k6 client-side metrics next to the server-side HTTP metrics. "
              "Business rejections (409) are shown apart from infrastructure errors (5xx).",
              ["load"], [RUN_VAR])
    b.text("How to read this dashboard",
           "**k6 (client side)** panels need a load test started with `-o experimental-prometheus-rw --tag testid=<runId>`; "
           "they are empty otherwise. Use the *k6 run id* variable to select one run. **activity-service (server side)** panels "
           "come from Spring's `http_server_requests` histogram for `/api/group-events/**` and cover all callers in the time range. "
           "HTTP 409 (FULL, NOT_OPEN, CLOSED, CANCELLED) is a **business rejection**, not a failure; 5xx and timeouts are "
           "**infrastructure errors**. k6's own `http_req_failed` counts a 409 as failed unless the script marks it expected.", h=4)
    k = '{testid=~"$run"}'
    b.row("k6 load generator (client side)")
    b.stat("Virtual users now", f"sum(k6_vus{k})", w=4, desc="Active k6 virtual users (latest sample).")
    b.stat("Requests sent (range)", f"sum(increase(k6_http_reqs_total{k}[$__range]))", w=4, decimals=0,
           desc="HTTP requests k6 sent in the selected time range and run.")
    b.stat("Peak request rate", f"max(sum(rate(k6_http_reqs_total{k}[30s])))", unit="reqps", w=4, decimals=1, instant=False, calc="max",
           desc="Highest request rate k6 reached (30 s window). Hardware dependent: a laptop figure, not a production claim.")
    b.stat("p95 latency (max over range)", f"max(max_over_time(k6_http_req_duration_p95{k}[$__range]))", unit="s", w=4, decimals=3,
           thresholds=steps((None, GREEN), (0.5, YELLOW), (2, RED)),
           desc="Worst k6-measured p95 request duration in the range (client-observed, includes the edge proxy).")
    b.stat("k6 failed-request rate", f"max(k6_http_req_failed_rate{k})", unit="percentunit", w=4, decimals=2,
           thresholds=steps((None, GREEN), (0.01, YELLOW), (0.5, RED)),
           desc="Share of requests k6 counted as failed. Includes 409 business rejections unless the script declares them expected.")
    b.stat("k6 checks passed", f"min(k6_checks_rate{k})", unit="percentunit", w=4, decimals=2,
           thresholds=steps((None, RED), (0.95, YELLOW), (0.999, GREEN)),
           desc="Share of k6 checks that passed (lowest sample).")
    b.ts("k6 request rate by HTTP status", [(f"sum by (status) (rate(k6_http_reqs_total{k}[{RATE}]))", "{{status}}")], unit="reqps",
         desc="Client-side requests per second by status. 202 = accepted for processing, 200 = idempotent repeat, "
              "409 = business rejection, 5xx = infrastructure error.", w=12, stack=True)
    b.ts("k6 request duration (client side)",
         [(f"max(k6_http_req_duration_p50{k})", "p50"), (f"max(k6_http_req_duration_p95{k})", "p95"),
          (f"max(k6_http_req_duration_p99{k})", "p99"), (f"max(k6_http_req_duration_max{k})", "max")], unit="s",
         desc="Request duration as measured by k6 (trend stats p50/p95/p99/max pushed every 5 s).", w=12,
         thresholds=steps((None, GREEN), (0.5, YELLOW), (2, RED)))
    b.ts("k6 virtual users and iterations",
         [(f"sum(k6_vus{k})", "virtual users"), (f"sum(rate(k6_iterations_total{k}[{RATE}]))", "iterations/s")],
         desc="Load shape: concurrent virtual users and completed iterations per second.", w=12)
    b.ts("k6 data sent / received", [(f"sum(rate(k6_data_sent_total{k}[{RATE}]))", "sent"),
                                      (f"sum(rate(k6_data_received_total{k}[{RATE}]))", "received")], unit="Bps",
         desc="Network volume of the load generator.", w=12)

    b.row("activity-service HTTP API (server side, /api/group-events/**)")
    b.ts("Requests per second by outcome class",
         [(f'sum(rate(http_server_requests_seconds_count{{{API},status=~"2.."}}[{RATE}]))', "success (2xx: 200 / 201 / 202 / 204)"),
          (f'sum(rate(http_server_requests_seconds_count{{{API},status="409"}}[{RATE}]))', "business rejection (409)"),
          (f'sum(rate(http_server_requests_seconds_count{{{API},status=~"4..",status!="409"}}[{RATE}]))', "other client error (400/401/403/404)"),
          (f'sum(rate(http_server_requests_seconds_count{{{API},status=~"5.."}}[{RATE}]))', "INFRASTRUCTURE ERROR (5xx)")],
         unit="reqps", w=12, stack=True,
         desc="Server-side request rate split by outcome. 409 is an expected business rule; only the 5xx series is an infrastructure "
              "error.",
         overrides=[{"matcher": {"id": "byName", "options": "INFRASTRUCTURE ERROR (5xx)"},
                     "properties": [{"id": "color", "value": {"mode": "fixed", "fixedColor": "red"}}]},
                    {"matcher": {"id": "byName", "options": "business rejection (409)"},
                     "properties": [{"id": "color", "value": {"mode": "fixed", "fixedColor": "yellow"}}]}])
    b.ts("Join (POST registrations) requests per second by status",
         [(f"sum by (status) (rate(http_server_requests_seconds_count{{{JOIN}}}[{RATE}]))", "{{status}}")], unit="reqps", w=12, stack=True,
         desc="The registration endpoint only: 202 accepted (QUEUED), 200 idempotent, 409 business rejection, 503 Redis unavailable.")
    b.stat("Infrastructure error rate (range)",
           pct(f'sum(increase(http_server_requests_seconds_count{{{API},status=~"5.."}}[$__range]))',
               f"sum(increase(http_server_requests_seconds_count{{{API}}}[$__range]))"),
           unit="percent", w=4, decimals=2, thresholds=steps((None, GREEN), (0.1, YELLOW), (1, RED)),
           desc="5xx responses as a share of all /api/group-events requests in the range. 409 is NOT counted.")
    b.stat("Business rejections (409), range", f'sum(increase(http_server_requests_seconds_count{{{API},status="409"}}[$__range]))',
           w=4, decimals=0, desc="409 responses (FULL / NOT_OPEN / CLOSED / CANCELLED) in the range: expected behaviour once seats run out.")
    b.stat("Join requests (range)", f"sum(increase(http_server_requests_seconds_count{{{JOIN}}}[$__range]))", w=4, decimals=0,
           desc="POST /api/group-events/{id}/registrations requests handled in the range.")
    b.stat("Join p95 latency (range)", f"histogram_quantile(0.95, sum by (le) (increase(http_server_requests_seconds_bucket{{{JOIN}}}[$__range])))",
           unit="s", w=4, decimals=3, thresholds=steps((None, GREEN), (0.25, YELLOW), (1, RED)),
           desc="Server-side p95 of the join request over the range (HTTP handling time inside activity-service, excludes the edge).")
    b.stat("Join p99 latency (range)", f"histogram_quantile(0.99, sum by (le) (increase(http_server_requests_seconds_bucket{{{JOIN}}}[$__range])))",
           unit="s", w=4, decimals=3, thresholds=steps((None, GREEN), (0.5, YELLOW), (2, RED)),
           desc="Server-side p99 of the join request over the range.")
    b.stat("Join max latency (range)", f"max(max_over_time(http_server_requests_seconds_max{{{JOIN}}}[$__range]))",
           unit="s", w=4, decimals=3, instant=True,
           desc="Slowest single join recorded in the range (Micrometer rolling maximum).")
    b.ts("Requests in flight (server side)", [(f"sum(http_server_requests_active_seconds_gcount{{{APP}}})", "in flight")], w=12,
         desc="HTTP requests being handled at the same moment by activity-service (includes the metrics scrape, about 1). Shows real server-side concurrency.")
    b.ts("Join latency percentiles (server side)", quantiles("http_server_requests_seconds_bucket", JOIN), unit="s", w=12,
         thresholds=steps((None, GREEN), (0.5, YELLOW), (2, RED)),
         desc="p50 / p95 / p99 of POST /registrations, from the real histogram buckets (all statuses).")
    b.heatmap("Join latency distribution (server side)", f"sum by (le) (increase(http_server_requests_seconds_bucket{{{JOIN}}}[{RATE}]))",
              desc="Distribution of join durations over time (histogram buckets).")
    b.ts("Admission time inside the service (Redis Lua call)",
         quantiles("groupevent_admission_seconds_bucket", ""), unit="s", w=12,
         thresholds=steps((None, GREEN), (0.05, YELLOW), (0.25, RED)),
         desc="Time of the admission call alone (Redis Lua script). Needs the instrumented activity-service image "
              "(groupevent_admission_seconds_bucket); empty on older images.")
    b.ts("Read API latency (list / detail / my registrations)",
         [(f'histogram_quantile(0.95, sum by (le) (rate(http_server_requests_seconds_bucket{{{APP},method="GET",uri=~"/api/group-events.*"}}[{RATE}])))', "GET p95"),
          (f'histogram_quantile(0.99, sum by (le) (rate(http_server_requests_seconds_bucket{{{APP},method="GET",uri=~"/api/group-events.*"}}[{RATE}])))', "GET p99")],
         unit="s", w=12, desc="Server-side latency of the read endpoints, including the status poll of a registration.")
    b.table("Requests by endpoint and status (range)",
            f"sum by (method, uri, status) (increase(http_server_requests_seconds_count{{{API}}}[$__range])) > 0",
            desc="Every /api/group-events endpoint and status code in the selected range. 409 rows are business rejections.",
            w=24, h=8,
            organize=[{"id": "organize", "options": {"excludeByName": {"Time": True},
                                                      "renameByName": {"Value": "requests"}}}])
    return b.build()


# =============================================================================================
def streams():
    b = Board("perf-redis-streams", "3 - Redis Streams and Reliability",
              "Is no accepted registration lost? The admission stream, its consumer group (backlog, pending, reclaimed, dead-lettered), "
              "compensation, and the test-only fault switch.",
              ["redis", "reliability"])
    b.text("How to read this dashboard",
           "Admissions are appended to the Redis stream `groupevent:registrations` and fulfilled by a consumer group. "
           "**Lag** = entries not yet delivered to the group; **pending** = delivered but not acknowledged (a crashed or slow consumer); "
           "**reclaimed** = pending entries taken over by XCLAIM after `min-idle` (5 s in the Lab); **DLQ** = entries given up after "
           "the maximum delivery attempts. Series named `groupevent_stream_*`, `groupevent_fulfillment_reclaimed_total` and "
           "`groupevent_perf_fault` come from the instrumented activity-service image; `redis_stream_*` come from the Redis exporter "
           "and are an independent view of the same stream.", h=4)
    fk = 'stream="groupevent:registrations"'
    b.row("Stream state now (activity-service gauges, read from Redis at most once per second)")
    b.stat("Stream length", "max(groupevent_stream_length)", w=4, decimals=0,
           desc="XLEN of groupevent:registrations: entries in the stream (acknowledged entries stay until trimmed).")
    b.stat("Unread lag", "max(groupevent_stream_lag)", w=4, decimals=0, thresholds=steps((None, GREEN), (1, YELLOW), (1000, RED)),
           desc="Entries not yet delivered to the consumer group (XINFO GROUPS lag). Grows when the consumer is paused.")
    b.stat("Pending", "max(groupevent_stream_pending)", w=4, decimals=0, thresholds=steps((None, GREEN), (1, YELLOW), (1000, RED)),
           desc="Delivered but not acknowledged entries (XPENDING). Non-zero after a consumer crash until recovery.")
    b.stat("Dead-letter queue", "max(groupevent_stream_dlq_length)", w=4, decimals=0, thresholds=steps((None, GREEN), (1, RED)),
           desc="Entries in groupevent:registrations:dlq. MUST be 0 in a healthy run.")
    b.stat("Reclaimed (range)", "sum(increase(groupevent_fulfillment_reclaimed_total[$__range]))", w=4, decimals=0,
           desc="Pending entries taken over by XCLAIM in the selected range (recovery after a lost consumer).")
    b.stat("Fault switch", "max(groupevent_perf_fault)", w=4, instant=True,
           thresholds=steps((None, GREEN), (1, RED)),
           mappings=[{"type": "value", "options": {"0": {"text": "NONE (normal)", "index": 0}, "1": {"text": "FAULT ACTIVE", "index": 1}}}],
           desc="1 while a Lab fault (consumer paused / stopped after read) is active. Auto-resets to NONE after a bounded time.")
    b.ts("Stream backlog over time",
         [("max(groupevent_stream_length)", "length"), ("max(groupevent_stream_lag)", "unread lag"),
          ("max(groupevent_stream_pending)", "pending"), ("max(groupevent_stream_dlq_length)", "dead-lettered")],
         desc="Backlog of the registration stream. Lag climbs while the consumer is paused, then drains on recovery; pending climbs when "
              "entries are read but not acknowledged, then is reclaimed.", w=12)
    b.ts("Active fault mode (Lab only)", [('max by (mode) (groupevent_perf_fault)', "{{mode}}")],
         desc="groupevent_perf_fault{mode}: 1 for the active fault. Only present when the test-only switch is enabled (never in production).",
         w=12, draw="bars", fill=60, maximum=1, minimum=0)

    b.row("Independent view from the Redis exporter (redis_stream_*)")
    b.ts("Stream length and consumer-group state (Redis exporter)",
         [(f"max(redis_stream_length{{{fk}}})", "length"),
          (f"max(redis_stream_group_lag{{{fk}}})", "group lag"),
          (f"max(redis_stream_group_messages_pending{{{fk}}})", "group pending"),
          ('max(redis_key_size{key="groupevent:registrations:dlq"})', "DLQ length")],
         desc="Same stream seen by the Redis exporter (XINFO STREAM / GROUPS), scraped every 5 s.", w=12)
    b.ts("Consumers in the group (Redis exporter)",
         [(f"max(redis_stream_group_consumers{{{fk}}})", "consumers"),
          (f"max(redis_stream_groups{{{fk}}})", "groups")],
         desc="Consumer-group membership of the stream.", w=12)

    b.row("Fulfilment, retries and compensation (application-wide counters)")
    b.ts("Fulfilment results per second (application-wide)",
         [(f"sum by (result) (rate(groupevent_fulfillment_total[{RATE}]))", "{{result}}")], unit="reqps", w=12, stack=True,
         desc="Outcome of each stream entry handled: confirmed, already_active (duplicate/redelivered), not_admitted.")
    b.ts("Retries, reclaims and dead-letters per second (application-wide)",
         [(f"sum(rate(groupevent_fulfillment_retries_total[{RATE}]))", "retries (infrastructure failure, will retry)"),
          (f"sum(rate(groupevent_fulfillment_reclaimed_total[{RATE}]))", "reclaimed (XCLAIM)"),
          (f"sum(rate(groupevent_fulfillment_dead_lettered_total[{RATE}]))", "dead-lettered")], unit="reqps", w=12,
         desc="Reliability machinery at work. Reclaimed needs the instrumented image. Dead-lettered must stay 0.")
    b.ts("Permanent failures by reason (application-wide)",
         [(f"sum by (reason) (rate(groupevent_fulfillment_failed_total[{RATE}]))", "{{reason}}")], unit="reqps", w=12,
         desc="Entries failed permanently (event cancelled / closed / not open / full / event missing / retries exhausted).")
    b.ts("Inventory compensation (application-wide)",
         [(f"sum by (result, path) (rate(groupevent_compensation_total[{RATE}]))", "{{result}} - {{path}}"),
          (f"sum(rate(groupevent_redis_release_failed_total[{RATE}]))", "RELEASE FAILED")], unit="reqps", w=12,
         desc="Redis seat released after a permanent failure or cancel (applied) or already released (skipped: idempotent). "
              "A release failure leaves a seat short until repaired and must stay 0.")
    b.ts("Admission to CONFIRMED latency (application-wide)", quantiles("groupevent_registration_latency_seconds_bucket", ""),
         unit="s", w=12, thresholds=steps((None, GREEN), (2, YELLOW), (10, RED)),
         desc="Includes any reclaim delay: after a consumer loss the recovered entries show the min-idle wait.")
    b.ts("Seat counters vs PostgreSQL (all events)",
         [('sum(pg_groupevent_registrations_count{scope="all",status="CONFIRMED"})', "CONFIRMED in PostgreSQL"),
          ('sum(pg_groupevent_events_seats_taken{scope="all"})', "seats_taken in PostgreSQL")],
         desc="Persisted side of the Redis/PostgreSQL pair. Per-event Redis counters are checked by the Lab verifier, not exported as metrics.",
         w=12)
    return b.build()


# =============================================================================================
def infra():
    b = Board("perf-infra", "4 - Application and Infrastructure",
              "Is the machine healthy under load? JVM, GC, threads, CPU and connection pool of activity-service, plus PostgreSQL and Redis servers.",
              ["infrastructure"])
    b.text("Scope",
           "JVM and Hikari panels are activity-service only. PostgreSQL panels are the `activity_db` database (read-only exporter role). "
           "Redis panels are the demo Redis server. **There are no per-container CPU/memory panels:** cAdvisor does not work reliably "
           "on Docker Desktop, so container metrics are intentionally omitted; use `docker stats` for those.", h=3)
    b.row("activity-service: JVM")
    heap = f'jvm_memory_used_bytes{{{APP},area="heap"}}'
    b.ts("Heap memory", [(f"sum({heap})", "heap used"), (f'sum(jvm_memory_committed_bytes{{{APP},area="heap"}})', "heap committed"),
                         (f'sum(jvm_memory_max_bytes{{{APP},area="heap"}})', "heap max")], unit="bytes", w=8,
         desc="JVM heap. The demo caps the heap at 512 MiB (-Xmx512m).")
    b.ts("Memory pools", [(f'sum by (id) (jvm_memory_used_bytes{{{APP}}})', "{{id}}")], unit="bytes", w=8, stack=True,
         desc="Used bytes per memory pool (heap and non-heap).")
    b.ts("GC pause", [(f"sum by (cause) (rate(jvm_gc_pause_seconds_sum{{{APP}}}[{RATE}]))", "time paused/s: {{cause}}"),
                      (f"max(jvm_gc_pause_seconds_max{{{APP}}})", "longest pause")], unit="s", w=8,
         desc="Garbage-collection pause time per second of wall clock (first series) and the longest single pause.",
         thresholds=steps((None, GREEN), (0.2, YELLOW), (1, RED)))
    b.ts("Threads", [(f"jvm_threads_live_threads{{{APP}}}", "live"), (f"jvm_threads_peak_threads{{{APP}}}", "peak"),
                     (f'sum(jvm_threads_states_threads{{{APP},state="blocked"}})', "blocked")], w=8,
         desc="JVM threads. Blocked threads indicate lock contention.")
    b.ts("Requests in flight (HTTP)", [(f"sum(http_server_requests_active_seconds_gcount{{{APP}}})", "in flight")], w=8,
         desc="HTTP requests being handled right now (long-task timer). Includes the metrics scrape itself (about 1). "
              "Tomcat thread-pool metrics are not exported by this service, so there is no thread-pool panel.")
    b.ts("CPU", [(f"process_cpu_usage{{{APP}}}", "activity-service process"), (f"system_cpu_usage{{{APP}}}", "whole Docker VM")],
         unit="percentunit", w=8, maximum=1, minimum=0, thresholds=steps((None, GREEN), (0.7, YELLOW), (0.9, RED)),
         desc="CPU use of the JVM process and of the Docker VM it runs in (shared with every other container).")

    b.row("activity-service: database connection pool (HikariCP)")
    b.ts("Connections", [(f"hikaricp_connections_active{{{APP}}}", "active"), (f"hikaricp_connections_idle{{{APP}}}", "idle"),
                         (f"hikaricp_connections_pending{{{APP}}}", "pending (waiting threads)"),
                         (f"hikaricp_connections_max{{{APP}}}", "max")], w=12,
         desc="Pool state. Pending > 0 means requests wait for a database connection: the pool is the bottleneck.")
    b.ts("Connection acquire time and timeouts",
         [(f"rate(hikaricp_connections_acquire_seconds_sum{{{APP}}}[{RATE}]) / clamp_min(rate(hikaricp_connections_acquire_seconds_count{{{APP}}}[{RATE}]), 1e-9)", "mean acquire time"),
          (f"max(hikaricp_connections_acquire_seconds_max{{{APP}}})", "max acquire time"),
          (f"sum(rate(hikaricp_connections_timeout_total{{{APP}}}[{RATE}]))", "timeouts/s")], unit="s", w=12,
         desc="How long a thread waits for a connection. Timeouts are failures.")
    b.ts("Redis client command latency (Lettuce, mean per command)",
         [(f"sum by (db_operation) (rate(lettuce_seconds_sum{{{APP}}}[{RATE}])) / clamp_min(sum by (db_operation) (rate(lettuce_seconds_count{{{APP}}}[{RATE}])), 1e-9)", "{{db_operation}}")],
         unit="s", w=12,
         desc="Client-observed Redis command latency of activity-service, mean per command (EVALSHA = the admission script, XADD = stream append, "
              "XREADGROUP/XACK = the consumer). Lettuce exports a summary, so no percentiles.")
    b.ts("Log events by level", [(f"sum by (level) (rate(logback_events_total{{{APP}}}[{RATE}]))", "{{level}}")], w=12, unit="ops",
         desc="Application log lines per second by level: a rising ERROR rate accompanies failures.")

    b.row("PostgreSQL (activity_db)")
    pdb = 'datname="activity_db"'
    b.stat("PostgreSQL up", "min(pg_up)", w=3, thresholds=steps((None, RED), (1, GREEN)),
           mappings=[{"type": "value", "options": {"0": {"text": "DOWN", "index": 0}, "1": {"text": "UP", "index": 1}}}],
           desc="1 when the exporter can connect to PostgreSQL.")
    b.stat("Database size", f"max(pg_database_size_bytes{{{pdb}}})", unit="bytes", w=3, desc="Size of activity_db.")
    b.ts("Connections by state", [(f"sum by (state) (pg_stat_activity_count{{{pdb}}})", "{{state}}"),
                                  ("max(pg_settings_max_connections)", "max_connections")], w=9,
         desc="Backends connected to activity_db (idle, active, idle in transaction).")
    b.ts("Transactions per second", [(f"sum(rate(pg_stat_database_xact_commit{{{pdb}}}[{RATE}]))", "commits"),
                                     (f"sum(rate(pg_stat_database_xact_rollback{{{pdb}}}[{RATE}]))", "rollbacks")], unit="ops", w=9,
         desc="Commit and rollback rate. A rollback is normal for failed fulfilments but should be rare.")
    b.ts("Rows per second", [(f"sum(rate(pg_stat_database_tup_inserted{{{pdb}}}[{RATE}]))", "inserted"),
                             (f"sum(rate(pg_stat_database_tup_updated{{{pdb}}}[{RATE}]))", "updated"),
                             (f"sum(rate(pg_stat_database_tup_fetched{{{pdb}}}[{RATE}]))", "fetched")], unit="ops", w=8,
         desc="Row activity in activity_db: inserts are new registrations, updates are seats_taken and status changes.")
    b.ts("Locks and deadlocks", [(f"sum by (mode) (pg_locks_count{{{pdb}}})", "locks: {{mode}}"),
                                 (f"sum(rate(pg_stat_database_deadlocks{{{pdb}}}[{RATE}]))", "deadlocks/s")], w=8,
         desc="Held locks by mode and the deadlock rate (must be 0).", thresholds=None)
    b.ts("Buffer cache hit ratio", [(f"sum(rate(pg_stat_database_blks_hit{{{pdb}}}[{RATE}])) / clamp_min(sum(rate(pg_stat_database_blks_hit{{{pdb}}}[{RATE}])) + sum(rate(pg_stat_database_blks_read{{{pdb}}}[{RATE}])), 1e-9)", "hit ratio")],
         unit="percentunit", w=8, minimum=0, maximum=1, desc="Share of block reads served from memory.")

    b.row("Redis (demo server)")
    b.stat("Redis up", "min(redis_up)", w=3, thresholds=steps((None, RED), (1, GREEN)),
           mappings=[{"type": "value", "options": {"0": {"text": "DOWN", "index": 0}, "1": {"text": "UP", "index": 1}}}],
           desc="1 when the exporter can reach Redis.")
    b.stat("Keys", "sum(redis_db_keys)", w=3, decimals=0, desc="Keys in the demo Redis (seat counters, admitted sets, stream).")
    b.ts("Commands per second", [("sum(rate(redis_commands_processed_total[" + RATE + "]))", "all commands")], unit="ops", w=9,
         desc="Redis throughput. Each join is one Lua EVAL; each fulfilment adds stream commands.")
    b.ts("Command time by command (top)",
         [(f"topk(5, sum by (cmd) (rate(redis_commands_duration_seconds_total[{RATE}])))", "{{cmd}}")], unit="s", w=9,
         desc="Server time spent per command per second. High eval/evalsha = admission script cost.")
    b.ts("Memory", [("max(redis_memory_used_bytes)", "used"), ("max(redis_memory_max_bytes) > 0", "maxmemory")], unit="bytes", w=8,
         desc="Redis memory use (no maxmemory configured in the demo, so no limit line).")
    b.ts("Clients", [("max(redis_connected_clients)", "connected"), ("max(redis_blocked_clients)", "blocked")], w=8,
         desc="Connected and blocked client connections.")
    b.ts("Evictions and rejected connections", [(f"sum(rate(redis_evicted_keys_total[{RATE}]))", "evicted keys/s"),
                                                (f"sum(rate(redis_rejected_connections_total[{RATE}]))", "rejected connections/s")],
         unit="ops", w=8, desc="Must stay 0: an evicted seat counter would corrupt admission.")

    b.row("Monitoring pipeline")
    b.table("Scrape targets", "up", desc="1 = Prometheus can scrape the target; 0 = down.", w=12, h=6,
            organize=[{"id": "organize", "options": {"excludeByName": {"Time": True, "__name__": True},
                                                      "includeByName": {}, "renameByName": {"Value": "up"}}}])
    b.ts("Scrape duration", [("scrape_duration_seconds", "{{job}}")], unit="s", w=12, h=6,
         desc="How long each scrape takes: a slow scrape of activity-service can mean it is saturated.")
    return b.build()


BOARDS = [("01-group-event-business-correctness.json", business), ("02-load-test-and-api-performance.json", load),
          ("03-redis-streams-and-reliability.json", streams), ("04-application-and-infrastructure.json", infra)]

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for name, fn in BOARDS:
        with open(os.path.join(OUT, name), "w") as f:
            json.dump(fn(), f, indent=2, sort_keys=False)
            f.write("\n")
        print("wrote", name)
