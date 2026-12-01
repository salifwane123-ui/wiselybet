// Descriptive, paired historical box-score comparisons; never a substitution or causal inference.
// ESPN summary player labels are those produced by the live-game normalizer: basketball MIN,
// hockey TOI, football "rushing CAR"/"receiving TGTS", and soccer roster MIN when available.
// Production comes from ESPN summary box scores (PTS, G+A, rushing/receiving YDS) or
// soccer roster totalGoals normalized to G. These are box-score outcomes, not role proof.

const soccerSports = new Set([
  "soccer_epl", "soccer_spain_la_liga", "soccer_uefa_champs_league", "soccer_usa_mls",
  "soccer_italy_serie_a", "soccer_germany_bundesliga", "soccer_france_ligue_one"
]);
const soccerPositions = new Set([
  "D", "M", "F", "LB", "RB", "CB", "LWB", "RWB", "DM", "CM", "AM", "LM", "RM",
  "LW", "RW", "CF", "ST", "CD-L", "CD-R", "DM-L", "DM-R", "CM-L", "CM-R",
  "AM-L", "AM-R", "FW-L", "FW-R"
]);

function metricFor(sport, position) {
  if (["basketball_nba", "basketball_wnba"].includes(sport) &&
      ["G", "F", "C", "PG", "SG", "SF", "PF"].includes(position)) {
    return { label: "MIN", unit: "minutes", kind: "time" };
  }
  if (sport === "icehockey_nhl" && ["C", "LW", "RW", "D"].includes(position)) {
    return { label: "TOI", unit: "minutes", kind: "clock" };
  }
  if (["americanfootball_nfl", "americanfootball_ncaaf"].includes(sport)) {
    if (position === "RB") return { label: "rushing CAR", unit: "carries", kind: "count" };
    if (["WR", "TE"].includes(position)) return { label: "receiving TGTS", unit: "targets", kind: "count" };
  }
  if (soccerSports.has(sport) && soccerPositions.has(position)) {
    return { label: "MIN", unit: "minutes", kind: "time" };
  }
  return null;
}

function trendRules(sport, position) {
  if (sport === "basketball_nba" || sport === "basketball_wnba") {
    return { productionLabels: ["PTS"], productionUnit: "points", workloadChange: 3, productionIncrease: 4 };
  }
  if (sport === "icehockey_nhl") {
    return { productionLabels: ["G", "A"], productionUnit: "points (goals + assists)", workloadChange: 2, productionIncrease: 2 / 3 };
  }
  if (sport === "americanfootball_nfl" || sport === "americanfootball_ncaaf") {
    return position === "RB"
      ? { productionLabels: ["rushing YDS"], productionUnit: "rushing yards", workloadChange: 2, productionIncrease: 15 }
      : { productionLabels: ["receiving YDS"], productionUnit: "receiving yards", workloadChange: 2, productionIncrease: 15 };
  }
  return { productionLabels: ["G"], productionUnit: "goals", workloadChange: 10, productionIncrease: 2 / 3 };
}

const supported = sport => ["basketball_nba", "basketball_wnba", "icehockey_nhl",
  "americanfootball_nfl", "americanfootball_ncaaf"].includes(sport) || soccerSports.has(sport);
const idOf = value => (typeof value === "string" || typeof value === "number") && String(value).trim()
  ? String(value).trim() : null;
const positionOf = player => typeof player?.position === "string" ? player.position.trim().toUpperCase() : "";

