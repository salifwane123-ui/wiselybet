const failure = (status, message) => Object.assign(new Error(message), { status });

export function createSportsGameOddsClient({ apiKey, fetcher = fetch, now = Date.now } = {}) {
  const cache = new Map(), pending = new Map();
  const recent = [];
  let reserved = 0;

  async function fetchJson(url) {
    let response;
    try {
      response = await fetcher(url, { headers: { "x-api-key": apiKey }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      console.warn("SportsGameOdds request failed:", error?.name || "Error");
      throw failure(503, "SportsGameOdds is temporarily unavailable.");
    }
    if (!response.ok) {
      throw failure(response.status === 429 ? 429 : 503, response.status === 429
        ? "SportsGameOdds request or object limit reached. Try again later."
        : `SportsGameOdds request failed (HTTP ${response.status}).`);
    }
    let body;
    try { body = await response.json(); } catch { throw failure(502, "SportsGameOdds returned invalid data."); }
    return body;
  }

  async function request(path, parameters = {}) {
    if (!apiKey) throw failure(503, "SportsGameOdds is not configured.");
    const url = new URL(`https://api.sportsgameodds.com/v2/${path}`);
    for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, String(value));
    const maxObjects = parameters.eventID ? 1 : Math.min(100, Math.max(1, Number(parameters.limit) || 100));
    reserved += maxObjects;
    let body;
    try {
      const usage = await fetchJson(new URL("https://api.sportsgameodds.com/v2/account/usage"));
      const daily = usage?.data?.rateLimits?.["per-day"]?.["current-entities"];
      const monthly = usage?.data?.rateLimits?.["per-month"];
      const monthMax = monthly?.["max-entities"];
      if (usage?.success !== true || !Number.isFinite(daily) ||
          !(monthMax === "unlimited" || (Number.isFinite(monthMax) && Number.isFinite(monthly?.["current-entities"])))) {
        throw failure(503, "SportsGameOdds usage could not be verified.");
      }
      if (usage.data.tier === "rookie" && daily + reserved > 2800) {
        throw failure(429, "SportsGameOdds daily usage budget reached. Try again after the daily limit resets.");
      }
      if (Number.isFinite(monthly["max-entities"]) &&
          monthly["current-entities"] + reserved > monthly["max-entities"] - 100) {
        throw failure(429, "SportsGameOdds monthly usage budget reached.");
      }
      while (recent.length && recent[0] <= now() - 60_000) recent.shift();
      if (recent.length >= 40) throw failure(429, "SportsGameOdds is busy. Try again shortly.");
      recent.push(now());
      body = await fetchJson(url);
    } finally {
      reserved -= maxObjects;
    }
    if (body?.success !== true || !Array.isArray(body.data)) {
      throw failure(502, "SportsGameOdds returned an incomplete response.");
    }
    if (body.notice && !/^Response is missing \d+ bookmaker odds\./.test(body.notice)) {
      throw failure(503, "SportsGameOdds reports that this response is incomplete for the current plan.");
    }
    return body;
  }

  async function pages(path, parameters = {}) {
    const result = [], seen = new Set();
    let cursor;
    do {
      const body = await request(path, { ...parameters, limit: 100, ...(cursor ? { cursor } : {}) });
      result.push(...body.data);
      cursor = body.nextCursor;
      if (cursor != null && cursor !== "") {
        if (typeof cursor !== "string" || seen.has(cursor) || seen.size >= 50) {
          throw failure(502, "SportsGameOdds pagination could not be completed.");
        }
        seen.add(cursor);
      }
    } while (cursor);
    return result;
  }

  function cached(key, ttl, load) {
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return Promise.resolve(hit.value);
    if (pending.has(key)) return pending.get(key);
    const promise = load().then(value => {
      for (const [name, entry] of cache) if (entry.expires <= now()) cache.delete(name);
      cache.set(key, { value, expires: now() + ttl });
      if (key.startsWith("event:")) {
        const eventKeys = [...cache.keys()].filter(name => name.startsWith("event:"));
        while (eventKeys.length > 16) cache.delete(eventKeys.shift());
      }
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  return { request, pages, cached };
}
