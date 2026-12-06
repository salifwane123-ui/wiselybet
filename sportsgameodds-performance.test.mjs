import { test } from "node:test";
import assert from "node:assert/strict";
import { createSportsGameOddsPerformance } from "./sportsgameodds-performance.mjs";

const now = () => Date.parse("2026-12-06T12:00:00Z");
const input = { sport: "basketball_nba", player: "Jaylen Brown", home: "Boston Celtics",
  away: "New York Knicks", start: "2026-12-07T00:00:00Z" };
const home = { teamID: "BOS", names: { long: "Boston Celtics", short: "BOS" }, score: 110 };
const away = { teamID: "NY", names: { long: "New York Knicks", short: "NYK" }, score: 100 };
const player = { playerID: "BROWN", name: "Jaylen Brown", teamID: "BOS" };
const upcoming = { leagueID: "NBA", teams: { home, away }, status: { startsAt: input.start }, players: { BROWN: player } };
const game = (day, stats) => ({ eventID: `GAME${day}`, leagueID: "NBA", teams: { home, away }, players: { BROWN: player },
  status: { startsAt: `2026-11-${String(day).padStart(2, "0")}T00:00:00Z`, finalized: true },
  results: { game: { BROWN: stats } } });

function setup(history, event = upcoming, verifySeason = async () => true) {
  const calls = [];
  const client = {
    cached: async (key, ttl, load) => load(),
    pages: async (path, params) => { calls.push(params); return calls.length === 1 ? [event] : history; }
  };
  return { read: createSportsGameOddsPerformance({ client, verifySeason, now }), calls };
}

test("returns the ten latest reported games, with opponent and missing stats preserved", async () => {
  const { read, calls } = setup([
    ...Array.from({ length: 12 }, (_, i) => game(i + 1, { points: i, rebounds: 0 })),
    game(20, {}), game(21, { points: null })
  ]);
  const result = await read(input);
  assert.equal(result.games.length, 10);
  assert.equal(result.games[0].stats.pts, 11);
  assert.deepEqual(result.games[0].stats, { pts: 11, reb: 0 });
  assert.deepEqual(result.games[0].opponent, { name: "New York Knicks", abbreviation: "NYK" });
  assert.deepEqual(result.games[0].score, [110, 100]);
  assert.equal(result.games[0].isNextOpponent, true);
  assert.equal(calls[1].playerID, "BROWN");
  assert.equal(calls[1].startsAfter, "2026-10-01T00:00:00Z");
});

test("ambiguous players and mismatched games fail explicitly", async () => {
  const duplicate = { ...upcoming, players: { BROWN: player, OTHER: { ...player, playerID: "OTHER" } } };
  await assert.rejects(setup([], duplicate).read(input), /matched uniquely/);
  await assert.rejects(setup([], { ...upcoming, teams: { home: away, away: home } }).read(input), /matched uniquely/);
});

test("preseason games are excluded and reported zeroes are retained for participating players", async () => {
  const history = [game(1, { points: 10 }), game(2, { played: 1, points: 0 }), game(3, { points: 12 })];
  const { read } = setup(history, upcoming, async (sport, event) => event.eventID !== "GAME3");
  const result = await read(input);
  assert.deepEqual(result.games.map(item => item.stats.pts), [0, 10]);
});

test("NFL receiving fields and historical teams are mapped without filling missing values", async () => {
  const nflInput = { ...input, sport: "americanfootball_nfl" };
  const nflEvent = { ...upcoming, leagueID: "NFL" };
  const historical = { ...game(20, { receiving_receptions: 4, receiving_yards: 65 }),
    leagueID: "NFL", players: { BROWN: { ...player, teamID: "NY" } } };
  const { read, calls } = setup([historical], nflEvent);
  const result = await read(nflInput);
  assert.deepEqual(result.games[0].stats, { receptions: 4, receiving_yards: 65 });
  assert.equal(result.games[0].home, false);
  assert.deepEqual(result.games[0].score, [100, 110]);
  assert.equal(calls[1].startsAfter, "2026-09-01T00:00:00Z");
});
