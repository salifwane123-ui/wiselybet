const leagues = { basketball_nba: "nba", americanfootball_nfl: "nfl" };
const markets = {
  basketball_nba: {
    points: "player_points", rebounds: "player_rebounds", assists: "player_assists",
    threes: "player_threes", blocks: "player_blocks", steals: "player_steals",
    points_rebounds_assists: "player_points_rebounds_assists"
  },
  americanfootball_nfl: {
    passing_yards: "player_pass_yds", passing_tds: "player_pass_tds",
    passing_completions: "player_pass_completions", passing_attempts: "player_pass_attempts",
    passing_interceptions: "player_pass_interceptions", rushing_yards: "player_rush_yds",
    rushing_tds: "player_rush_tds", rushing_attempts: "player_rush_attempts",
    receptions: "player_receptions", receiving_yards: "player_reception_yds",
    receiving_tds: "player_reception_tds", passing_rushing_yards: "player_pass_rush_yds",
    rushing_receiving_yards: "player_rush_reception_yds"
  }
};
const bookNames = {
  draftkings: ["draftkings", "DraftKings"], fanduel: ["fanduel", "FanDuel"],
  caesars: ["williamhill_us", "Caesars"], betmgm: ["betmgm", "BetMGM"],
  fanatics: ["fanatics", "Fanatics"], betrivers: ["betrivers", "BetRivers"],
  ballybet: ["ballybet", "Bally Bet"]
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const decimal = value => typeof value === "number" && Number.isFinite(value) && Math.abs(value) >= 100
  ? value > 0 ? 1 + value / 100 : 1 + 100 / -value : null;
const number = value => value !== null && value !== undefined && String(value).trim() !== "" &&
  Number.isFinite(Number(value)) ? Number(value) : null;
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : "";
const link = item => {
  if (typeof item?.url !== "string") return undefined;
  try {
    const url = new URL(item.url);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
};

export function createBallDontLieOdds({ apiKey, fetcher = fetch, now = Date.now, reserve = createBallDontLieLimiter(now) } = {}) {
  const schedules = new Map(), pendingSchedules = new Map();
  async function get(path, params, paginated = true) {
    if (!apiKey) throw fail(503, "BALLDONTLIE odds are not configured.");
    const rows = [], cursors = new Set();
    let cursor;
    do {
      const url = new URL(`https://api.balldontlie.io/${path}`);
      for (const [key, value] of params) url.searchParams.append(key, String(value));
      if (paginated) url.searchParams.set("per_page", "100");
      if (cursor) url.searchParams.set("cursor", String(cursor));
      reserve();
      let response;
      try {
        response = await fetcher(url, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(15000) });
      } catch (error) {
        console.warn("BALLDONTLIE odds request failed:", error?.name || "Error");
        throw fail(503, "BALLDONTLIE odds are temporarily unavailable.");
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw fail(503, "BALLDONTLIE denied odds access. Check the league's GOAT subscription.");
        }
        throw fail(response.status === 429 ? 429 : 503,
          response.status === 429 ? "BALLDONTLIE odds rate limit reached. Try again shortly."
            : `BALLDONTLIE odds request failed (HTTP ${response.status}).`);
      }
      let body;
      try { body = await response.json(); } catch { throw fail(502, "BALLDONTLIE returned invalid odds data."); }
      if (!Array.isArray(body?.data) || !body.meta || (paginated && typeof body.meta !== "object")) {
        throw fail(502, "BALLDONTLIE returned an incomplete odds response.");
      }
      rows.push(...body.data);
      cursor = paginated ? body.meta.next_cursor : null;
      if (cursor != null) {
        if (!Number.isSafeInteger(cursor) || cursor <= 0 || cursors.has(cursor) || cursors.size >= 50) {
          throw fail(502, "BALLDONTLIE odds pagination could not be completed.");
        }
        cursors.add(cursor);
      }
    } while (cursor != null);
    return rows;
  }

  async function events(sport) {
    const league = leagues[sport];
    if (!league) throw fail(400, "BALLDONTLIE odds are only configured for NBA and NFL.");
    const cached = schedules.get(sport);
    if (cached && cached.expires > now()) return cached.events;
    if (pendingSchedules.has(sport)) return pendingSchedules.get(sport);
    const promise = (async () => {
      const today = new Date(now()).toISOString().slice(0, 10);
      const base = Date.parse(`${today}T12:00:00Z`);
      const dates = Array.from({ length: 10 }, (_, index) =>
        ["dates[]", new Date(base + (index - 1) * 86400_000).toISOString().slice(0, 10)]);
      const games = await get(`${league}/v1/games`, dates);
      const found = new Map();
      for (const game of games) {
        const start = league === "nba" ? game.datetime : game.date;
        const home = game.home_team?.full_name, away = game.visitor_team?.full_name;
        if (!Number.isSafeInteger(game.id) || game.id <= 0 || !timestamp(start) ||
            typeof home !== "string" || !home.trim() || typeof away !== "string" || !away.trim() ||
            !["scheduled", "in_progress"].includes(game.status_state)) continue;
        found.set(String(game.id), { id: String(game.id), sport_key: sport, commence_time: start, status_state: game.status_state,
          home_team: home, away_team: away });
      }
      const result = [...found.values()].sort((a, b) => Date.parse(a.commence_time) - Date.parse(b.commence_time));
      schedules.set(sport, { events: result, expires: now() + 60_000 });
      return result;
    })().finally(() => pendingSchedules.delete(sport));
    pendingSchedules.set(sport, promise);
    return promise;
  }

  async function eventOdds(sport, id, parameters) {
    const league = leagues[sport];
    if (!league || !/^\d{1,15}$/.test(id)) throw fail(400, "Invalid BALLDONTLIE game.");
    const event = (await events(sport)).find(item => item.id === id);
    if (!event) throw fail(404, "BALLDONTLIE game is unavailable. Refresh the game list.");
    const requested = new Set(String(parameters.markets || "").split(",").filter(Boolean));
    const available = new Set(["h2h", "spreads", "totals", ...Object.values(markets[sport])]);
    const baseMarket = key => key.replace(/^alternate_/, "").replace(/_alternate$/, "");
    if (requested.size && ![...requested].some(key => available.has(baseMarket(key)))) {
      throw fail(501, "This market is not available in the BALLDONTLIE odds trial.");
    }
    const wantGame = [...requested].some(key => ["h2h", "spreads", "totals"].includes(baseMarket(key)));
    const wantProps = [...requested].some(key => baseMarket(key).startsWith("player_"));
    const [gameOdds, propOdds] = await Promise.all([
      wantGame ? get(`${league}/${league === "nba" ? "v2" : "v1"}/odds`, [["game_ids[]", id]]) : [],
      wantProps ? get(`${league}/${league === "nba" ? "v2" : "v1"}/odds/player_props`, [["game_id", id]], false) : []
    ]);
    const relevantProps = propOdds.filter(row => String(row.game_id) === id && markets[sport][row.prop_type] &&
      [...requested].some(key => baseMarket(key) === markets[sport][row.prop_type]) && row.market?.type === "over_under");
    const ids = [...new Set(relevantProps.map(row => row.player_id).filter(Number.isSafeInteger))];
    const names = new Map();
    for (let offset = 0; offset < ids.length; offset += 100) {
      const players = await get(`${league}/v1/players`, ids.slice(offset, offset + 100).map(player => ["player_ids[]", player]));
      for (const player of players) {
        const name = [player.first_name, player.last_name].filter(part => typeof part === "string" && part.trim()).join(" ").trim();
        if (Number.isSafeInteger(player.id) && name) names.set(player.id, name);
      }
    }
    if (ids.some(player => !names.has(player))) throw fail(502, "BALLDONTLIE player names could not be matched.");
    const bookFilter = new Set(String(parameters.bookmakers || "").split(",").filter(Boolean));
    const books = new Map();
    const live = event.status_state === "in_progress" || now() >= Date.parse(event.commence_time);
    const maxAge = (live ? 6 : 20) * 60_000;
    const fresh = value => {
      const time = Date.parse(value);
      return Number.isFinite(time) && time <= now() + 60_000 && now() - time < maxAge;
    };
    function add(vendor, key, updated, outcomes, eventLink) {
      const book = bookNames[vendor];
      if (!book || (bookFilter.size && !bookFilter.has(book[0])) || !requested.has(key) || !fresh(updated) || !outcomes.length) return;
      if (!books.has(book[0])) books.set(book[0], { key: book[0], title: book[1], markets: [] });
      const url = link(eventLink);
      if (url && !books.get(book[0]).link) books.get(book[0]).link = url;
      books.get(book[0]).markets.push({ key, last_update: updated, outcomes });
    }
    function outcome(name, price, point, description, deeplink) {
      const value = decimal(price);
      if (value === null) return null;
      const url = link(deeplink);
      return { name, price: value, ...(point !== null ? { point } : {}), ...(description ? { description } : {}), ...(url ? { link: url } : {}) };
    }
    for (const row of gameOdds) {
      if (String(row.game_id) !== id) continue;
      const selection = row.deeplinks?.selections || {};
      add(row.vendor, "h2h", row.updated_at, [
        outcome(event.home_team, row.moneyline_home_odds, null, "", selection.moneyline_home),
        outcome(event.away_team, row.moneyline_away_odds, null, "", selection.moneyline_away)
      ].filter(Boolean), row.deeplinks?.event);
      add(row.vendor, "spreads", row.updated_at, [
        outcome(event.home_team, row.spread_home_odds, number(row.spread_home_value), "", selection.spread_home),
        outcome(event.away_team, row.spread_away_odds, number(row.spread_away_value), "", selection.spread_away)
      ].filter(item => item && item.point !== undefined), row.deeplinks?.event);
      const total = number(row.total_value);
      add(row.vendor, "totals", row.updated_at, total === null ? [] : [
        outcome("Over", row.total_over_odds, total, "", selection.total_over),
        outcome("Under", row.total_under_odds, total, "", selection.total_under)
      ].filter(Boolean), row.deeplinks?.event);
    }
    const groups = new Map();
    for (const row of relevantProps) {
      const key = markets[sport][row.prop_type], name = names.get(row.player_id), point = number(row.line_value);
      if (!name || point === null || !fresh(row.updated_at)) continue;
      const over = outcome("Over", row.market.over_odds, point, name, row.deeplinks?.selections?.over);
      const under = outcome("Under", row.market.under_odds, point, name, row.deeplinks?.selections?.under);
      if (!over || !under) continue;
      const group = JSON.stringify([row.vendor, key, row.player_id]);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({ row, key, outcomes: [over, under], balance: Math.abs(1 / over.price - 1 / under.price) });
    }
    for (const lines of groups.values()) {
      lines.sort((a, b) => a.balance - b.balance || a.outcomes[0].point - b.outcomes[0].point);
      lines.forEach((entry, index) => add(entry.row.vendor, index ? `${entry.key}_alternate` : entry.key,
        entry.row.updated_at, entry.outcomes, entry.row.deeplinks?.event));
    }
    const bookmakers = [...books.values()];
    const expiries = bookmakers.flatMap(book => book.markets.map(market => Date.parse(market.last_update) + maxAge));
    if (!live) expiries.push(Date.parse(event.commence_time));
    return { ...event, bookmakers, ...(expiries.length && bookmakers.length
      ? { oddsExpiresAt: new Date(Math.min(...expiries)).toISOString() } : {}) };
  }

  return {
    events,
    eventOdds
  };
}
import { createBallDontLieLimiter } from "./balldontlie-limit.mjs";

