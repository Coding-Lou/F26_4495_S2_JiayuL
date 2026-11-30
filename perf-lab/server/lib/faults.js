// Test-only consumer fault switch of activity-service (SPEC section 4). Only the three allowlisted modes,
// only through the key-protected loopback endpoint. The key is read from the server-side environment
// and is never logged or stored.
export const MODES = Object.freeze(["NONE", "PAUSED_BEFORE_READ", "STOP_AFTER_READ"]);

export function makeFaults(cfg) {
  let touched = false; // true once this process set a non-NONE mode: only then is a restore mandatory
  const url = `${cfg.activityBase}/internal/perf-lab/consumer`;
  const headers = () => ({ "X-Perf-Lab-Key": cfg.faultKey });

  async function status() {
    if (!cfg.faultKey) return { available: false, reason: "PERF_LAB_KEY is not configured (deploy/perf-lab/.env.perf)" };
    try {
      const res = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(4000) });
      if (res.status !== 200) return { available: false, reason: `fault endpoint answered HTTP ${res.status}` };
      const body = await res.json().catch(() => ({}));
      const mode = body.mode ?? body.faultMode ?? null;
      return { available: MODES.includes(mode), mode, reason: MODES.includes(mode) ? null : "fault endpoint returned an unknown status shape" };
    } catch (err) {
      return { available: false, reason: `fault endpoint unreachable (${err.name === "TimeoutError" ? "timeout" : "connection refused"})` };
    }
  }

  async function setMode(mode) {
    if (!MODES.includes(mode)) throw new Error("mode not allowed");
    if (mode !== "NONE") touched = true;
    const res = await fetch(url, {
      method: "POST", headers: { ...headers(), "content-type": "application/json" }, body: JSON.stringify({ mode }), signal: AbortSignal.timeout(5000),
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`fault switch refused mode ${mode} (HTTP ${res.status})`);
    return status();
  }

  /** Sets NONE and verifies it, retrying a few times. Returns true when the consumer is verified normal. */
  async function restore(log = () => {}) {
    if (!cfg.faultKey) return true;
    if (!touched) {
      // Nothing was injected by this process. Still make sure a leftover mode (a crashed earlier run) is cleared when the switch exists.
      const s = await status();
      if (!s.available || s.mode === "NONE") return true;
    }
    for (let i = 0; i < 4; i++) {
      try {
        const s = await setMode("NONE");
        if (s.available && s.mode === "NONE") { touched = false; return true; }
      } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
    log("error", "could not verify that the consumer fault mode is NONE; check GET /internal/perf-lab/consumer/status");
    return false;
  }

  return { status, setMode, restore };
}
