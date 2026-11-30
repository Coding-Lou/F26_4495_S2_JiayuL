// Redaction applied to every artifact and to every log line before it leaves the process. Keys that
// look like credentials are dropped; JWTs, bearer headers, e-mail addresses and the configured secret
// values are replaced inside strings.
const KEY_RE = /(token|password|passwd|secret|authorization|cookie|api[-_]?key|email|credential)/i;
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function makeRedactor(secrets = []) {
  const list = secrets.filter((s) => typeof s === "string" && s.length >= 4);
  const scrub = (s) => {
    let out = s.replace(JWT_RE, "[redacted]").replace(BEARER_RE, "Bearer [redacted]").replace(EMAIL_RE, "[redacted]");
    for (const secret of list) if (out.includes(secret)) out = out.split(secret).join("[redacted]");
    return out;
  };
  const walk = (v, depth = 0) => {
    if (depth > 20) return null;
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v && typeof v === "object") {
      const o = {};
      for (const [k, x] of Object.entries(v)) { if (KEY_RE.test(k)) continue; o[k] = walk(x, depth + 1); }
      return o;
    }
    return v;
  };
  return { scrub, clean: walk };
}
