// Thin wrappers over the Group Events API (through the edge, exactly as the web app calls it).
export const PATH = {
  events: "/api/group-events",
  join: (id) => `/api/group-events/${id}/registrations`,
  me: (id) => `/api/group-events/${id}/registrations/me`,
  cancelEvent: (id) => `/api/group-events/${id}/cancel`,
  detail: (id) => `/api/group-events/${id}`,
};

const H = 3_600_000;

/** Creates an event through the admin API. times are offsets in ms from now. Returns { id, capacity, label }. */
export async function createEvent(client, adminToken, trailId, { runId, label, title, capacity, opensIn = -H, closesIn = 6 * H, startsIn = 8 * H, durationMs = 2 * H }) {
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  const r = await client.call("POST", PATH.events, {
    token: adminToken,
    body: {
      trailId, title: (title ?? `Perf-Lab ${runId}: ${label}`).slice(0, 160), description: "Created by the Performance & Reliability Lab. Safe to ignore; cancelled at the end of the run.",
      capacity, registrationOpensAt: iso(opensIn), registrationClosesAt: iso(closesIn), startsAt: iso(startsIn), endsAt: iso(startsIn + durationMs),
    },
  });
  if (r.status !== 201 || !r.json?.id) throw new Error(`event creation failed (HTTP ${r.status}${r.code ? " " + r.code : ""})`);
  return { id: r.json.id, capacity, label };
}

export async function cancelEvent(client, adminToken, id) {
  const r = await client.call("POST", PATH.cancelEvent(id), { token: adminToken });
  return r.status;
}

/** First trail id of the curated catalog (public read), required to create events. */
export async function firstTrailId(client) {
  const r = await client.call("GET", "/api/trails");
  if (r.status !== 200 || !Array.isArray(r.json) || !r.json.length) throw new Error(`trail catalog unavailable (HTTP ${r.status})`);
  return r.json[0].id;
}
