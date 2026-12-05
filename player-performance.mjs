import playerSearch from "./player-search.js";

const leagues = { basketball_nba: "nba", americanfootball_nfl: "nfl" };
const fields = {
  basketball_nba: ["pts", "reb", "ast", "fg3m", "blk", "stl", "turnover"],
  americanfootball_nfl: ["passing_yards", "passing_touchdowns", "passing_completions", "passing_attempts",
    "passing_interceptions", "rushing_yards", "rushing_touchdowns", "rushing_attempts",
    "receptions", "receiving_yards", "receiving_touchdowns"]
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const nameKey = name => playerSearch.prepare(name).compact;

export function createPlayerPerformance({ apiKey, fetcher = fetch, now = Date.now } = {}) {
  const cache = new Map(), pending = new Map(), requests = [];
  let nbaTeams, nbaTeamsPending;
  async function request(path, params, { requireMeta = true, paginated = false } = {}) {
    const time = now();
    while (requests.length && requests[0] <= time - 60_000) requests.shift();
    if (requests.length >= 4) throw fail(429, "Statistics are busy. Please try again in a minute.");
    requests.push(time);
    const url = new URL(`https://api.balldontlie.io/${path}`);
    for (const [key, value] of params) url.searchParams.append(key, value);
    let response;
    try {
      response = await fetcher(url, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(15000) });
    } catch (error) {
      console.warn("Player statistics provider request failed:", error?.name || "Error");
      throw fail(503, "The statistics provider is temporarily unavailable.");
    }
    if (!response.ok) {
      console.warn(`Player statistics provider returned HTTP ${response.status}.`);
      throw fail(response.status === 429 ? 429 : 503,
        response.status === 429 ? "Statistics are busy. Please try again in a minute."
          : response.status === 401 || response.status === 403
            ? `Statistics provider rejected account access (HTTP ${response.status}).`
            : "Player statistics are temporarily unavailable.");
    }
    let body;
    try { body = await response.json(); } catch { throw fail(503, "The statistics provider returned an invalid response."); }
    if (!Array.isArray(body?.data) || (requireMeta && !body.meta) || (!paginated && body.meta?.next_cursor != null)) {
      throw fail(503, "Player statistics could not be verified completely.");
    }
    return paginated ? body : body.data;
  }

  async function getNbaTeams() {
    if (nbaTeams && nbaTeams.expires > now()) return nbaTeams.value;
    if (!nbaTeamsPending) {
      nbaTeamsPending = request("v1/teams", [["per_page", "100"]], { requireMeta: false }).then(value => {
        nbaTeams = { value, expires: now() + 24 * 60 * 60_000 };
        return value;
      }).finally(() => { nbaTeamsPending = null; });
    }
    return nbaTeamsPending;
  }

  async function load({ sport, player, home, away, start }) {
    const league = leagues[sport];
    const suffixes = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);
    const words = player.trim().split(/\s+/).filter(word => !suffixes.has(word.toLowerCase().replace(/\./g, "")));
    const search = words.at(-1);
    const prefix = league === "nba" ? "v1" : "nfl/v1";
    const candidates = await request(`${prefix}/players/active`, [["search", search], ["per_page", "100"]]);
    const teams = new Set([nameKey(home), nameKey(away)]);
    const matches = candidates.filter(item => nameKey(`${item.first_name || ""} ${item.last_name || ""}`) === nameKey(player) &&
      teams.has(nameKey(item.team?.full_name)) && Number.isSafeInteger(item.id) && item.id > 0);
    if (matches.length !== 1) throw fail(503, "The player and team could not be matched uniquely to the statistics provider.");
    const playerId = matches[0].id;
    const nextOpponent = nameKey(matches[0].team.full_name) === nameKey(home) ? away : home;
    const date = new Date(start);
    const nbaDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(date).reduce((parts, part) => ({ ...parts, [part.type]: part.value }), {});
    const nbaGameDate = `${nbaDate.year}-${nbaDate.month}-${nbaDate.day}`;
    const params = [["player_ids[]", String(playerId)], ["per_page", "100"]];
    if (sport === "basketball_nba") {
      const year = Number(nbaDate.year) - (Number(nbaDate.month) < 7 ? 1 : 0);
      params.push(["seasons[]", String(year)], ["end_date", nbaGameDate]);
    } else {
      const year = date.getUTCFullYear() - (date.getUTCMonth() < 3 ? 1 : 0);
      params.push(["seasons[]", String(year)], ["season_types[]", "2"], ["season_types[]", "3"]);
    }
    const rows = [];
    const cursors = new Set();
    let cursor;
    do {
      const page = await request(`${prefix}/stats`, cursor == null ? params : [...params, ["cursor", String(cursor)]],
        { paginated: true });
      rows.push(...page.data);
      cursor = page.meta.next_cursor;
      if (cursor != null) {
        if ((!Number.isSafeInteger(cursor) && typeof cursor !== "string") || String(cursor).trim() === "" || cursors.has(String(cursor))) {
          throw fail(503, "Player statistics could not be verified completely.");
        }
        cursors.add(String(cursor));
      }
    } while (cursor != null);
    const recent = rows.filter(row => row.player?.id === playerId &&
      (row.game?.status_state === "final" || row.game?.status === "Final") &&
      Number.isFinite(Date.parse(row.game?.date)) && (sport === "basketball_nba"
        ? row.game.date.slice(0, 10) < nbaGameDate
        : Date.parse(row.game.date) < date.getTime()))
      .sort((a, b) => Date.parse(b.game.date) - Date.parse(a.game.date)).slice(0, 10);
    const needsTeams = sport === "basketball_nba" && recent.some(row =>
      Number.isSafeInteger(row.team?.id) && Number.isSafeInteger(row.game?.home_team_id) &&
      Number.isSafeInteger(row.game?.visitor_team_id));
    const teamList = needsTeams ? await getNbaTeams() : [];
    const games = recent.map(row => {
      const homeId = row.game.home_team?.id ?? row.game.home_team_id;
      const awayId = row.game.visitor_team?.id ?? row.game.visitor_team_id;
      const teamId = row.team?.id;
      const isHome = teamId != null && homeId != null && awayId != null && homeId !== awayId
        ? teamId === homeId ? true : teamId === awayId ? false : null : null;
      const opponentId = isHome === true ? awayId : isHome === false ? homeId : null;
      const opponent = isHome === true ? row.game.visitor_team : isHome === false ? row.game.home_team : null;
      const found = opponent || teamList.find(team => team.id === opponentId);
      const score = isHome === true ? row.game.home_team_score : row.game.visitor_team_score;
      const opponentScore = isHome === true ? row.game.visitor_team_score : row.game.home_team_score;
      return {
        date: row.game.date,
        home: isHome,
        opponent: found && typeof found.full_name === "string" && found.full_name.trim()
          ? { name: found.full_name, abbreviation: typeof found.abbreviation === "string" ? found.abbreviation : "" } : null,
        isNextOpponent: Boolean(found?.full_name && nameKey(found.full_name) === nameKey(nextOpponent)),
        score: isHome !== null && Number.isFinite(score) && Number.isFinite(opponentScore) ? [score, opponentScore] : null,
        stats: Object.fromEntries(fields[sport].filter(key => typeof row[key] === "number" && Number.isFinite(row[key]))
          .map(key => [key, row[key]]))
      };
    });
    return { games, checkedAt: new Date(now()).toISOString(), scope: sport === "basketball_nba" ? "current NBA season" : "current NFL season" };
  }

  return async function read(input) {
    const { sport, player, home, away, start } = input;
    if (!leagues[sport]) throw fail(400, "Player performance is available for NBA and NFL only.");
    if (![player, home, away].every(value => typeof value === "string" && value.trim().length > 1 && value.length <= 100) ||
        !nameKey(home) || !nameKey(away) || nameKey(home) === nameKey(away) ||
        typeof start !== "string" || !Number.isFinite(Date.parse(start)) ||
        Date.parse(start) < now() - 400 * 86400_000 || Date.parse(start) > now() + 45 * 86400_000) {
      throw fail(400, "Provide a valid player and game.");
    }
    if (!apiKey) throw fail(503, "Player statistics are not configured.");
    const key = JSON.stringify([sport, player, home, away, start]);
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.value;
    if (pending.has(key)) return pending.get(key);
    const promise = load(input).then(value => {
      cache.set(key, { value, expires: now() + 60 * 60_000 });
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}
