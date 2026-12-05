import { createHmac, timingSafeEqual } from "node:crypto";

const sports = { nba: "basketball_nba", nfl: "americanfootball_nfl", nhl: "icehockey_nhl" };
const failure = (status, message) => Object.assign(new Error(message), { status });

export function createBallDontLieWebhook({ secret, now = Date.now } = {}) {
  const clients = new Set(), seen = new Map(), lastSent = new Map();

  async function receive(request) {
    if (!secret) throw failure(503, "BALLDONTLIE webhook is not configured.");
    const timestamp = request.headers["x-bdl-webhook-timestamp"];
    const signature = request.headers["x-bdl-webhook-signature"];
    const id = request.headers["x-bdl-webhook-id"];
    if (typeof timestamp !== "string" || !/^\d{10}$/.test(timestamp) ||
        Math.abs(now() - Number(timestamp) * 1000) > 5 * 60_000 ||
        typeof signature !== "string" || !/^v1=[a-f0-9]{64}$/i.test(signature) ||
        typeof id !== "string" || !id || id.length > 200) {
      throw failure(400, "Invalid BALLDONTLIE webhook headers.");
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 64_000) throw failure(413, "BALLDONTLIE webhook is too large.");
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest();
    const actual = Buffer.from(signature.slice(3), "hex");
    if (!timingSafeEqual(expected, actual)) throw failure(401, "Invalid BALLDONTLIE webhook signature.");
    let body;
    try { body = JSON.parse(raw.toString("utf8")); }
    catch { throw failure(400, "Invalid BALLDONTLIE webhook JSON."); }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw failure(400, "Invalid BALLDONTLIE webhook event.");
    const type = body.event_type || body.type;
    if (type === "test") return;
    if (typeof type !== "string") throw failure(400, "Missing BALLDONTLIE event type.");
    const prefix = type.split(".")[0];
    if (!Object.hasOwn(sports, prefix) || !/^(nba|nfl|nhl)\.(game|player|team|injury)\.[a-z_]+$/.test(type)) return;
    const time = now();
    for (const [key, expires] of seen) if (expires <= time) seen.delete(key);
    if (seen.has(id)) return;
    if (seen.size >= 5000) seen.delete(seen.keys().next().value);
    seen.set(id, time + 10 * 60_000);
    const sport = sports[prefix];
    if (lastSent.has(sport) && time - lastSent.get(sport) < 10_000) return;
    lastSent.set(sport, time);
    const message = `data: ${JSON.stringify({ sport })}\n\n`;
    for (const response of clients) {
      if (!response.write(message)) response.end();
    }
  }

  function subscribe(request, response) {
    if (!secret) {
      response.writeHead(204, { "Cache-Control": "no-store" });
      response.end();
      return;
    }
    if (clients.size >= 200) throw failure(503, "Live update connections are full.");
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    response.write(": connected\n\n");
    clients.add(response);
    const heartbeat = setInterval(() => {
      if (!response.write(": heartbeat\n\n")) response.end();
    }, 25_000);
    heartbeat.unref();
    response.on("close", () => { clearInterval(heartbeat); clients.delete(response); });
  }

  function close() {
    for (const response of clients) response.end();
  }

  return { receive, subscribe, close };
}
