import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeWorkloadCompetition } from "./workload-competition.mjs";

const player = (id, position, label, value, extra = {}) => ({
  id, name: id, position, stats: label ? [{ label, value }] : [], ...extra
});
const gamesFor = (athleteValues, teammateValues, { position = "G", label = "MIN", teamId = "team" } = {}) =>
  athleteValues.map((value, i) => ({
    date: `2025-01-${String(i + 1).padStart(2, "0")}T19:00:00Z`,
    teams: [{ id: teamId, name: "Team", players: [
      player("a", position, label, value), player("b", position, label, teammateValues[i])
    ] }, { id: "opponent", name: "Opponent", players: [] }]
  }));
const analyze = (games, sport = "basketball_nba") => analyzeWorkloadCompetition({ sport, athleteId: "a", games });
const comparison = (games, sport) => analyze(games, sport).comparisons[0];

test("paired historical workloads split distinct higher and lower games without a causal claim", () => {
  const games = gamesFor([30, 28, 26, 22, 20, 18], [10, 12, 14, 20, 22, 24]);
  const result = analyze(games);
  assert.equal(result.status, "available");
  const { recentTrend, ...legacyComparison } = result.comparisons[0];
  assert.equal(recentTrend.reason, "as_of_required");
  assert.deepEqual(legacyComparison, {
    teammateId: "b", teammateName: "b", teamId: "team", teamName: "Team", position: "G",
    metric: "MIN", unit: "minutes", matchedGames: 6, status: "available", reason: null,
    lower: { games: 3, dates: ["2025-01-01", "2025-01-02", "2025-01-03"], teammateWorkloadMin: 10, teammateWorkloadMax: 14, teammateWorkloadAverage: 12, athleteWorkloadAverage: 28 },
    higher: { games: 3, dates: ["2025-01-04", "2025-01-05", "2025-01-06"], teammateWorkloadMin: 20, teammateWorkloadMax: 24, teammateWorkloadAverage: 22, athleteWorkloadAverage: 20 },
    athleteDifference: -8, athleteDifferencePercent: -28.57
  });
  assert.deepEqual(analyze([...games].reverse()).comparisons, result.comparisons);
});

