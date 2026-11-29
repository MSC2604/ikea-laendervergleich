const APP_ORIGIN = "https://msc2604.github.io";
const MAX_PAYLOAD_BYTES = 200_000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": APP_ORIGIN,
      "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, If-Match",
      "Vary": "Origin"
    }
  });
}

async function hashKey(key) {
  const bytes = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}

function validKey(key) {
  return typeof key === "string" && /^[A-Za-z0-9_-]{40,100}$/.test(key);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (origin && origin !== APP_ORIGIN) return new Response("Forbidden", { status: 403 });
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: {
        "Access-Control-Allow-Origin": APP_ORIGIN,
        "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, If-Match",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin"
      }});
    }

    const url = new URL(request.url);
    if (url.pathname !== "/sync") return json({ error: "Not found" }, 404);
    if (!env.DB) return json({ error: "Database binding DB is missing" }, 500);

    if (request.method === "GET") {
      const key = url.searchParams.get("key") || "";
      if (!validKey(key)) return json({ error: "Invalid sync key" }, 400);
      const id = await hashKey(key);
      const row = await env.DB.prepare("SELECT payload, version, updated_at FROM ikea_sync WHERE id = ?").bind(id).first();
      return row ? json({ payload: JSON.parse(row.payload), version: row.version, updatedAt: row.updated_at }) : json({ payload: null, version: 0, updatedAt: null });
    }

    if (request.method === "PUT") {
      const length = Number(request.headers.get("Content-Length") || 0);
      if (length > MAX_PAYLOAD_BYTES) return json({ error: "Payload too large" }, 413);
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
      if (!validKey(body?.key)) return json({ error: "Invalid sync key" }, 400);
      if (!body.payload || typeof body.payload !== "object" || Array.isArray(body.payload)) return json({ error: "Invalid payload" }, 400);
      const serialized = JSON.stringify(body.payload);
      if (new TextEncoder().encode(serialized).length > MAX_PAYLOAD_BYTES) return json({ error: "Payload too large" }, 413);
      const expectedVersion = Number.isInteger(body.expectedVersion) && body.expectedVersion >= 0 ? body.expectedVersion : 0;
      const id = await hashKey(body.key);
      const now = new Date().toISOString();
      const existing = await env.DB.prepare("SELECT version FROM ikea_sync WHERE id = ?").bind(id).first();
      if (!existing) {
        if (expectedVersion !== 0) return json({ error: "Version conflict", conflict: true }, 409);
        const inserted = await env.DB.prepare("INSERT OR IGNORE INTO ikea_sync (id, payload, version, updated_at) VALUES (?, ?, 1, ?)").bind(id, serialized, now).run();
        if (!inserted.meta?.changes) return json({ error: "Version conflict", conflict: true }, 409);
      } else {
        const result = await env.DB.prepare("UPDATE ikea_sync SET payload = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?").bind(serialized, now, id, expectedVersion).run();
        if (!result.meta?.changes) return json({ error: "Version conflict", conflict: true }, 409);
      }
      const saved = await env.DB.prepare("SELECT version, updated_at FROM ikea_sync WHERE id = ?").bind(id).first();
      return json({ ok: true, version: saved.version, updatedAt: saved.updated_at });
    }

    return json({ error: "Method not allowed" }, 405);
  }
};