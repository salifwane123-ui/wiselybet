const fields = {
  basketball_nba: [["Points", "Points"], ["Rebounds", "Rebounds"], ["Assists", "Assists"], ["Minutes", "Minutes"]],
  basketball_wnba: [["Points", "Points"], ["Rebounds", "Rebounds"], ["Assists", "Assists"], ["Minutes", "Minutes"]],
  icehockey_nhl: [["Points", "Points"], ["Goals", "Goals"], ["Assists", "Assists"], ["ShotsOnGoal", "Shots on goal"], ["GoaltendingSaves", "Saves"]],
  baseball_mlb: [["Hits", "Hits"], ["Runs", "Runs"], ["RunsBattedIn", "RBIs"], ["PitchingStrikeouts", "Pitching strikeouts"]],
  americanfootball_nfl: [["PassingYards", "Passing yards"], ["RushingYards", "Rushing yards"], ["ReceivingYards", "Receiving yards"]],
  americanfootball_ncaaf: [["PassingYards", "Passing yards"], ["RushingYards", "Rushing yards"], ["ReceivingYards", "Receiving yards"]]
};
const soccerFields = [["Goals", "Goals"], ["Assists", "Assists"], ["Shots", "Shots"], ["ShotsOnGoal", "Shots on goal"], ["Minutes", "Minutes"]];

const nameKey = value => typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase() : "";

// Display-only: this helper must not be used by the parlay selection algorithm.
export async function loadSportsDataIOContext({ sport, leg, client }) {
  const statFields = fields[sport] || (typeof sport === "string" && sport.startsWith("soccer_") ? soccerFields : null);
  const home = nameKey(leg?.home), away = nameKey(leg?.away), player = nameKey(leg?.player);
  const start = Date.parse(leg?.start || "");
  if (!statFields || leg?.live !== true || !home || !away || home === away || !player || !Number.isFinite(start)) {
    throw new Error("A supported live player pick with a complete matchup is required.");
  }
  const events = await client.request(`sports/${sport}/events/`);
  if (!Array.isArray(events)) throw new Error("SportsDataIO returned an invalid event list.");
  const matches = events.filter(event => nameKey(event.home_team) === home && nameKey(event.away_team) === away &&
    Number.isFinite(Date.parse(event.commence_time)) && Math.abs(Date.parse(event.commence_time) - start) <= 30 * 60_000);
  if (matches.length !== 1) throw new Error("SportsDataIO game could not be matched uniquely.");
  const box = await client.boxScore(sport, matches[0].id);
  if (!Number.isFinite(box?.fetchedAt) || !Array.isArray(box.data?.PlayerGames)) {
    throw new Error("SportsDataIO returned an invalid player box score.");
  }
  const players = box.data.PlayerGames.filter(item => nameKey(item?.Name) === player);
  if (players.length !== 1 || !Number.isSafeInteger(players[0].PlayerID) || players[0].PlayerID <= 0) {
    throw new Error("SportsDataIO player could not be matched uniquely.");
  }
  const stats = statFields.flatMap(([key, label]) => {
    const value = players[0][key];
    return typeof value === "number" && Number.isFinite(value) ? [{ label, value }] : [];
  });
  if (!stats.length) throw new Error("SportsDataIO has no usable player statistics for this game.");
  return { source: "SportsDataIO", fetchedAt: new Date(box.fetchedAt).toISOString(), stats };
}
