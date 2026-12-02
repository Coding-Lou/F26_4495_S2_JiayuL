#!/usr/bin/env python3
"""Generates the Performance Lab Grafana dashboards (01-06 here, 07-10 in event_dashboards.py) (Python standard library only).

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
             legend="", color_mode="background", instant=True, mappings=None, calc="lastNotNull", no_value=None):
        d = {"unit": unit, "thresholds": thresholds or steps((None, BLUE)),
             "color": {"mode": "thresholds"}, "mappings": mappings or []}
        if decimals is not None:
            d["decimals"] = decimals
        if no_value is not None:
            d["noValue"] = no_value
        self.add({
            "type": "stat", "title": title, "description": desc, "datasource": DS,
            "targets": [{"refId": "A", "expr": expr, "legendFormat": legend, "instant": instant,
                         "range": not instant, "datasource": DS}],
            "fieldConfig": {"defaults": d, "overrides": []},
            "options": {"colorMode": color_mode, "graphMode": "none", "justifyMode": "center",
                        "textMode": "value", "reduceOptions": {"calcs": [calc], "fields": "", "values": False}},
        }, w, h)

    def ts(self, title, targets, unit="short", desc="", w=12, h=8, thresholds=None, stack=False,
           minimum=None, maximum=None, draw="line", fill=10, overrides=None, no_value=None):
        d = {"unit": unit, "color": {"mode": "palette-classic"},
             "custom": {"drawStyle": draw, "lineWidth": 1, "fillOpacity": fill, "showPoints": "never",
                        "spanNulls": False, "stacking": {"mode": "normal" if stack else "none", "group": "A"},
                        "thresholdsStyle": {"mode": "line" if thresholds else "off"}}}
        if thresholds:
            d["thresholds"] = thresholds
        if no_value is not None:
            d["noValue"] = no_value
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

    def table(self, title, expr, desc="", w=12, h=8, unit="short", organize=None, no_value=None):
        defaults = {"unit": unit}
        if no_value is not None:
            defaults["noValue"] = no_value
        self.add({
            "type": "table", "title": title, "description": desc, "datasource": DS,
            "targets": [{"refId": "A", "expr": expr, "format": "table", "instant": True, "datasource": DS}],
            "fieldConfig": {"defaults": defaults, "overrides": []},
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
                       "asDropdown": True, "includeVars": False, "keepTime": True}]
                     + ([{"type": "dashboards", "title": "Cache dashboards (same time range)", "tags": ["cache"],
                          "asDropdown": True, "includeVars": True, "keepTime": True}] if "cache" in self.tags else [])
                     + ([{"type": "dashboards", "title": "Event-driven dashboards (same time range)", "tags": ["event-driven"],
                          "asDropdown": True, "includeVars": False, "keepTime": True}] if "event-driven" in self.tags else []),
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


# =============================================================================================
# Multi-layer cache dashboards (Group Event read path: L0 request scope, L1 Caffeine, L2 Redis,
# L3 PostgreSQL). Prometheus names are the Micrometer names of readcache/ReadCacheMetrics.java.
# =============================================================================================
CSEL = APP + ',instance=~"$instance"'
INSTANCE_VAR = {
    "name": "instance", "label": "activity-service instance", "type": "query", "datasource": DS,
    "query": {"query": 'label_values(otc_cache_reads_total{application="activity-service"}, instance)', "refId": "inst"},
    "refresh": 2, "includeAll": True, "multi": True, "allValue": ".*",
    "current": {"selected": True, "text": "All", "value": "$__all"}, "options": [],
    "description": "Every replica of activity-service (scripts/perf-lab-up.sh --instances 2). Each has its own Caffeine, "
                   "the same Redis and PostgreSQL.",
}
READ_URI = 'uri="/api/group-events/{eventId}",method="GET"'
X_DETAIL = ',resource="event_detail"'
X_LAYERS = ',layer=~"l0|l1|l2"'
X_COALESCED = ',source="coalesced"'


def c_rate(metric, extra=""):
    return f"rate({metric}{{{CSEL}{extra}}}[{RATE}])"


def c_inc(metric, extra=""):
    return f"sum(increase({metric}{{{CSEL}{extra}}}[$__range]))"


def c_zero(expr):
    """Counters appear on first use: show a measured 0 while the replica is up, N/A when it is not scraped."""
    return f'({expr}) or (sum(up{{job="activity-service",instance=~"$instance"}}) * 0)'


def layer_ratio(layer):
    tot = c_inc("otc_cache_requests_total", f',layer="{layer}",outcome=~"hit|miss"')
    hit = c_inc("otc_cache_requests_total", f',layer="{layer}",outcome="hit"')
    return f"100 * (({hit}) or (({tot}) * 0)) / clamp_min({tot}, 1)"


def hq(q, bucket, extra="", by=""):
    grp = "le" + ("," + by if by else "")
    return f"histogram_quantile({q}, sum by ({grp}) (rate({bucket}{{{CSEL}{extra}}}[{RATE}])))"


def cache_perf():
    b = Board("otc-cache-performance", "5 - Multi-Layer Cache Performance",
              "Group Event detail read path: L0 request scope, L1 Caffeine, L2 Redis, L3 PostgreSQL. Hit ratios, origin "
              "(PostgreSQL) load, latency. All series come from the activity-service replicas chosen by Instance.",
              ["cache"], [INSTANCE_VAR])
    b.text("How to read this dashboard",
           "**Per-layer hit ratio** = hits / (hits + misses) of that layer *only for the requests that reached it* "
           "(L2 only sees L1 misses). **End-to-end cache effectiveness** = share of logical reads that did NOT cause a "
           "PostgreSQL origin load (coalesced followers count as served without a load). **Origin loads** are statements "
           "really sent to PostgreSQL by the cache; they are not all database activity (registrations are separate). "
           "Counters are application-wide for the chosen replicas; the Lab's recorded runs hold the per-experiment numbers. "
           "A panel shows N/A, never 0, when nothing has been measured.\n\n"
           "**Time window matters.** Every figure covers the time range selected at the top right, and the default range mixes "
           "whatever ran in it: warm reads, cold stampedes, and the Lab's deliberately UNCACHED / UNCOALESCED strategies. A "
           "whole-hour aggregate is therefore NOT the performance of the cached path. To inspect one experiment, open its "
           "recorded run in the Lab and press *View in Grafana*: it opens this dashboard with that run's absolute "
           "from/to (run start minus 5 s, run end plus 15 s).", h=6)

    b.row("Key figures for the SELECTED time range only (mixed workloads unless opened from a Lab run)")
    reads = c_inc("otc_cache_reads_total")
    origin = c_inc("otc_cache_reads_total", ',source="origin"')
    b.stat("End-to-end cache effectiveness (selected range)",
           f"100 * (1 - (({origin}) or (({reads}) * 0)) / clamp_min({reads}, 1))", unit="percent", decimals=1,
           desc="Share of logical event-detail reads that caused no PostgreSQL origin load (L0, L1, L2 hits and coalesced followers) in the SELECTED range. "
                "It includes any UNCACHED or UNCOALESCED Lab strategy that ran in the range; use a Lab run's own time window for one experiment.",
           thresholds=steps((None, RED), (50, YELLOW), (90, GREEN)), w=3)
    b.stat("L0 hit ratio", layer_ratio("l0"), unit="percent", decimals=1,
           desc="Request-scoped cache. The detail endpoint reads once per request, so L0 only hits in request compositions "
                "that read the same resource twice (see the design document).", thresholds=steps((None, BLUE)), w=3)
    b.stat("L1 hit ratio (Caffeine)", layer_ratio("l1"), unit="percent", decimals=1,
           desc="Hits / (hits + misses) of the JVM-local Caffeine cache.", thresholds=steps((None, RED), (50, YELLOW), (90, GREEN)), w=3)
    b.stat("L2 hit ratio (Redis)", layer_ratio("l2"), unit="percent", decimals=1,
           desc="Of the reads that missed L1 and reached Redis, the share found there. Redis errors are not counted as misses.",
           thresholds=steps((None, BLUE)), w=3)
    b.stat("Metadata origin loads/s (event_detail only)", c_zero(f"sum({c_rate('otc_cache_origin_loads_total', X_DETAIL)})"),
           unit="ops", decimals=2, desc="Metadata loads only: cache misses that reached the origin. NOT fence-recovery queries (event_revision) and NOT all database activity; see the PostgreSQL work row.",
           thresholds=steps((None, GREEN), (5, YELLOW), (20, RED)), w=3)
    b.stat("Read requests/s", f"sum(rate(http_server_requests_seconds_count{{{CSEL},{READ_URI}}}[{RATE}]))", unit="reqps",
           decimals=1, desc="GET /api/group-events/{eventId} as seen by Spring MVC (application-wide).", thresholds=steps((None, BLUE)), w=3)
    b.stat("Read P95 latency", hq(0.95, "http_server_requests_seconds_bucket", "," + READ_URI), unit="s", decimals=4,
           desc="Server-side latency of the event detail endpoint (excludes the client and the edge).", thresholds=steps((None, GREEN), (0.1, YELLOW), (0.5, RED)), w=3)
    b.stat("Read P99 latency", hq(0.99, "http_server_requests_seconds_bucket", "," + READ_URI), unit="s", decimals=4,
           desc="99th percentile of the same endpoint; the tail is where cache rebuilds show.", thresholds=steps((None, GREEN), (0.25, YELLOW), (1, RED)), w=3)

    b.row("Where reads are served")
    b.ts("Logical reads by serving layer (reads/s)",
         [(f"sum by (source) ({c_rate('otc_cache_reads_total')})", "{{source}}")], unit="ops", w=12, stack=True, draw="bars", fill=70,
         desc="source: l0 (request scope), l1 (Caffeine), l2 (Redis), origin (PostgreSQL), coalesced (follower of a rebuild leader).")
    b.ts("Cache lookups: hits and misses per layer (/s)",
         [(f"sum by (layer, outcome) ({c_rate('otc_cache_requests_total', X_LAYERS)})", "{{layer}} {{outcome}}")],
         unit="ops", w=12, desc="outcome=error means the layer could not answer (for L2: Redis unavailable); it is not a miss.")
    def hit_ratio(layer):
        hit = "sum(" + c_rate("otc_cache_requests_total", ',layer="' + layer + '",outcome="hit"') + ")"
        tot = "sum(" + c_rate("otc_cache_requests_total", ',layer="' + layer + '",outcome=~"hit|miss"') + ")"
        return "100 * " + hit + " / clamp_min(" + tot + ", 1e-9)"
    origin_reads = "sum(" + c_rate("otc_cache_reads_total", ',source="origin"') + ")"
    all_reads = "sum(" + c_rate("otc_cache_reads_total") + ")"
    b.ts("Cache hit ratios over time (per layer and end-to-end)",
         [(hit_ratio("l1"), "L1 Caffeine hit ratio"), (hit_ratio("l2"), "L2 Redis hit ratio (of reads that missed L1)"),
          ("100 * (1 - " + origin_reads + " / clamp_min(" + all_reads + ", 1e-9))", "end-to-end: reads with no origin load")], unit="percent", w=12, minimum=0, maximum=100,
         desc="Rate-based, so each point describes that moment, not the whole range. A drop to 0 % while load continues is usually a "
              "Lab strategy switch (UNCACHED) or a cold burst, not a defect. Per-layer ratios only count requests that reached the layer.")

    b.row("PostgreSQL work: four different measurements (do not add them up)")
    def ev(r):
        return "sum(" + c_rate("otc_cache_origin_loads_total", ',resource="' + r + '"') + ")"
    b.ts("1. Metadata origin loads (event_detail) /s", [(c_zero(ev("event_detail")), "metadata loads")], unit="ops", w=6,
         desc="One SELECT of the event payload and revision for a cache miss that reached the origin. This is the number the single-flight "
              "experiments (C04, C05) count.")
    b.ts("2. Fence-recovery queries (event_revision) /s", [(c_zero(ev("event_revision")), "revision queries")], unit="ops", w=6,
         desc="A second, small SELECT (revision only) made when the Redis fence of a key is missing: the first population of every key, "
              "a Redis restart or eviction, and every unknown id once. It is NOT a metadata load, but it is a real database query.")
    b.ts("3. All statements issued by the cache /s",
         [(f"sum by (resource) ({c_rate('otc_cache_origin_loads_total')})", "{{resource}}")], unit="ops", w=6, stack=True,
         desc="Everything the cache sent to PostgreSQL: event_detail, event_revision (fence recovery), event_seats (1 s seat cache), "
              "event_list (list cache). Registrations and admin writes are not in this panel.")
    b.ts("4. Actual PostgreSQL scans of group_events /s (database-side)",
         [('sum(rate(pg_stat_user_tables_seq_scan{relname="group_events"}[$__rate_interval])) '
           '+ sum(rate(pg_stat_user_tables_idx_scan{relname="group_events"}[$__rate_interval]))', "seq_scan + idx_scan")],
         unit="ops", w=6,
         desc="Counted by PostgreSQL itself (postgres exporter, independent of the application). The table is tiny, so scans are mostly "
              "sequential. It includes registrations, admin calls and about 0.6/s of exporter background, and PostgreSQL flushes statistics "
              "of idle backends only every ~10 s, so it lags and is a cross-check of the order of magnitude, not an exact match of panels 1 to 3.")
    b.ts("Metadata origin load duration (P50 / P95 / P99)",
         [(hq(q, "otc_cache_origin_load_duration_seconds_bucket", ',resource="event_detail"'), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)],
         unit="s", w=12, desc="Time of the PostgreSQL statement that loads one event (payload and revision in one query).")

    b.row("Latency")
    b.ts("Event detail API latency (P50 / P95 / P99)",
         [(hq(q, "http_server_requests_seconds_bucket", "," + READ_URI), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)],
         unit="s", w=12, desc="Server-side, all replicas selected. Compare a cold key (rebuild) with a warm key (L1).")
    b.ts("Read duration by serving layer (P95)",
         [(hq(0.95, "otc_cache_read_duration_seconds_bucket", "", "source"), "{{source}}")], unit="s", w=12,
         desc="Time inside the cache orchestrator by the layer that served the read.")
    b.ts("Cache rebuild duration (leader, P50 / P95 / P99)",
         [(hq(q, "otc_cache_rebuild_duration_seconds_bucket", "", "scope"), f"p{int(q * 100)} {{{{scope}}}}") for q in (0.5, 0.95, 0.99)],
         unit="s", w=12, desc="Local scope: whole rebuild in one JVM. Distributed scope: while holding the Redis lock.")
    b.ts("Redis read-cache latency (GET, P50 / P95 / P99)",
         [(hq(q, "otc_cache_redis_latency_seconds_bucket", ',op="get"'), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)],
         unit="s", w=12, desc="Latency of the dedicated read-cache Redis connection (bounded command timeout 300 ms).")

    b.row("Caffeine (L1)")
    b.ts("Caffeine estimated size", [(f'max by (cache, instance) (cache_size{{application="activity-service",instance=~"$instance",cache=~"otc_event.*"}})',
                                     "{{cache}} {{instance}}")], w=8,
         desc="Entries held by each replica's Caffeine. event_detail is bounded by activity.read-cache.l1.max-size (5000).")
    b.ts("Caffeine evictions (/s)", [(f'sum by (cache) (rate(cache_evictions_total{{application="activity-service",instance=~"$instance",cache=~"otc_event.*"}}[{RATE}]))',
                                     "{{cache}}")], unit="ops", w=8, desc="Size or expiry evictions reported by Caffeine itself.")
    b.ts("Caffeine native hit ratio",
         [(f'100 * sum by (cache) (rate(cache_gets_total{{application="activity-service",instance=~"$instance",cache=~"otc_event.*",result="hit"}}[{RATE}])) '
           f'/ clamp_min(sum by (cache) (rate(cache_gets_total{{application="activity-service",instance=~"$instance",cache=~"otc_event.*",result=~"hit|miss"}}[{RATE}])), 1e-9)',
           "{{cache}}")], unit="percent", w=8, minimum=0, maximum=100,
         desc="Caffeine's own statistics (a cross-check of the per-layer counters). The seat cache is loaded through get(key, loader).")

    b.row("Degradation")
    b.ts("Redis fallbacks to PostgreSQL (/s)", [(f"sum by (reason) ({c_rate('otc_cache_fallback_origin_total')})", "{{reason}}")], unit="ops", w=8,
         desc="Origin loads made because Redis could not serve or coordinate: redis_unavailable, lock_timeout, local_wait_timeout.")
    b.ts("Read-cache Redis errors (/s)", [(f"sum by (op) ({c_rate('otc_cache_redis_errors_total')})", "{{op}}")], unit="ops", w=8,
         desc="Failed or timed-out read-cache Redis calls by operation. circuit_open = skipped while the circuit breaker is open.")
    b.ts("Origin bulkhead refusals (/s)", [(f"sum({c_rate('otc_cache_fallback_rejected_total')})", "refused loads")], unit="ops", w=8,
         desc="Origin loads refused because every permit was busy (HTTP 503 EVENT_READ_UNAVAILABLE): the database is protected.")
    return b.build()


def cache_reliability():
    b = Board("otc-cache-reliability", "6 - Cache Reliability and Consistency",
              "Single-flight rebuilds, distributed lock, version fence, reliable invalidation and Redis degradation of the "
              "Group Event read cache.", ["cache"], [INSTANCE_VAR])
    b.text("How to read this dashboard",
           "These are **application-wide** counters of the selected replicas, not experiment-specific results: a rate "
           "is drawn from the moment its first event happens. The Lab's invariant tables (recorded verifier artifacts) hold the "
           "per-experiment PASS/FAIL verdicts; Prometheus does not contain them, so they are not drawn here. "
           "**Version fence**: a population older than the highest committed revision is rejected (stale_version) and a "
           "lock holder that lost its lease cannot write (not_owner).\n\n"
           "**Time window matters.** Figures cover the selected range, which may contain several experiments and Lab-injected "
           "faults (Redis fault, dropped invalidations, forced strategies). To inspect one experiment open its recorded run in the Lab and "
           "press *View in Grafana*: it opens the matching dashboard with that run's absolute from/to. Do not read a whole-hour view as "
           "steady-state behaviour.", h=6)

    b.row("Local single-flight (one rebuild leader per key inside one JVM)")
    b.ts("Local leaders and followers (/s)",
         [("sum(" + c_rate("otc_cache_rebuild_leaders_total", ',scope="local"') + ")", "leaders (local)"),
          ("sum(" + c_rate("otc_cache_rebuild_followers_total", ',scope="local"') + ")", "followers (local)")], unit="ops", w=8,
         desc="Callers inside one JVM share one leader per key. Followers are reads served without their own origin load.")
    b.ts("Coalesced reads (/s) and rebuilds in flight",
         [(f"sum({c_rate('otc_cache_reads_total', X_COALESCED)})", "coalesced reads/s"),
          (f'sum(otc_cache_rebuild_inflight{{{CSEL}}})', "local rebuilds in flight")], w=8,
         desc="Reads answered by a leader that was already rebuilding. In-flight is a gauge: it must return to 0.")
    b.ts("Rebuild failures (/s)", [(f"sum by (scope) ({c_rate('otc_cache_rebuild_failures_total')})", "{{scope}}")], unit="ops", w=8,
         desc="A leader whose origin load or population failed (local or distributed scope). A failure is never cached and never poisons later callers.",
         thresholds=steps((None, GREEN), (0.01, RED)))

    b.row("Distributed single-flight (Redis SET NX PX + ownership token, across instances)")
    b.ts("Distributed leaders and followers (/s)",
         [("sum(" + c_rate("otc_cache_rebuild_leaders_total", ',scope="distributed"') + ")", "leaders (lock holders)"),
          ("sum(" + c_rate("otc_cache_rebuild_followers_total", ',scope="distributed"') + ")", "followers (waited for the holder)")], unit="ops", w=8,
         desc="Distributed leader = the instance that holds the Redis lock and loads PostgreSQL. Followers (other instances, or other callers after the local leader) wait for its entry in Redis.")
    b.ts("Lock acquisitions, contention, timeouts (/s)",
         [(f"sum({c_rate('otc_cache_lock_acquired_total')})", "acquired"),
          (f"sum({c_rate('otc_cache_lock_contention_total')})", "contention (lock held by another)"),
          (f"sum({c_rate('otc_cache_lock_timeout_total')})", "timeouts")], unit="ops", w=8,
         desc="Contention is normal during a stampede across instances; timeouts fall back to one bounded origin load.")
    b.ts("Lock wait duration (P50 / P95 / P99)",
         [(hq(q, "otc_cache_lock_wait_duration_seconds_bucket"), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)], unit="s", w=8,
         desc="How long a follower waited for the lock holder's entry to appear in Redis.")
    b.ts("Ownership rejections (/s)", [(f"sum by (where) ({c_rate('otc_cache_lock_ownership_rejected_total')})", "{{where}}")], unit="ops", w=8,
         desc="populate: a former lock holder tried to write after its lease expired. release: it tried to delete a lock it no longer owns.")

    b.row("Version fence (monotonic revision)")
    b.ts("Fence outcomes (/s)",
         [(f"sum({c_rate('otc_cache_fence_accepted_total')})", "population accepted"),
          (f"sum({c_rate('otc_cache_fence_advanced_total')})", "fence advanced by a population"),
          (f"sum by (reason) ({c_rate('otc_cache_fence_rejected_total')})", "rejected: {{reason}}")], unit="ops", w=12,
         desc="rejected stale_version = an older rebuild result arrived after a newer revision was committed; superseded = Redis already "
              "holds a newer entry; not_owner = the lock lease was lost.")
    b.ts("Fence recoveries (/s)", [(f"sum({c_rate('otc_cache_fence_recovery_total')})", "fence re-initialised from PostgreSQL")], unit="ops", w=12,
         desc="A missing fence (Redis restart or eviction) is never trusted: it is rebuilt from the database revision.")

    b.row("Reliable invalidation (outbox -> Redis fence -> pub/sub -> Caffeine)")
    b.ts("Invalidations published and processed (/s)",
         [(f"sum({c_rate('otc_cache_invalidation_published_total')})", "published by the relay"),
          (f"sum by (source) ({c_rate('otc_cache_invalidation_processed_total')})", "processed: {{source}}")], unit="ops", w=8,
         desc="source relay = applied by the instance that relays the outbox; pubsub = received from another instance; "
              "reconcile = removed by the anti-entropy sweep (a missed message was healed).")
    b.ts("Invalidation lag, commit to applied (P50 / P95 / P99)",
         [(hq(q, "otc_cache_invalidation_lag_seconds_bucket"), f"p{int(q * 100)}") for q in (0.5, 0.95, 0.99)], unit="s", w=8,
         desc="From the database commit of a change to a JVM applying its invalidation (clocks of the same host).")
    b.ts("Outbox backlog and failures",
         [(f"sum(otc_cache_invalidation_outbox_pending{{{CSEL}}})", "outbox rows seen unpublished"),
          (f"sum by (stage) ({c_rate('otc_cache_invalidation_failed_total')})", "failed: {{stage}}")], w=8,
         desc="Pending is the last relay batch size. Failures (relay: Redis unavailable, the batch is retried) leave the rows in the outbox.",
         thresholds=steps((None, GREEN), (50, RED)))

    b.row("Redis degradation and negative caching")
    b.ts("Read-cache Redis errors (/s)", [(f"sum by (op) ({c_rate('otc_cache_redis_errors_total')})", "{{op}}")], unit="ops", w=8,
         desc="Failed or timed-out read-cache Redis calls; the registration admission connection is separate and is not counted here.")
    b.ts("Fallback origin loads (/s)", [(f"sum by (reason) ({c_rate('otc_cache_fallback_origin_total')})", "{{reason}}")], unit="ops", w=8,
         desc="Bounded PostgreSQL loads made when Redis could not be used.")
    b.ts("Negative cache hits (/s)", [(f"sum by (layer) ({c_rate('otc_cache_negative_hits_total')})", "{{layer}}")], unit="ops", w=8,
         desc="Reads of a non-existent event answered from a short-lived negative entry (cache penetration protection).")

    RD = f'{CSEL},uri="/api/group-events/{{eventId}}",method="GET"'
    RG = f'{CSEL},method="POST",uri=~"/api/group-events/.*/registrations"'
    st = lambda sel, status: f"sum(rate(http_server_requests_seconds_count{{{sel},{status}}}[{RATE}]))"
    b.row("Outcomes: infrastructure errors versus expected business rejections")
    b.ts("Event read endpoint outcomes (/s)",
         [(st(RD, 'status="200"'), "200 served"),
          (st(RD, 'status="404"'), "404 EVENT_NOT_FOUND (expected business answer)"),
          (st(RD, 'status=~"5.."'), "5xx infrastructure error (503 = DB bulkhead refusal)")], unit="ops", w=8,
         desc="A 404 for an unknown id is a correct answer (and what the penetration experiment sends); only 5xx counts as an infrastructure failure.")
    b.ts("Registration endpoint outcomes (/s)",
         [(st(RG, 'status=~"2.."'), "2xx accepted (202 QUEUED, 200 existing)"),
          (st(RG, 'status="409"'), "409 FULL / NOT_OPEN / CLOSED / CANCELLED (expected business rejection)"),
          (st(RG, 'status=~"401|403"'), "401 / 403 security rejection"),
          (st(RG, 'status=~"5.."'), "5xx infrastructure error (e.g. 503 Redis admission unavailable)")], unit="ops", w=8,
         desc="Registration admission is NOT served from the read cache. 409 is the authoritative decision of Redis Lua / PostgreSQL, not an error.")
    b.ts("Cache-side infrastructure errors (/s)",
         [(f"sum({c_rate('otc_cache_redis_errors_total')})", "read-cache Redis errors (injected by C08 when the Lab fault is on)"),
          (f"sum({c_rate('otc_cache_fallback_rejected_total')})", "origin bulkhead refusals"),
          (f"sum({c_rate('otc_cache_rebuild_failures_total')})", "rebuild failures"),
          ("sum(" + c_rate("otc_cache_invalidation_failed_total", ',stage!="dropped_by_lab"') + ")", "invalidation failures (real)"),
          ("sum(" + c_rate("otc_cache_invalidation_failed_total", ',stage="dropped_by_lab"') + ")", "invalidations dropped by the Lab (simulated, C11)")],
         unit="ops", w=8,
         desc="Separate from business rejections. Lab-injected faults are labelled so they are not mistaken for real failures.")

    b.row("Experiment verification")
    b.text("Where the experiment results are",
           "Per-experiment correctness verdicts (C01 to C12), with their evidence and timestamps, are produced by the Performance "
           "Lab's independent verifier and saved as recorded runs. They are intentionally not Prometheus series, so this dashboard "
           "does not show them (N/A rather than an invented panel). Open the Lab at http://127.0.0.1:8099 and choose "
           "*Cache Performance and Consistency*.", h=3)
    return b.build()


BOARDS = [("01-group-event-business-correctness.json", business), ("02-load-test-and-api-performance.json", load),
          ("03-redis-streams-and-reliability.json", streams), ("04-application-and-infrastructure.json", infra),
          ("05-multi-layer-cache-performance.json", cache_perf), ("06-cache-reliability-and-consistency.json", cache_reliability)]

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for name, fn in BOARDS:
        with open(os.path.join(OUT, name), "w") as f:
            json.dump(fn(), f, indent=2, sort_keys=False)
            f.write("\n")
        print("wrote", name)
    # Event-driven dashboards 07-10 live in event_dashboards.py (they import this module).
    import event_dashboards
    for name, fn in event_dashboards.BOARDS:
        with open(os.path.join(OUT, name), "w") as f:
            json.dump(fn(), f, indent=2, sort_keys=False)
            f.write("\n")
        print("wrote", name)
