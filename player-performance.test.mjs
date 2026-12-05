import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlayerPerformance } from "./player-performance.mjs";

const now = () => Date.parse("2026-12-04T20:00:00Z");
const input = { sport: "basketball_nba", player: "Jaylen Brown", home: "Boston Celtics",
  away: "New York Knicks", start: "2026-12-05T00:00:00Z" };
const player = { id: 70, first_name: "Jaylen", last_name: "Brown", team: { full_name: "Boston Celtics" } };
const game = (date, stats = {}) => ({ player: { id: 70 }, game: { date, status_state: "final" }, ...stats });
function provider(responses, calls = []) {
  return async (url, options) => {
    calls.push({ url, options });
    const body = responses.shift();
    assert.ok(body, "Unexpected provider request");
    return { ok: true, status: 200, json: async () => ({ meta: {}, ...body }) };
  };
}

test("NBA performance verifies identity, excludes current games, preserves missing fields and caches", async () => {
  const calls = [];
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] },
    { data: [game("2026-12-05", { pts: 99 }), game("2026-12-04", { pts: 98 }),
      game("2026-12-03", { pts: 23, reb: null }), game("2026-12-01", { pts: 0, reb: 5 })] }
  ], calls) });
  const [first, concurrent] = await Promise.all([read(input), read(input)]);
  assert.deepEqual(first, concurrent);
  assert.deepEqual(first.games, [
    { date: "2026-12-03", home: null, opponent: null, isNextOpponent: false, score: null, stats: { pts: 23 } },
    { date: "2026-12-01", home: null, opponent: null, isNextOpponent: false, score: null, stats: { pts: 0, reb: 5 } }
  ]);
  assert.equal(first.scope, "current NBA season");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.searchParams.get("search"), "Brown");
  assert.equal(calls[1].url.searchParams.get("player_ids[]"), "70");
  assert.equal(calls[1].url.searchParams.get("seasons[]"), "2026");
  assert.equal(calls[0].options.headers.Authorization, "test-key");
  assert.deepEqual(await read(input), first);
  assert.equal(calls.length, 2);
});

test("NBA game teams use the historical player team and cache the opponent lookup", async () => {
  const calls = [];
  let time = now();
  const read = createPlayerPerformance({ apiKey: "test-key", now: () => time, fetcher: provider([
    { data: [player] },
    { data: [
      { ...game("2026-12-03", { pts: 23 }), team: { id: 2 },
        game: { date: "2026-12-03", status: "Final", home_team_id: 2, visitor_team_id: 20, home_team_score: 110, visitor_team_score: 100 } },
      { ...game("2026-12-01", { pts: 15 }), team: { id: 20 },
        game: { date: "2026-12-01", status: "Final", home_team_id: 2, visitor_team_id: 20, home_team_score: 101, visitor_team_score: 105 } }
    ] },
    { data: [{ id: 2, full_name: "Boston Celtics", abbreviation: "BOS" }, { id: 20, full_name: "New York Knicks", abbreviation: "NYK" }] },
    { data: [player] }, { data: [
      { ...game("2026-12-02", { pts: 12 }), team: { id: 2 },
        game: { date: "2026-12-02", status: "Final", home_team_id: 2, visitor_team_id: 20 } }
    ] }
  ], calls) });
  const result = await read(input);
  assert.deepEqual(result.games.map(({ home, opponent, score }) => ({ home, opponent, score })), [
    { home: true, opponent: { name: "New York Knicks", abbreviation: "NYK" }, score: [110, 100] },
    { home: false, opponent: { name: "Boston Celtics", abbreviation: "BOS" }, score: [105, 101] }
  ]);
  assert.deepEqual(result.games.map(item => item.isNextOpponent), [true, false]);
  time += 60_001;
  const next = await read({ ...input, start: "2026-12-06T00:00:00Z" });
  assert.equal(next.games[0].opponent.name, "New York Knicks");
  assert.equal(next.games[0].score, null);
  assert.equal(calls.filter(call => call.url.pathname === "/v1/teams").length, 1);
});

