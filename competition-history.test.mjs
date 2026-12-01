import { test } from "node:test";
import assert from "node:assert/strict";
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
  const fixture = { id: "50", date: event.commence_time, competitions: [{ competitors }] };
  const current = { ...box([row("10", "Player A", 15, 8), row("11", "Player B", 20, 12)]),
    header: { competitions: [{ status: { type: { state: "in" } } }] } };
  return async url => {
    if (url.includes("/scoreboard")) return overrides.scoreboard || { events: [fixture] };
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