test("requires six paired games and two separated groups of at least three, with no arbitrary tie split", () => {
  assert.equal(comparison(gamesFor([1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).reason, "insufficient_matched_games");
  const tied = comparison(gamesFor([1, 2, 3, 4, 5, 6], [1, 1, 1, 1, 2, 2]));
  assert.equal(tied.reason, "insufficient_distinct_workload_groups");
  assert.equal(tied.athleteDifference, null);
  assert.equal(tied.athleteDifferencePercent, null);
  const uneven = comparison(gamesFor([1, 2, 3, 4, 5, 6, 7], [1, 1, 1, 1, 2, 2, 2]));
  assert.equal(uneven.lower.games, 4);
  assert.equal(uneven.higher.games, 3);
});

test("percent difference is unavailable when the athlete's lower-group baseline is zero", () => {
  const entry = comparison(gamesFor([0, 0, 0, 2, 4, 6], [1, 2, 3, 4, 5, 6]));
  assert.equal(entry.athleteDifference, 4);
  assert.equal(entry.athleteDifferencePercent, null);
});

test("missing, malformed, conflicting or absent data never becomes zero", () => {
  const games = gamesFor([0, "", null, "DNP", "20x", 20, 22, 24, 26, 28], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  games[6].teams[0].players[1].stats.push({ label: "MIN", value: 6 });
  games[7].teams[0].players.pop();
  games[8].teams[0].players[1].stats[0].value = -1;
  const entry = comparison(games);
  assert.equal(entry.matchedGames, 3);
  assert.equal(entry.status, "unavailable");
  assert.equal(entry.lower, null);
});

test("only explicit same-team same-position matches count, separately across trades and role changes", () => {
  const games = gamesFor([1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]);
  games[0].teams[0].players[1].position = "F";
  games[1].teams[1].players.push(games[1].teams[0].players.pop());
  games[2].teams[0].id = "new-team";
  games[3].teams[0].players.forEach(p => { p.position = "F"; });
  const entries = analyze(games).comparisons;
  assert.deepEqual(entries.map(c => [c.teamId, c.position, c.matchedGames]),
    [["new-team", "G", 1], ["team", "F", 1], ["team", "G", 2]]);
});

test("ambiguous duplicate team-dates and duplicate player IDs are excluded, not double counted", () => {
  const games = gamesFor([1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8]);
  games.push(structuredClone(games[0]));
  games[1].teams[0].players.push(structuredClone(games[1].teams[0].players[1]));
  games[2].date = "2025-02-30";
  assert.equal(comparison(games).matchedGames, 5);
  assert.equal(analyze(games).status, "unavailable");
  games[3].teams[1].players.push(structuredClone(games[3].teams[0].players[0]));
  assert.equal(comparison(games).matchedGames, 4);
});

test("sport-specific ESPN labels and roles are used without equating unrelated workloads", () => {
  const values = [1, 2, 3, 4, 5, 6];
  for (const [sport, position, label, unit] of [
    ["basketball_wnba", "C", "MIN", "minutes"],
    ["icehockey_nhl", "C", "TOI", "minutes"],
    ["icehockey_nhl", "D", "TOI", "minutes"],
    ["americanfootball_nfl", "RB", "rushing CAR", "carries"],
    ["americanfootball_ncaaf", "WR", "receiving TGTS", "targets"],
    ["soccer_epl", "CD-L", "MIN", "minutes"]
  ]) {
    const workload = label === "TOI" ? values.map(v => `${v}:30`) : values;
    const entry = comparison(gamesFor(workload, workload, { position, label }), sport);
    assert.equal(entry.status, "available", sport);
    assert.equal(entry.metric, label);
    assert.equal(entry.unit, unit);
    if (label === "TOI") assert.equal(entry.lower.teammateWorkloadAverage, 2.5);
  }
  assert.equal(analyze(gamesFor(values, values, { position: "G", label: "TOI" }), "icehockey_nhl").reason, "unsupported_or_missing_position");
  assert.equal(analyze(gamesFor(values, values, { position: "QB", label: "passing C/ATT" }), "americanfootball_nfl").reason, "unsupported_or_missing_position");
  assert.equal(analyze(gamesFor(values, values), "baseball_mlb").reason, "unsupported_sport");
  const noMinutes = gamesFor(values, values, { position: "ST", label: "SH" });
  assert.equal(comparison(noMinutes, "soccer_epl").matchedGames, 0);
});

test("invalid inputs and unknown or missing positions are explicitly unavailable", () => {
  assert.equal(analyzeWorkloadCompetition({ sport: "basketball_nba", games: [] }).reason, "invalid_input");
  assert.equal(analyze([], "basketball_nba").reason, "athlete_not_found");
  assert.equal(analyze(gamesFor([1], [1], { position: "" })).reason, "unsupported_or_missing_position");
  const games = gamesFor([1], [1]);
  games[0].teams[0].players[1].position = "F";
  assert.equal(analyze(games).reason, "no_comparable_teammates");
});

const trendAnalyze = (games, sport = "basketball_nba", asOf = "2025-01-09") =>
  analyzeWorkloadCompetition({ sport, athleteId: "a", games, asOf }).comparisons[0].recentTrend;

function trendGames({ position = "G", workload = "MIN", production = ["PTS"], athleteWorkloads,
  teammateWorkloads, athleteProduction = [12, 12, 12, 12, 12, 12],
  teammateProduction = [8, 8, 8, 14, 14, 14] } = {}) {
  const games = gamesFor(athleteWorkloads || [30, 30, 30, 20, 20, 20],
    teammateWorkloads || [10, 10, 10, 16, 16, 16], { position, label: workload });
  games.forEach((game, i) => {
    const [athlete, teammate] = game.teams[0].players;
    for (const [j, label] of production.entries()) {
      athlete.stats.push({ label, value: j === 0 ? athleteProduction[i] : 0 });
      teammate.stats.push({ label, value: j === 0 ? teammateProduction[i] : 0 });
    }
  });
  return games;
}

test("recent warning uses chronological matched games and reports actual production and workload", () => {
  const games = trendGames();
  const trend = trendAnalyze([...games].reverse());
  assert.equal(trend.status, "warning");
  assert.equal(trend.reason, "recent_workload_and_production_shift");
  assert.deepEqual(trend.productionLabels, ["PTS"]);
  assert.deepEqual(trend.previous.samples[0], {
    date: "2025-01-01", comparable: true, athleteWorkload: 30, athleteProduction: 12,
    teammateWorkload: 10, teammateProduction: 8
  });
  assert.equal(trend.previous.athleteWorkloadAverage, 30);
  assert.equal(trend.recent.athleteWorkloadAverage, 20);
  assert.equal(trend.previous.teammateProductionAverage, 8);
  assert.equal(trend.recent.teammateProductionAverage, 14);
  assert.equal(trend.recent.samples.at(-1).date, "2025-01-06");
  assert.deepEqual(trend.changes, {
    athleteWorkload: -10, athleteWorkloadPercent: -33.33,
    teammateWorkload: 6, teammateWorkloadPercent: 60, teammateProduction: 6
  });
  assert.equal(analyzeWorkloadCompetition({ sport: "basketball_nba", athleteId: "a", games })
    .comparisons[0].recentTrend.reason, "as_of_required");
});

test("workload-ranked association alone is not a recent warning", () => {
  const games = trendGames({
    athleteWorkloads: [20, 30, 20, 30, 20, 30],
    teammateWorkloads: [20, 10, 20, 10, 20, 10],
    teammateProduction: [8, 8, 8, 8, 8, 8]
  });
  const result = analyzeWorkloadCompetition({ sport: "basketball_nba", athleteId: "a", asOf: "2025-01-09", games });
  assert.equal(result.comparisons[0].athleteDifference, -10);
  assert.equal(result.comparisons[0].recentTrend.status, "no_warning");
});

test("warning requires both material workload changes and a meaningful production increase", () => {
  for (const options of [
    { athleteWorkloads: [30, 30, 30, 29, 29, 29] },
    { teammateWorkloads: [10, 10, 10, 11, 11, 11] },
    { athleteWorkloads: [40, 40, 40, 35, 35, 35] },
    { teammateWorkloads: [30, 30, 30, 34, 34, 34] },
    { teammateProduction: [8, 8, 8, 11, 11, 11] },
    { athleteWorkloads: [30, 30, 30, 32, 32, 32] },
    { teammateWorkloads: [20, 20, 20, 10, 10, 10] }
  ]) {
    const trend = trendAnalyze(trendGames(options));
    assert.equal(trend.status, "no_warning");
    assert.equal(trend.reason, "thresholds_not_met");
  }
  assert.equal(trendAnalyze(trendGames({ teammateWorkloads: [0, 0, 0, 10, 10, 10] })).reason, "zero_workload_baseline");
  assert.equal(trendAnalyze(trendGames({ athleteWorkloads: [30, 30, 30, 20, 20, 0] })).reason, "zero_workload_observation");
  assert.equal(trendAnalyze(trendGames({
    athleteWorkloads: [15, 15, 15, 12, 12, 12], teammateWorkloads: [15, 15, 15, 18, 18, 18],
    teammateProduction: [8, 8, 8, 12, 12, 12]
  })).status, "warning", "the stated inclusive thresholds are met exactly");
});

test("recent samples must be fresh, dated and complete, without replacing missing games with older ones", () => {
  const earlier = trendGames();
  const extra = trendGames().slice(0, 2).map((game, i) => ({ ...game, date: `2024-12-${29 + i}` }));
  const games = [...extra, ...earlier];
  for (const missing of ["athlete", "teammate", "production", "workload", "position", "duplicate"]) {
    const changed = structuredClone(games);
    const team = changed.at(-1).teams[0];
    if (missing === "athlete") team.players.shift();
    if (missing === "teammate") team.players.pop();
    if (missing === "production") team.players[1].stats = team.players[1].stats.filter(stat => stat.label !== "PTS");
    if (missing === "workload") team.players[0].stats = team.players[0].stats.filter(stat => stat.label !== "MIN");
    if (missing === "position") team.players[1].position = "F";
    if (missing === "duplicate") changed.push(structuredClone(changed.at(-1)));
    const trend = trendAnalyze(changed);
    assert.equal(trend.status, "unavailable", missing);
    assert.equal(trend.reason, "incomplete_recent_sample", missing);
    assert.equal(trend.previous.samples[0].date, "2025-01-01", missing);
    if (missing === "teammate") assert.equal(trend.recent.samples[2].teammateWorkload, null);
    if (missing === "production") assert.equal(trend.recent.teammateProductionAverage, null);
    if (missing === "position") assert.equal(trend.recent.athleteWorkloadAverage, null);
  }
  assert.equal(trendAnalyze(earlier.slice(0, 5)).reason, "insufficient_team_games");
  assert.equal(trendAnalyze(earlier, "basketball_nba", "2025-02-01").reason, "stale_sample");
  const wide = structuredClone(earlier);
  wide[0].date = "2024-09-01";
  assert.equal(trendAnalyze(wide).reason, "stale_sample");
  assert.equal(trendAnalyze(earlier, "basketball_nba", "2025-01-05").reason, "insufficient_team_games");
});

test("malformed or conflicting production is unavailable rather than a zero", () => {
  for (const bad of ["", "12x", "-1", null, "2.5"]) {
    const games = trendGames();
    games[5].teams[0].players[1].stats[1].value = bad;
    const trend = trendAnalyze(games);
    assert.equal(trend.reason, "incomplete_recent_sample");
    assert.equal(trend.recent.samples[2].teammateProduction, null);
    assert.equal(trend.recent.teammateProductionAverage, null);
  }
  const games = trendGames();
  games[5].teams[0].players[1].stats.push({ label: "PTS", value: 14 });
  assert.equal(trendAnalyze(games).reason, "incomplete_recent_sample");
});

test("verified sport-specific production metrics must be present for both players", () => {
  const cases = [
    ["icehockey_nhl", "C", "TOI", ["G", "A"],
      ["20:00", "20:00", "20:00", "16:00", "16:00", "16:00"],
      ["10:00", "10:00", "10:00", "14:00", "14:00", "14:00"],
      [0, 0, 0, 1, 1, 1]],
    ["americanfootball_nfl", "RB", "rushing CAR", ["rushing YDS"],
      [20, 20, 20, 14, 14, 14], [10, 10, 10, 14, 14, 14], [-1, -1, -1, 20, 20, 20]],
    ["americanfootball_ncaaf", "WR", "receiving TGTS", ["receiving YDS"],
      [10, 10, 10, 6, 6, 6], [4, 4, 4, 8, 8, 8], [5, 5, 5, 25, 25, 25]],
    ["soccer_epl", "ST", "MIN", ["G"],
      [80, 80, 80, 60, 60, 60], [40, 40, 40, 60, 60, 60], [0, 0, 0, 1, 1, 1]]
  ];
  for (const [sport, position, workload, production, athleteWorkloads, teammateWorkloads, teammateProduction] of cases) {
    const games = trendGames({ position, workload, production, athleteWorkloads, teammateWorkloads, teammateProduction });
    const trend = trendAnalyze(games, sport);
    assert.equal(trend.status, "warning", sport);
    assert.deepEqual(trend.productionLabels, production);
    games[5].teams[0].players[0].stats = games[5].teams[0].players[0].stats.filter(stat => stat.label !== production.at(-1));
    assert.equal(trendAnalyze(games, sport).reason, "incomplete_recent_sample", sport);
  }
});
