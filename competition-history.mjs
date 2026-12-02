import { competitionEvidenceKey } from "./best-parlay.mjs";

const nameKey = name => typeof name === "string" ? name.trim().toLowerCase().replace(/\s+/g, " ") : "";
const validId = id => typeof id === "string" && /^\d+$/.test(id);
const dayMs = 24 * 60 * 60_000;

// Keep missing statistics missing: an absent entry is not a zero.
export function normalizeCompetitionBoxScore(summary, sport, date) {
  const teams = summary?.boxscore?.players;
  if (!Array.isArray(teams)) return null;
  const football = sport.startsWith("americanfootball_");
  return {
    date,
    teams: teams.map(team => {
      const players = new Map();
      for (const group of team.statistics || []) {
        const labels = group.labels || group.names || [];
        for (const row of group.athletes || []) {
          const athlete = row.athlete;
          if (!athlete?.id || !athlete.displayName || row.didNotPlay === true) continue;
          const id = String(athlete.id);
          if (!players.has(id)) players.set(id, {
            id, name: athlete.displayName, position: athlete.position?.abbreviation || "", stats: []
          });
          const player = players.get(id);
          for (const [index, value] of (row.stats || []).entries()) {
            if (!labels[index]) continue;
            const label = football && group.name ? `${group.name} ${labels[index]}` : labels[index];
            player.stats.push({ label, value });
          }
        }
      }
      return { id: String(team.team?.id || ""), name: team.team?.displayName || "", players: [...players.values()] };
    })
  };
}

// Pregame basketball uses roster identities only; current participation remains unverified.
export async function loadCompetitionEvidence({ sport, league, event, players, now, fetchJson }) {
  const result = new Map();
  const start = Date.parse(event?.commence_time);
  const pregame = start > now;
  if (!league || !event?.id || !Number.isFinite(start) || !Number.isFinite(now) ||
      (pregame && (!["basketball_nba", "basketball_wnba"].includes(sport) || start - now > 7 * dayMs)) ||
      (!pregame && now - start > 6 * 60 * 60_000) || !Array.isArray(players)) return result;
  const base = `https://site.api.espn.com/apis/site/v2/sports/${league}`;
  const days = new Set([new Date(start).toISOString().slice(0, 10),
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(start)]);
  const fixtures = new Map();
  for (const day of days) {
    const body = await fetchJson(`${base}/scoreboard?dates=${day.replace(/-/g, "")}`, "live");
    for (const item of body?.events || []) {
      const teams = item.competitions?.[0]?.competitors || [];
      const home = teams.find(team => team.homeAway === "home");
      const away = teams.find(team => team.homeAway === "away");
      if (validId(String(item.id || "")) && nameKey(home?.team?.displayName) === nameKey(event.home_team) &&
          nameKey(away?.team?.displayName) === nameKey(event.away_team) &&
          Math.abs(Date.parse(item.date) - start) <= 5 * 60_000) fixtures.set(String(item.id), item);
    }
  }
  if (fixtures.size !== 1) return result;
  const fixture = [...fixtures.values()][0];
  const summary = await fetchJson(`${base}/summary?event=${fixture.id}`, "live");
  if (summary?.header?.competitions?.[0]?.status?.type?.state !== (pregame ? "pre" : "in")) return result;
  const competitors = fixture.competitions?.[0]?.competitors || [];
  if (competitors.length !== 2 || competitors.some(team => !validId(String(team.team?.id || "")))) return result;
  const currentTeams = await Promise.all(competitors.map(async team => {
    if (pregame) {
      const roster = await fetchJson(`${base}/teams/${team.team.id}/roster`, "live");
      if (!Array.isArray(roster?.athletes)) return { id: String(team.team.id), name: team.team.displayName, players: [] };
      return { id: String(team.team.id), name: team.team.displayName,
        players: roster.athletes.filter(player => validId(String(player?.id || "")) && player.displayName)
          .map(player => ({ id: String(player.id), name: player.displayName, position: player.position?.abbreviation || "" })) };
    }
    const box = (summary.boxscore?.players || []).find(item => String(item.team?.id) === String(team.team.id));
    const found = new Map();
    for (const group of box?.statistics || []) {
      for (const row of group.athletes || []) {
        if (!row.athlete?.id || !row.athlete.displayName) continue;
        const id = String(row.athlete.id);
        const available = row.active === true && row.didNotPlay === false && row.ejected !== true;
        const previous = found.get(id);
        found.set(id, {
          id, name: row.athlete.displayName, position: row.athlete.position?.abbreviation || "",
          available: previous ? previous.available && available : available
        });
      }
    }
    return { id: String(team.team.id), name: team.team.displayName, players: [...found.values()] };
  }));
  const currentPlayers = currentTeams.flatMap(team => team.players);
  const requests = [];
  for (const name of new Set(players)) {
    const matches = currentPlayers.filter(player => nameKey(player.name) === nameKey(name));
    if (matches.length !== 1 || (!pregame && !matches[0].available)) continue;
    const team = currentTeams.find(item => item.players.includes(matches[0]));
    requests.push({ name, athlete: matches[0], team });
  }
  const teams = new Map();
  for (const team of new Set(requests.map(item => item.team))) {
    const schedule = await fetchJson(`${base}/teams/${team.id}/schedule`, "history");
    if (!Array.isArray(schedule?.events)) continue;
    const cutoff = new Date(Math.min(now, start) - dayMs).toISOString().slice(0, 10);
    const previous = schedule.events.filter(item => typeof item.date === "string" && item.date.slice(0, 10) <= cutoff)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 6);
    if (previous.length !== 6 || new Set(previous.map(item => item.id)).size !== 6 ||
        previous.some(item => !validId(String(item.id || "")) ||
          item.competitions?.[0]?.status?.type?.completed !== true ||
          !(item.competitions?.[0]?.competitors || []).some(competitor => String(competitor.team?.id) === team.id))) continue;
    const games = await Promise.all(previous.map(async item => {
      const history = await fetchJson(`${base}/summary?event=${item.id}`, "history");
      if (history?.header?.competitions?.[0]?.status?.type?.completed !== true) return null;
      const game = normalizeCompetitionBoxScore(history, sport, item.date);
      return game?.teams.some(entry => entry.id === team.id) ? game : null;
    }));
    if (games.every(Boolean)) teams.set(team.id, games);
  }
  for (const { name, athlete, team } of requests) {
    const games = teams.get(team.id);
    if (!games) continue;
    result.set(competitionEvidenceKey(sport, event.id, name), {
      status: "risk", athleteId: athlete.id, teamId: team.id, scheduleComplete: true,
      currentGame: { eventId: event.id, verifiedAt: new Date(now).toISOString(), ...(pregame ? { phase: "pre" } : {}), teams: currentTeams },
      games
    });
  }
  return result;
}