function readWorkload(player, metric) {
  if (!Array.isArray(player?.stats)) return null;
  const found = player.stats.filter(stat => stat?.label === metric.label);
  if (found.length !== 1) return null;
  const value = found[0].value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (metric.kind !== "count" && /^\d+:[0-5]\d$/.test(text)) {
    const [minutes, seconds] = text.split(":").map(Number);
    return minutes + seconds / 60;
  }
  if (metric.kind === "clock" || !/^\d+(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  if (!Number.isFinite(number) || (metric.kind === "count" && !Number.isInteger(number))) return null;
  return number;
}

function readProduction(player, rules) {
  if (!Array.isArray(player?.stats)) return null;
  const numbers = [];
  for (const label of rules.productionLabels) {
    const matches = player.stats.filter(stat => stat?.label === label);
    if (matches.length !== 1) return null;
    const value = matches[0].value;
    if (typeof value !== "string" && typeof value !== "number") return null;
    const text = String(value).trim();
    const signed = label === "rushing YDS" || label === "receiving YDS";
    if (!(signed ? /^-?\d+$/ : /^\d+$/).test(text)) return null;
    const number = Number(text);
    if (!Number.isSafeInteger(number)) return null;
    numbers.push(number);
  }
  return numbers.reduce((sum, number) => sum + number, 0);
}

function dateKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day ? day : null;
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const round = value => Math.round(value * 100) / 100;

function chronologicalTrend(group, records, occurrences, subjectId, sport, asOf) {
  const rules = trendRules(sport, group.position);
  const asOfDay = dateKey(asOf);
  const days = new Map();
  for (const record of records) {
    if (record.teamId !== group.teamId || (asOfDay && record.date > asOfDay)) continue;
    if (!days.has(record.date)) days.set(record.date, record);
  }
  const latest = [...days.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6).reverse();
  const samples = latest.map(record => {
    const { team, date, key } = record;
    const players = Array.isArray(team?.players) ? team.players : [];
    const ids = players.map(player => idOf(player?.id)).filter(Boolean);
    const valid = !record.invalid && occurrences.get(key) === 1 && Array.isArray(team?.players) &&
      new Set(ids).size === ids.length;
    const athlete = valid ? players.find(player => idOf(player?.id) === subjectId) : null;
    const teammate = valid ? players.find(player => idOf(player?.id) === group.teammateId) : null;
    return {
      date,
      comparable: Boolean(athlete && teammate && positionOf(athlete) === group.position &&
        positionOf(teammate) === group.position),
      athleteWorkload: readWorkload(athlete, group.metric),
      athleteProduction: readProduction(athlete, rules),
      teammateWorkload: readWorkload(teammate, group.metric),
      teammateProduction: readProduction(teammate, rules)
    };
  });
  const rawAverage = (part, key) => part.length === 3 && part.every(sample => sample.comparable && sample[key] !== null)
    ? mean(part.map(sample => sample[key])) : null;
  const describe = part => {
    const average = key => {
      const value = rawAverage(part, key);
      return value === null ? null : round(value);
    };
    return {
      games: part.length, samples: part,
      athleteWorkloadAverage: average("athleteWorkload"),
      athleteProductionAverage: average("athleteProduction"),
      teammateWorkloadAverage: average("teammateWorkload"),
      teammateProductionAverage: average("teammateProduction")
    };
  };
  const previous = describe(samples.slice(0, Math.max(0, samples.length - 3)));
  const recent = describe(samples.slice(-3));
  const difference = key => {
    const before = rawAverage(previous.samples, key), after = rawAverage(recent.samples, key);
    return before !== null && after !== null ? round(after - before) : null;
  };
  const percent = key => {
    const before = rawAverage(previous.samples, key), after = rawAverage(recent.samples, key);
    return before !== null && before > 0 && after !== null ? round(100 * (after - before) / before) : null;
  };
  const result = {
    status: "unavailable", reason: null, asOf: asOfDay,
    productionLabels: rules.productionLabels, productionUnit: rules.productionUnit,
    thresholds: { minWorkloadChange: rules.workloadChange, minWorkloadChangePercent: 20,
      minProductionIncrease: rules.productionIncrease, maxLatestAgeDays: 21, maxSampleSpanDays: 90 },
    previous, recent,
    changes: {
      athleteWorkload: difference("athleteWorkload"),
      athleteWorkloadPercent: percent("athleteWorkload"),
      teammateWorkload: difference("teammateWorkload"),
      teammateWorkloadPercent: percent("teammateWorkload"),
      teammateProduction: difference("teammateProduction")
    }
  };
  if (!asOfDay) return { ...result, reason: "as_of_required" };
  if (samples.length < 6) return { ...result, reason: "insufficient_team_games" };
  const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
  if (daysBetween(samples[5].date, asOfDay) > 21 || daysBetween(samples[0].date, samples[5].date) > 90) {
    return { ...result, reason: "stale_sample" };
  }
  if (samples.some(sample => !sample.comparable || sample.athleteWorkload === null ||
      sample.teammateWorkload === null || sample.athleteProduction === null || sample.teammateProduction === null)) {
    return { ...result, reason: "incomplete_recent_sample" };
  }
  // Use unrounded values to decide thresholds.
  const avg = (part, key) => mean(part.map(sample => sample[key]));
  const old = samples.slice(0, 3), now = samples.slice(3);
  const athleteBefore = avg(old, "athleteWorkload"), teammateBefore = avg(old, "teammateWorkload");
  if (athleteBefore <= 0 || teammateBefore <= 0) return { ...result, reason: "zero_workload_baseline" };
  if (samples.some(sample => sample.athleteWorkload === 0 || sample.teammateWorkload === 0)) {
    return { ...result, reason: "zero_workload_observation" };
  }
  const athleteDrop = athleteBefore - avg(now, "athleteWorkload");
  const teammateRise = avg(now, "teammateWorkload") - teammateBefore;
  const productionRiseTotal = now.reduce((sum, sample) => sum + sample.teammateProduction, 0) -
    old.reduce((sum, sample) => sum + sample.teammateProduction, 0);
  const warning = athleteDrop >= rules.workloadChange && athleteDrop / athleteBefore >= 0.2 &&
    teammateRise >= rules.workloadChange && teammateRise / teammateBefore >= 0.2 &&
    productionRiseTotal >= rules.productionIncrease * 3;
  return { ...result, status: warning ? "warning" : "no_warning",
    reason: warning ? "recent_workload_and_production_shift" : "thresholds_not_met" };
}

function summarize(group) {
  const sorted = [...group.samples].sort((a, b) => a.teammate - b.teammate);
  const base = {
    teammateId: group.teammateId, teammateName: group.teammateName,
    teamId: group.teamId, teamName: group.teamName, position: group.position,
    metric: group.metric.label, unit: group.metric.unit, matchedGames: sorted.length,
    status: "unavailable", reason: "insufficient_matched_games", lower: null, higher: null,
    athleteDifference: null, athleteDifferencePercent: null
  };
  if (sorted.length < 6) return base;
  let cut = null;
  for (let i = 3; i <= sorted.length - 3; i++) {
    if (sorted[i - 1].teammate === sorted[i].teammate) continue;
    if (cut === null || Math.abs(sorted.length - 2 * i) < Math.abs(sorted.length - 2 * cut)) cut = i;
  }
  if (cut === null) return { ...base, reason: "insufficient_distinct_workload_groups" };
  const describe = samples => ({
    games: samples.length,
    dates: samples.map(sample => sample.date).sort(),
    teammateWorkloadMin: round(samples[0].teammate),
    teammateWorkloadMax: round(samples[samples.length - 1].teammate),
    teammateWorkloadAverage: round(mean(samples.map(sample => sample.teammate))),
    athleteWorkloadAverage: round(mean(samples.map(sample => sample.athlete)))
  });
  const lowerSamples = sorted.slice(0, cut), higherSamples = sorted.slice(cut);
  const lowerAverage = mean(lowerSamples.map(sample => sample.athlete));
  const higherAverage = mean(higherSamples.map(sample => sample.athlete));
  return {
    ...base, status: "available", reason: null,
    lower: describe(lowerSamples), higher: describe(higherSamples),
    athleteDifference: round(higherAverage - lowerAverage),
    athleteDifferencePercent: lowerAverage > 0 ? round(100 * (higherAverage - lowerAverage) / lowerAverage) : null
  };
}

/**
 * Input: { sport, athleteId, asOf?, games: [{ date, teams: [{ id, name, players:
 *   [{ id, name, position, stats: [{ label, value }] }] }] }] }.
 * The caller must supply completed games, historical team/position identities and one
 * league at a time; no event status, roster membership or absence is inferred.
 *
 * Output: { status, reason, athleteId, sport, comparisons }. Each comparison has team
 * and teammate IDs/names, exact position, metric, unit, matchedGames, status and reason.
 * Available comparisons include lower/higher { games, dates, teammateWorkloadMin,
 * teammateWorkloadMax, teammateWorkloadAverage, athleteWorkloadAverage },
 * athleteDifference (higher minus lower), and athleteDifferencePercent (relative to
 * the lower-group athlete average, null for a zero baseline). Unavailable quantities
 * are null; missing/unlisted players and stats are never zeros.
 *
 * At least six complete same-team games and three per strictly separated teammate
 * workload group are required. The most balanced non-tied cutoff is used. A date/team
 * appearing more than once is ambiguous and excluded, including doubleheaders.
 * Teams, positions and metrics are never pooled. These descriptive associations do
 * not establish competing roles, substitution, causality or a predictive effect.
 *
 * Each comparison also has recentTrend: previous/recent groups of three chronological
 * team games with dated, normalized workload and production values for both players.
 * The latest six team games must all have both players in the exact position and all
 * four values; no older complete game substitutes for an absent or incomplete game.
 * Explicit zero workloads are displayed but cannot establish participation for a warning.
 * An explicit asOf date is needed for a warning; the latest game must be within 21 days
 * and the six-game span within 90 days. Warning requires >=20% and the stated absolute
 * workload changes in opposite directions, and the stated production increase. Rules
 * are conservative heuristics, not validated prediction or a reason to exclude bets.
 * Supplying incomplete team schedules can make even these six games unrepresentative.
 * The top-level status remains the legacy workload-ranked comparison status; use
 * recentTrend.status for the independently evaluated chronological warning.
 *
 * ESPN's unofficial summary feed supplies basketball MIN, hockey TOI and football
 * grouped rushing CAR / receiving TGTS; football box-score positions are often absent.
 * Soccer roster minutes are often absent. Baseball and goalkeepers are unsupported:
 * normalized box-score position/workload alone cannot establish comparable roles.
 */
export function analyzeWorkloadCompetition({ sport, athleteId, games, asOf } = {}) {
  const subjectId = idOf(athleteId);
  const result = { status: "unavailable", reason: null, athleteId: subjectId, sport, comparisons: [] };
  if (!supported(sport)) return { ...result, reason: "unsupported_sport" };
  if (!subjectId || !Array.isArray(games)) return { ...result, reason: "invalid_input" };

  const records = [];
  const occurrences = new Map();
  for (const game of games) {
    const date = dateKey(game?.date);
    if (!date || !Array.isArray(game?.teams)) continue;
    const teamIds = game.teams.map(team => idOf(team?.id));
    const subjectTeams = game.teams.filter(team => Array.isArray(team?.players) &&
      team.players.some(player => idOf(player?.id) === subjectId));
    const invalid = teamIds.some(id => !id) || new Set(teamIds).size !== teamIds.length || subjectTeams.length > 1;
    for (const team of game.teams) {
      const teamId = idOf(team?.id);
      if (!teamId) continue;
      const key = JSON.stringify([date, teamId]);
      occurrences.set(key, (occurrences.get(key) || 0) + 1);
      records.push({ date, team, teamId, key, invalid });
    }
  }

  const groups = new Map();
  let subjectSeen = false, roleSeen = false;
  for (const { date, team, teamId, key, invalid } of records) {
    if (invalid || occurrences.get(key) !== 1 || !Array.isArray(team.players)) continue;
    const players = team.players.filter(player => idOf(player?.id));
    const ids = players.map(player => idOf(player.id));
    if (new Set(ids).size !== ids.length) continue;
    const athlete = players.find(player => idOf(player.id) === subjectId);
    if (!athlete) continue;
    subjectSeen = true;
    const position = positionOf(athlete);
    const metric = metricFor(sport, position);
    if (!metric) continue;
    roleSeen = true;
    const athleteWorkload = readWorkload(athlete, metric);
    for (const teammate of players) {
      const teammateId = idOf(teammate.id);
      if (teammateId === subjectId || positionOf(teammate) !== position) continue;
      const groupKey = JSON.stringify([teamId, teammateId, position, metric.label]);
      if (!groups.has(groupKey)) groups.set(groupKey, {
        teammateId, teammateName: typeof teammate.name === "string" ? teammate.name : null,
        teamId, teamName: typeof team.name === "string" ? team.name : null,
        position, metric, samples: []
      });
      const teammateWorkload = readWorkload(teammate, metric);
      if (athleteWorkload !== null && teammateWorkload !== null) {
        groups.get(groupKey).samples.push({ date, athlete: athleteWorkload, teammate: teammateWorkload });
      }
    }
  }
  result.comparisons = [...groups.values()].map(group => ({
    ...summarize(group), recentTrend: chronologicalTrend(group, records, occurrences, subjectId, sport, asOf)
  })).sort((a, b) =>
    a.teamId.localeCompare(b.teamId) || a.teammateId.localeCompare(b.teammateId) || a.position.localeCompare(b.position));
  if (result.comparisons.some(comparison => comparison.status === "available")) {
    result.status = "available";
  } else {
    result.reason = !subjectSeen ? "athlete_not_found" : !roleSeen ? "unsupported_or_missing_position"
      : !result.comparisons.length ? "no_comparable_teammates" : "insufficient_evidence";
  }
  return result;
}