test("NBA performance reads the whole season across pages and returns the ten latest finals", async () => {
  const calls = [];
  const older = Array.from({ length: 7 }, (_, index) =>
    game(`2026-10-${String(20 + index).padStart(2, "0")}`, { pts: index }));
  const newer = Array.from({ length: 7 }, (_, index) =>
    game(`2026-11-${String(20 + index).padStart(2, "0")}`, { pts: 10 + index }));
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] },
    { data: older, meta: { next_cursor: 123 } },
    { data: newer }
  ], calls) });
  const result = await read(input);
  assert.equal(result.games.length, 10);
  assert.deepEqual(result.games.map(item => item.date), [...older, ...newer].reverse().slice(0, 10).map(item => item.game.date));
  assert.equal(calls[2].url.searchParams.get("cursor"), "123");
  assert.equal(calls[2].url.searchParams.get("seasons[]"), "2026");
});

test("NBA season crosses the calendar year and repeated pagination cursors fail explicitly", async () => {
  const calls = [];
  const februaryNow = () => Date.parse("2027-02-01T12:00:00Z");
  const read = createPlayerPerformance({ apiKey: "test-key", now: februaryNow, fetcher: provider([
    { data: [player] }, { data: [game("2026-10-25", { pts: 15 })] }
  ], calls) });
  const result = await read({ ...input, start: "2027-02-02T00:00:00Z" });
  assert.equal(result.games.length, 1);
  assert.equal(calls[1].url.searchParams.get("seasons[]"), "2026");
  assert.equal(calls[1].url.searchParams.has("start_date"), false);
  const repeated = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] }, { data: [], meta: { next_cursor: 123 } }, { data: [], meta: { next_cursor: 123 } }
  ]) });
  await assert.rejects(repeated(input), /verified completely/);
});

test("NFL game matchup is derived from the game team rather than the current team", async () => {
  const away = { id: 6, full_name: "Baltimore Ravens", abbreviation: "BAL" };
  const home = { id: 14, full_name: "Kansas City Chiefs", abbreviation: "KC" };
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] },
    { data: [{ ...game("2026-11-29T18:00:00Z", { passing_yards: 201 }), team: away,
      game: { date: "2026-11-29T18:00:00Z", status: "Final", home_team: home, visitor_team: away,
        home_team_score: 27, visitor_team_score: 20 } }] }
  ]) });
  const result = await read({ ...input, sport: "americanfootball_nfl" });
  assert.equal(result.games[0].home, false);
  assert.deepEqual(result.games[0].opponent, { name: "Kansas City Chiefs", abbreviation: "KC" });
  assert.deepEqual(result.games[0].score, [20, 27]);
});

test("NFL performance uses the current season and does not invent nullable statistics", async () => {
  const calls = [];
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] },
    { data: [game("2026-11-29T18:00:00Z", { passing_yards: 201, rushing_yards: -2, receptions: null })] }
  ], calls) });
  const result = await read({ ...input, sport: "americanfootball_nfl" });
  assert.deepEqual(result.games[0].stats, { passing_yards: 201, rushing_yards: -2 });
  assert.equal(calls[1].url.searchParams.get("seasons[]"), "2026");
  assert.deepEqual(calls[1].url.searchParams.getAll("season_types[]"), ["2", "3"]);
});

test("ambiguous or unmatched identities and incomplete provider pages do not return player data", async () => {
  for (const data of [[{ ...player, team: { full_name: "Other Team" } }], [player, { ...player, id: 71 }]]) {
    const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([{ data }]) });
    await assert.rejects(read(input), /matched uniquely/);
  }
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player], meta: { next_cursor: 100 } }
  ]) });
  await assert.rejects(read(input), /verified completely/);
});

test("provider calls are limited and missing keys and invalid requests fail explicitly", async () => {
  const read = createPlayerPerformance({ apiKey: "test-key", now, fetcher: provider([
    { data: [player] }, { data: [] }, { data: [player] }, { data: [] }
  ]) });
  await read(input);
  await read({ ...input, start: "2026-12-06T00:00:00Z" });
  await assert.rejects(read({ ...input, start: "2026-12-07T00:00:00Z" }), error => error.status === 429);
  await assert.rejects(createPlayerPerformance({ now })(input), /not configured/);
  await assert.rejects(read({ ...input, sport: "baseball_mlb" }), error => error.status === 400);
});

test("rejected provider credentials report the HTTP status without exposing the key", async () => {
  const read = createPlayerPerformance({ apiKey: "test-key", now,
    fetcher: async () => ({ ok: false, status: 401 }) });
  await assert.rejects(read(input), error => error.status === 503 && /HTTP 401/.test(error.message) && !error.message.includes("test-key"));
});
