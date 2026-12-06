import playerSearch from "./player-search.js";

const leagues = { basketball_nba: "NBA", americanfootball_nfl: "NFL" };
const fields = {
  basketball_nba: {
    points: "pts", rebounds: "reb", assists: "ast", threePointersMade: "fg3m",
    blocks: "blk", steals: "stl", turnovers: "turnover"
  },
  americanfootball_nfl: {
    passing_yards: "passing_yards", passing_touchdowns: "passing_touchdowns",
    passing_completions: "passing_completions", passing_attempts: "passing_attempts",
    passing_interceptions: "passing_interceptions", rushing_yards: "rushing_yards",
    rushing_touchdowns: "rushing_touchdowns", rushing_attempts: "rushing_attempts",
    receiving_receptions: "receptions", receiving_yards: "receiving_yards",
    receiving_touchdowns: "receiving_touchdowns"
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const nameKey = name => playerSearch.prepare(name).compact;
const teamName = team => team?.names?.long || team?.names?.medium || "";

export function createSportsGameOddsPerformance({ client, verifySeason, now = Date.now } = {}) {
  return async function read({ sport, player, home, away, start }) {
    const league = leagues[sport];
    if (!league) throw fail(400, "Player performance is available for NBA and NFL only.");
    if (![player, home, away].every(value => typeof value === "string" && value.trim().length > 1 && value.length <= 100) ||
        !nameKey(home) || !nameKey(away) || nameKey(home) === nameKey(away) ||
        typeof start !== "string" || !Number.isFinite(Date.parse(start)) ||
        Date.parse(start) < now() - 400 * 86400_000 || Date.parse(start) > now() + 45 * 86400_000) {
      throw fail(400, "Provide a valid player and game.");
    }
    const cacheKey = JSON.stringify([sport, player, home, away, start]);
    return client.cached(`performance:${cacheKey}`, 24 * 60 * 60_000, async () => {
      const startMs = Date.parse(start);
      const eventKey = JSON.stringify([sport, home, away, start]);
      const eventRows = await client.cached(`performance-event:${eventKey}`, 30 * 60_000, () =>
        client.pages("events", {
          leagueID: league, startsAfter: new Date(startMs - 6 * 60 * 60_000).toISOString(),
          startsBefore: new Date(startMs + 6 * 60 * 60_000).toISOString()
        }).then(rows => rows.map(({ leagueID, status, teams, players }) => ({ leagueID, status, teams, players }))));
      const events = eventRows.filter(event => event.leagueID === league &&
        nameKey(teamName(event.teams?.home)) === nameKey(home) &&
        nameKey(teamName(event.teams?.away)) === nameKey(away) &&
        Math.abs(Date.parse(event.status?.startsAt) - startMs) <= 6 * 60 * 60_000);
      if (events.length !== 1) throw fail(503, "The game could not be matched uniquely to the statistics provider.");
      const upcoming = events[0];
      const teams = new Set([upcoming.teams?.home?.teamID, upcoming.teams?.away?.teamID]);
      const matches = Object.values(upcoming.players || {}).filter(item =>
        typeof item.playerID === "string" && nameKey(item.name || "") === nameKey(player) && teams.has(item.teamID));
      if (matches.length !== 1) throw fail(503, "The player and team could not be matched uniquely to the statistics provider.");
      const match = matches[0];
      const nextOpponent = match.teamID === upcoming.teams.home.teamID ? away : home;
      const date = new Date(startMs);
      const year = date.getUTCFullYear() - (date.getUTCMonth() < (sport === "basketball_nba" ? 6 : 3) ? 1 : 0);
      const seasonStart = `${year}-${sport === "basketball_nba" ? "10-01" : "09-01"}T00:00:00Z`;
      const history = await client.pages("events", {
        leagueID: league, playerID: match.playerID, finalized: true,
        startsAfter: seasonStart, startsBefore: new Date(startMs).toISOString()
      });
      const candidates = history.filter(event => {
        const stats = event.results?.game?.[match.playerID];
        return event.leagueID === league && event.status?.finalized === true &&
          Number.isFinite(Date.parse(event.status?.startsAt)) && Date.parse(event.status.startsAt) < startMs &&
          stats && typeof stats === "object" &&
          (stats.played === 1 || Object.values(stats).some(value => typeof value === "number" && value !== 0));
      }).sort((a, b) => Date.parse(b.status.startsAt) - Date.parse(a.status.startsAt));
      const selected = [], seen = new Set();
      for (let offset = 0; offset < candidates.length && selected.length < 10; offset += 10) {
        const batch = candidates.slice(offset, offset + 10);
        const eligible = await Promise.all(batch.map(event => verifySeason(sport, event, year)));
        for (const [index, event] of batch.entries()) {
          if (!eligible[index] || seen.has(event.eventID)) continue;
          seen.add(event.eventID);
          selected.push(event);
          if (selected.length === 10) break;
        }
      }
      const games = selected.map(event => {
        const teamId = event.players?.[match.playerID]?.teamID;
        const gameHome = event.teams?.home, gameAway = event.teams?.away;
        const isHome = teamId && teamId === gameHome?.teamID ? true : teamId && teamId === gameAway?.teamID ? false : null;
        const opponent = isHome === true ? gameAway : isHome === false ? gameHome : null;
        const own = isHome === true ? gameHome : isHome === false ? gameAway : null;
        const source = event.results.game[match.playerID];
        return {
          date: event.status.startsAt, home: isHome,
          opponent: teamName(opponent) ? { name: teamName(opponent), abbreviation: opponent.names?.short || "" } : null,
          isNextOpponent: Boolean(teamName(opponent) && nameKey(teamName(opponent)) === nameKey(nextOpponent)),
          score: own && opponent && Number.isFinite(own.score) && Number.isFinite(opponent.score)
            ? [own.score, opponent.score] : null,
          stats: Object.fromEntries(Object.entries(fields[sport]).filter(([key]) =>
            typeof source[key] === "number" && Number.isFinite(source[key])).map(([key, target]) => [target, source[key]]))
        };
      });
      return { games, checkedAt: new Date(now()).toISOString(), scope: `current ${league} season` };
    });
  };
}
