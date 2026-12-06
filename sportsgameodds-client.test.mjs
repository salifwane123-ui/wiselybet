import { test } from "node:test";
import assert from "node:assert/strict";
import { createSportsGameOddsClient } from "./sportsgameodds-client.mjs";

const usage = { success: true, data: { tier: "rookie", rateLimits: {
  "per-day": { "current-entities": 0 }, "per-month": { "current-entities": 0, "max-entities": 100000 }
} } };

test("requests authenticate in the header and follow opaque cursors", async () => {
  const calls = [];
  const client = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async (url, options) => {
    if (url.pathname === "/v2/account/usage") return { ok: true, json: async () => usage };
    calls.push({ url, options });
    return { ok: true, json: async () => calls.length === 1
      ? { success: true, data: [1], nextCursor: "opaque.token" }
      : { success: true, data: [2] } };
  } });
  assert.deepEqual(await client.pages("events", { leagueID: "NBA" }), [1, 2]);
  assert.equal(calls[0].options.headers["x-api-key"], "test-key");
  assert.equal(calls[0].url.searchParams.has("apiKey"), false);
  assert.equal(calls[1].url.searchParams.get("cursor"), "opaque.token");
});

test("repeated cursors and provider failures are reported without exposing credentials", async () => {
  const repeated = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async url => ({
    ok: true, json: async () => url.pathname === "/v2/account/usage" ? usage : { success: true, data: [], nextCursor: "same" }
  }) });
  await assert.rejects(repeated.pages("events"), /pagination/);
  const denied = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async url => url.pathname === "/v2/account/usage"
    ? { ok: true, json: async () => usage } : { ok: false, status: 401 } });
  await assert.rejects(denied.request("events"), error =>
    error.status === 503 && /401/.test(error.message) && !error.message.includes("test-key"));
  const limited = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async url => url.pathname === "/v2/account/usage"
    ? { ok: true, json: async () => usage } : { ok: false, status: 429 } });
  await assert.rejects(limited.request("events"), error => error.status === 429);
});

test("Rookie daily allowance is protected before fetching events", async () => {
  let eventRequests = 0;
  const client = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async url => {
    if (url.pathname !== "/v2/account/usage") eventRequests++;
    return { ok: true, json: async () => ({ ...usage, data: { ...usage.data, rateLimits: {
      ...usage.data.rateLimits, "per-day": { "current-entities": 2800 }
    } } }) };
  } });
  await assert.rejects(client.request("events", { eventID: "123" }), error => error.status === 429);
  assert.equal(eventRequests, 0);
});

test("filtered event responses fail explicitly while bookmaker-only restrictions remain usable", async () => {
  let notice = "Response is missing 3 events and 15 bookmaker odds.";
  const client = createSportsGameOddsClient({ apiKey: "test-key", fetcher: async url => ({
    ok: true, json: async () => url.pathname === "/v2/account/usage" ? usage : { success: true, data: [], notice }
  }) });
  await assert.rejects(client.request("events"), /incomplete/);
  notice = "Response is missing 15 bookmaker odds. Upgrade your API key to access all data from this query.";
  assert.deepEqual((await client.request("events")).data, []);
});

test("cached concurrent requests share work and expired entries reload", async () => {
  let time = 0, calls = 0;
  const client = createSportsGameOddsClient({ now: () => time });
  const load = async () => ++calls;
  assert.deepEqual(await Promise.all([client.cached("a", 100, load), client.cached("a", 100, load)]), [1, 1]);
  assert.equal(await client.cached("a", 100, load), 1);
  time = 100;
  assert.equal(await client.cached("a", 100, load), 2);
});
