import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { loadCompetitionEvidence, normalizeCompetitionBoxScore } from "./competition-history.mjs";
import { competitionEvidenceKey, reviewParlayLeg } from "./best-parlay.mjs";

const now = Date.parse("2025-01-15T20:00:00Z");
const event = { id: "odds-event", home_team: "Home Team", away_team: "Away Team", commence_time: "2025-01-15T19:00:00Z" };
const competitors = [
  { homeAway: "home", team: { id: "1", displayName: "Home Team" } },
  { homeAway: "away", team: { id: "2", displayName: "Away Team" } }
];
const row = (id, name, minutes, points) => ({
  athlete: { id, displayName: name, position: { abbreviation: "G" } },
  active: true, didNotPlay: false, stats: [String(minutes), String(points)]
});
const box = (athletes) => ({ boxscore: { players: [
  { team: competitors[0].team, statistics: [{ labels: ["MIN", "PTS"], athletes }] },
  { team: competitors[1].team, statistics: [] }
] } });
const schedule = Array.from({ length: 6 }, (_, index) => ({
  id: String(100 + index), date: `2025-01-${String(14 - index).padStart(2, "0")}T19:00:00Z`,
  competitions: [{ status: { type: { completed: true } }, competitors }]
}));

function provider(overrides = {}) {
  const fixture = { id: "50", date: (overrides.event || event).commence_time, competitions: [{ competitors }] };
  const current = { ...box([row("10", "Player A", 15, 8), row("11", "Player B", 20, 12)]),
    header: { competitions: [{ status: { type: { state: "in" } } }] } };
  return async url => {
    if (url.includes("/scoreboard")) return overrides.scoreboard || { events: [fixture] };
    if (url.includes("/teams/1/roster")) return { athletes: [row("10", "Player A", 15, 8).athlete, row("11", "Player B", 20, 12).athlete] };
    if (url.includes("/teams/2/roster")) return { athletes: [] };
    if (url.includes("/teams/1/schedule")) return { events: overrides.schedule || schedule };
    if (url.includes("event=50")) return overrides.current || current;
    if (url.includes("/summary")) {
      const id = Number(new URL(url).searchParams.get("event"));
      return { ...box([row("10", "Player A", id < 103 ? 20 : 30, 12),
        row("11", "Player B", id < 103 ? 30 : 20, id < 103 ? 16 : 8)]),
        header: { competitions: [{ status: { type: { completed: true } } }] } };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
}
const load = fetchJson => loadCompetitionEvidence({ sport: "basketball_nba", league: "basketball/nba",
  event, players: ["Player A"], now, fetchJson });

test("ESPN box scores preserve available labels and do not synthesize missing stats", () => {
  const result = normalizeCompetitionBoxScore(box([row("10", "Player A", 20, 12)]), "basketball_nba", "2025-01-14");
  assert.deepEqual(result.teams[0].players[0].stats, [{ label: "MIN", value: "20" }, { label: "PTS", value: "12" }]);
});

test("matched live player and six completed team games produce bounded evidence", async () => {
  const evidence = await load(provider());
  const result = evidence.get(competitionEvidenceKey("basketball_nba", event.id, "Player A"));
  assert.equal(result.athleteId, "10");
  assert.equal(result.games.length, 6);
  assert.equal(result.scheduleComplete, true);
  assert.deepEqual(result.currentGame.teams[0].players.map(player => player.available), [true, true]);
  const review = reviewParlayLeg({ sport: "basketball_nba", market: "player_points", player: "Player A",
    side: "over", line: 20.5, book: "draftkings", odds: {}, start: event.commence_time,
    event, eventId: event.id, competitionByPlayer: evidence, now });
  assert.equal(review.competition.status, "risk");
  assert.match(review.competition.text, /Association only/);
});

test("upcoming basketball uses six-game roster history only, even when the player is on the injury report", async () => {
  const upcoming = { ...event, commence_time: "2025-01-16T19:00:00Z" };
  const current = { header: { competitions: [{ status: { type: { state: "pre" } } }] } };
  const evidence = await loadCompetitionEvidence({ sport: "basketball_nba", league: "basketball/nba",
    event: upcoming, players: ["Player A"], now, fetchJson: provider({ event: upcoming, current }) });
  const data = evidence.get(competitionEvidenceKey("basketball_nba", upcoming.id, "Player A"));
  assert.equal(data.currentGame.phase, "pre");
  assert.equal(data.games.length, 6);
  const check = () => reviewParlayLeg({ sport: "basketball_nba", market: "player_points", player: "Player A",
    side: "over", line: 20.5, book: "draftkings", odds: {}, start: upcoming.commence_time,
    event: upcoming, eventId: upcoming.id, competitionByPlayer: evidence, now, injured: new Set(["playera"]) });
  const result = check();
  assert.equal(result.competition.status, "limited");
  assert.match(result.competition.text, /Historical only.*availability are unverified/);
  assert.match(result.notes[0].text, /injury report/);
  assert.equal(result.line, 20.5);
  data.games[0].teams[0].players = data.games[0].teams[0].players.filter(player => player.id !== "11");
  assert.equal(check().competition.status, "limited");
  assert.match(check().competition.text, /in 5 of the last six games where both played.*availability is unverified/i);
  for (const game of data.games.slice(1, 4)) game.teams[0].players = game.teams[0].players.filter(player => player.id !== "11");
  assert.equal(check().competition.status, "unavailable", "fewer than three paired games are not enough");
  assert.equal((await loadCompetitionEvidence({ sport: "icehockey_nhl", league: "hockey/nhl",
    event: upcoming, players: ["Player A"], now, fetchJson: () => assert.fail("pregame NHL is not supported") })).size, 0);
});

test("review fetches upcoming workload history once for players in the same game", async () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  const source = server.slice(server.indexOf("const reviewLimits = new Map();"), server.indexOf("async function bestParlayFor("));
  const start = new Date(Date.now() + 60 * 60_000).toISOString();
  const upcoming = { ...event, commence_time: start };
  const calls = [];
  const c = {
    getSubscription: async () => ({ status: "active" }), isRateLimited: () => false,
    readJsonBody: async request => request, parlayBooks: new Set(["draftkings"]), parlayRules: { maxLegs: 8 },
    bestParlayMarkets: { basketball_nba: ["player_points"] }, cleanText: String, httpError: (status, message) => new Error(message),
    fetchOddsApi: async () => [upcoming], cached: async (key, ttl, fn) => fn(), fetchPlayerInjuries: async () => null,
    injuredPlayers: () => new Set(), parlayEventOdds: async () => ({}), parlayLiveGame: async () => null,
    reviewCompetitionEvidence: async (sport, fixture, players) => { calls.push([...players]); return new Map(); },
    reviewParlayLeg: args => ({ status: "kept", player: args.player }), console
  };
  runInNewContext(source, c);
  const legs = ["Player A", "Player B"].map(player => ({ sport: "basketball_nba", eventId: event.id,
    player, market: "player_points", side: "over", line: 20.5 }));
  const response = await c.reviewParlay({ book: "draftkings", legs }, "member", "address");
  assert.equal(response.legs.length, 2);
  assert.deepEqual(calls, [["Player A", "Player B"]]);
});

test("ambiguous fixtures, inactive players and incomplete schedules do not create evidence", async () => {
  const different = { id: "51", date: event.commence_time, competitions: [{ competitors }] };
  const original = { id: "50", date: event.commence_time, competitions: [{ competitors }] };
  assert.equal((await load(provider({ scoreboard: { events: [original, different] } }))).size, 0);
  const inactive = { ...box([{ ...row("10", "Player A", 15, 8), active: false }]),
    header: { competitions: [{ status: { type: { state: "in" } } }] } };
  assert.equal((await load(provider({ current: inactive }))).size, 0);
  assert.equal((await load(provider({ schedule: schedule.slice(1) }))).size, 0);
  const unfinished = structuredClone(schedule);
  unfinished[0].competitions[0].status.type.completed = false;
  assert.equal((await load(provider({ schedule: unfinished }))).size, 0);
});
