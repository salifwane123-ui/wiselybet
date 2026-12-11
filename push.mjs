import webpush from "web-push";
import { breakDataKey, breakUntil, getSubscription, getUserData, listPushUsers, parlayAlertDataKey, parlayAlertTicketsKey, pushDataKey, updateUserData } from "./auth.mjs";
import soccerSupport from "./soccer.js";
import tennisSupport from "./tennis.js";
import footballSupport from "./football.js";
import parlayAlerts from "./parlay-alerts.js";

const publicKey = (process.env.VAPID_PUBLIC || "").replace(/\s+/g, "");
const privateKey = (process.env.VAPID_PRIVATE || "").replace(/\s+/g, "");
let enabled = false;
if (publicKey && privateKey) {
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:salifwane1996@hotmail.com", publicKey, privateKey);
    enabled = true;
  } catch (caught) {
    // A bad key must not take the whole site down.
    console.error(`Phone alerts disabled: VAPID keys are invalid (public ${publicKey.length} chars, private ${privateKey.length} chars; expected 87 and 43). ${caught.message}`);
  }
} else {
  console.log("Phone alerts are off: set VAPID_PUBLIC and VAPID_PRIVATE to turn them on.");
}
export const pushEnabled = enabled;
export const vapidPublicKey = publicKey;

const allowedHosts = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
function validSubscription(sub) {
  try {
    const url = new URL(sub?.endpoint);
    return url.protocol === "https:" && allowedHosts.some(rule => rule.test(url.hostname)) &&
      typeof sub.keys?.p256dh === "string" && typeof sub.keys?.auth === "string" &&
      sub.endpoint.length < 600;
  } catch { return false; }
}

async function readList(userKey) {
  const list = JSON.parse((await getUserData(userKey))[pushDataKey] || "[]");
  if (!Array.isArray(list)) throw new Error("Saved phone subscriptions are invalid.");
  return list;
}
function writeList(userKey, list) {
  return updateUserData(userKey, { data: { [pushDataKey]: list.length ? JSON.stringify(list) : null } }, true);
}

export async function addSubscription(userKey, body) {
  if (!pushEnabled) throw Object.assign(new Error("Phone alerts are not set up on this server."), { status: 503 });
  const sub = body?.subscription;
  if (!validSubscription(sub)) throw Object.assign(new Error("Invalid subscription."), { status: 400 });
  const tz = typeof body.tz === "string" && /^[\w/+-]{1,60}$/.test(body.tz) ? body.tz : "UTC";
  const list = (await readList(userKey)).filter(item => item.endpoint !== sub.endpoint);
  list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, tz });
  await writeList(userKey, list.slice(-5));
}

export async function removeSubscription(userKey, endpoint) {
  await writeList(userKey, (await readList(userKey)).filter(item => item.endpoint !== endpoint));
}

async function deliver(userKey, list, payload) {
  const alive = [];
  let sent = 0;
  for (const sub of list) {
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 600, urgency: "high" });
      alive.push(sub);
      sent++;
    } catch (caught) {
      console.error("Push delivery failed:", caught.statusCode || caught.code || "unknown", caught.message);
      if (caught.statusCode !== 404 && caught.statusCode !== 410) alive.push(sub);
    }
  }
  if (alive.length !== list.length) await writeList(userKey, alive);
  return sent;
}

export async function sendTest(userKey) {
  if (!pushEnabled) throw Object.assign(new Error("Phone alerts are not set up on this server."), { status: 503 });
  const list = await readList(userKey);
  if (!list.length) throw Object.assign(new Error("This phone isn't subscribed yet."), { status: 400 });
  const sent = await deliver(userKey, list, { title: "WiselyBet", body: "Phone alerts are on. You'll get live updates here.", tag: "wb-test" });
  if (!sent) throw Object.assign(new Error("The push service did not accept the test alert. Check the server logs and enable phone alerts again."), { status: 502 });
  return { sent };
}

// ---- Background checker -------------------------------------------------

const pitcherStats = new Set(["PK", "PHA", "PER", "POUT"]);
const normalize = name => String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
const isFootball = sport => sport === "americanfootball_nfl" || sport === "americanfootball_ncaaf";
const statNames = {
  PTS: "points", REB: "rebounds", AST: "assists", G: "goals", A: "assists", SOG: "shots on goal", BLK: "blocks", SAV: "saves",
  H: "hits", HR: "home runs", RBI: "RBIs", R: "runs", BB: "walks", HRR: "hits + runs + RBIs", PK: "strikeouts", PHA: "hits allowed",
  PER: "earned runs", POUT: "outs", PYD: "passing yards", PTD: "passing TDs", PCMP: "completions", PATT: "attempts", PINT: "interceptions",
  RYD: "rushing yards", RTD: "rushing TDs", RATT: "carries", REC: "receptions", RECYD: "receiving yards", RECTD: "receiving TDs", TD: "touchdowns scored",
  ML: "moneyline", BTTS: "both teams to score",
  PRYD: "passing + rushing yards", RRYD: "rushing + receiving yards", GPTS: "game total points", TPTS: "team total points",
  GGL: "game total goals", TGL: "team total goals", GRUN: "game total runs", TRUN: "team total runs"
};
Object.assign(statNames, { SH: "shots", SOT: "shots on target" });
// Score picks follow the game or team score instead of a player's box score.
const scoreTrackerStats = { GPTS: "game", TPTS: "team", GGL: "game", TGL: "team", GRUN: "game", TRUN: "team" };
function scoreCurrent(tracker, scope, game) {
  const scores = {};
  for (const team of game.teams || []) scores[team.homeAway] = Number.parseInt(team.score, 10) || 0;
  if (scope === "game") return (scores.home || 0) + (scores.away || 0);
  return scores[normalize(tracker.name) === normalize(tracker.away) ? "away" : "home"] || 0;
}
function moneylineScore(tracker, game) {
  const teams = Array.isArray(game?.teams) ? game.teams : [];
  const home = teams.find(team => team.homeAway === "home");
  const away = teams.find(team => team.homeAway === "away");
  if (!home || !away || home.scoreConfirmed === false || away.scoreConfirmed === false) return null;
  const homeScore = typeof home.score === "number" || typeof home.score === "string" && home.score.trim()
    ? Number(home.score) : NaN;
  const awayScore = typeof away.score === "number" || typeof away.score === "string" && away.score.trim()
    ? Number(away.score) : NaN;
  if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) return null;
  const homeName = normalize(tracker.home), awayName = normalize(tracker.away);
  const selectedHome = normalize(tracker.name) === homeName;
  const selectedAway = normalize(tracker.name) === awayName;
  if (!homeName || !awayName || selectedHome === selectedAway) return null;
  const selectedScore = selectedHome ? homeScore : awayScore;
  const opponentScore = selectedHome ? awayScore : homeScore;
  return { current: selectedScore > opponentScore ? 1 : 0, tied: selectedScore === opponentScore };
}

function findAthlete(game, name) {
  const wanted = normalize(name);
  for (const team of game.teams || []) {
    const athlete = (team.players || []).find(candidate => normalize(candidate.name) === wanted);
    if (athlete) return athlete;
  }
  return null;
}

// Mirrors the stat derivation of the in-page tracker.
function deriveStats(sport, stat, athlete) {
  const stats = {};
  for (const item of athlete?.stats || []) stats[item.label] = item.value;
  const number = key => Number.parseInt(stats[key], 10) || 0;
  if (sport === "baseball_mlb") {
    const role = pitcherStats.has(stat) ? "Pitching " : "Batting ";
    for (const key of Object.keys(stats)) if (key.startsWith(role)) stats[key.slice(role.length)] = stats[key];
    const ip = Number.parseFloat(stats.IP) || 0;
    stats.HRR = String(number("H") + number("R") + number("RBI"));
    stats.PK = stats.K; stats.PHA = stats.H; stats.PER = stats.ER;
    stats.POUT = String(Math.floor(ip) * 3 + Math.round((ip % 1) * 10));
  } else if (isFootball(sport)) {
    stats.PYD = stats["passing YDS"]; stats.PTD = stats["passing TD"]; stats.PINT = stats["passing INT"];
    stats.PCMP = String(number("passing C/ATT"));
    stats.PATT = String(Number.parseInt(String(stats["passing C/ATT"] || "").split("/")[1], 10) || 0);
    stats.RYD = stats["rushing YDS"]; stats.RTD = stats["rushing TD"]; stats.RATT = stats["rushing CAR"];
    stats.REC = stats["receiving REC"]; stats.RECYD = stats["receiving YDS"]; stats.RECTD = stats["receiving TD"];
    stats.PRYD = String(number("passing YDS") + number("rushing YDS"));
    stats.RRYD = String(number("rushing YDS") + number("receiving YDS"));
    stats.TD = String(footballSupport.touchdowns(stats));
  } else if (sport === "icehockey_nhl") {
    stats.PTS = String(number("G") + number("A"));
    stats.SOG = stats.S; stats.SAV = stats.SV; stats.BLK = stats.BS;
  }
  return stats;
}

const states = new Map();
let running = false;
let parlayRunning = false;
const intervalMs = 30_000;

function localDate(value, tz) {
  try { return new Date(value).toLocaleDateString("en-CA", { timeZone: tz }); }
  catch { return new Date(value).toISOString().slice(0, 10); }
}

const trackerWindowAfterMs = 7 * 3_600_000;
function inWindow(entry) {
  const start = Date.parse(entry.date);
  if (!Number.isFinite(start)) return false;
  const now = Date.now();
  return now >= start - 20 * 60_000 && now <= start + trackerWindowAfterMs;
}

// A pick's game is checked only inside its window, so once that has passed its state is never needed again.
// Every new or re-lined pick gets a new key, so without this the old states would pile up.
export function forgetFinishedPicks(userState, now = Date.now()) {
  for (const [id, state] of userState) if (id.startsWith("t:") && state.until < now) userState.delete(id);
}

function injuryText(name, injury) {
  return `${name} injury report: ${injury.status}${injury.detail ? ` — ${injury.detail}` : ""}`;
}

// Alerts for one tracked pick from the latest box score, plus the state to compare against next time.
// Over and Under share the stored threshold (target = floor(line) + 1, so the line is target − 0.5):
// an Over hits once the stat reaches the target; an Under busts there and wins if the game ends below it.
// Picks saved before Unders existed have no side and are Overs.
export function trackerAlerts(tracker, previous, game, allowed = () => true) {
  const messages = [];
  if (tracker.stat === "BTTS") {
    const current = game.state === "pre" ? 0 : soccerSupport.bothTeamsScored(game);
    if (current === null) return { next: previous || { current: 0, done: false, outcome: "live" }, messages };
    const done = game.state === "post";
    const won = Boolean(current) !== (tracker.side === "under");
    const outcome = done ? won ? "won" : "lost" : "live";
    if (previous && !previous.done && done && allowed("score")) {
      messages.push({ title: won ? "✅ Final — pick hit" : "❌ Final — pick missed",
        body: `Both teams to score: ${tracker.side === "under" ? "No" : "Yes"}. Check your sportsbook for settlement.`,
        tag: `final-${tracker.key}` });
    }
    return { next: { current, done, outcome }, messages };
  }
  if (tracker.stat === "ML") {
    const score = game.state === "pre" ? { current: 0, tied: false } : moneylineScore(tracker, game);
    if (!score) return { next: previous || { current: 0, done: false, outcome: "live" }, messages };
    const done = game.state === "post";
    const outcome = done ? score.tied ? "void" : score.current ? "won" : "lost" : "live";
    const next = { ...score, done, outcome };
    if (previous && !previous.done && done && allowed("score")) {
      const hit = outcome === "won", voided = outcome === "void";
      messages.push({
        title: voided ? "↩️ Final — moneyline no action" : hit ? "✅ Final — moneyline hit" : "❌ Final — moneyline missed",
        body: voided ? `${tracker.name}: the game finished tied. Check your sportsbook's moneyline rules.`
          : `${tracker.name}: ${hit ? "won" : "lost"} the game. Check your sportsbook for settlement.`,
        tag: `final-${tracker.key}`
      });
    }
    return { next, messages };
  }
  if (tennisSupport.isTennis(tracker.sport)) {
    const pending = previous || { current: 0, done: false, outcome: "live" };
    if (!game.tennis?.complete || game.tennis.review) return { next: pending, messages };
    let current;
    if (tracker.stat === "TWIN") {
      const player = (game.teams || []).find(team => tennisSupport.nameKey(team.name) === tennisSupport.nameKey(tracker.name));
      if (!player) return { next: pending, messages };
      current = player.winner ? 1 : 0;
    } else if (tracker.stat === "TGAMES" && game.tennis.scoresKnown) {
      current = game.teams.reduce((sum, team) => sum + team.score, 0);
    } else return { next: pending, messages };
    const won = tracker.side === "under" ? current < Number(tracker.target) : current >= Number(tracker.target);
    const next = { current, done: true, outcome: won ? "won" : "lost" };
    if (previous && !previous.done && allowed("score")) {
      messages.push({ title: won ? "✅ Final — pick hit" : "❌ Final — pick missed",
        body: tracker.stat === "TWIN" ? `${tracker.name}: ${won ? "match won" : "match lost"}.`
          : `Match finished with ${current} games. Check your sportsbook for settlement.`,
        tag: `final-${tracker.key}` });
    }
    return { next, messages };
  }
  const soccer = soccerSupport.isSoccer(tracker.sport);
  const scoreScope = scoreTrackerStats[tracker.stat];
  const athlete = scoreScope ? null : findAthlete(game, tracker.name);
  const stats = deriveStats(tracker.sport, tracker.stat, athlete);
  if (scoreScope) stats[tracker.stat] = String(scoreCurrent(tracker, scoreScope, game));
  if (soccer && !scoreScope && (!athlete || stats[tracker.stat] === undefined || Number(game.period) > 2)) {
    return { next: previous || { current: 0, done: false }, messages };
  }
  const current = Number.parseInt(stats[tracker.stat], 10) || 0;
  const target = Number(tracker.target);
  const label = statNames[tracker.stat] || tracker.stat;
  const under = tracker.side === "under";
  const line = target - 0.5;
  const hockeyLike = tracker.sport !== "basketball_nba" && tracker.sport !== "basketball_wnba";
  const fouls = hockeyLike ? 0 : Number.parseInt(stats.PF, 10) || 0;
  const onCourt = athlete ? (hockeyLike || Boolean(athlete.onCourt)) : true;
  const injuryEntry = (game.injuries || []).find(item => normalize(item.name) === normalize(tracker.name));
  const injury = injuryEntry ? { status: injuryEntry.status, detail: injuryEntry.detail } : null;
  const injuryKey = injury ? `${injury.status}|${injury.detail}` : "";
  // A fouled-out player can't add to his line, so his Under is already safe.
  const lockedNow = under && fouls >= 6 && current < target;
  const next = { current, fouls, onCourt, injuryKey, hit: previous?.hit || false, close: previous?.close || false, done: false };
  if (soccer) {
    next.yellowCards = Number.parseInt(stats.YC, 10) || 0;
    next.redCards = Number.parseInt(stats.RC, 10) || 0;
    if (previous && allowed("foul") && (next.yellowCards > (previous.yellowCards || 0) || next.redCards > (previous.redCards || 0))) {
      messages.push({ title: "Card update", body: `${tracker.name}: ${next.yellowCards} yellow, ${next.redCards} red cards.`, tag: `card-${tracker.key}` });
    }
  }
  if (under) next.locked = previous?.locked || false;
  if (previous) {
    if (current >= target && !next.hit) {
      if (allowed("score")) {
        messages.push(under
          ? { title: "❌ Under busted", body: `${tracker.name} went over ${line} ${label} (${current}).`, tag: `hit-${tracker.key}` }
          : { title: "🎉 Target hit", body: `${tracker.name} reached ${target} ${label}!`, tag: `hit-${tracker.key}` });
      }
    } else if (current < target && !next.close && game.state === "in" && current > previous.current && target - current <= Math.max(1, Math.round(target * 0.1))) {
      next.close = true;
      if (allowed("score")) {
        const spare = target - 1 - current;
        messages.push(under
          ? { title: "⚠️ Close to the line", body: `${tracker.name} has ${current} ${label} — ${spare ? `${spare} to spare` : "nothing to spare"} on Under ${line}.`, tag: `close-${tracker.key}` }
          : { title: "🔥 Close to target", body: `${tracker.name} has ${current}/${target} ${label}.`, tag: `close-${tracker.key}` });
      }
    }
    if (previous.current < target) {
      if (!soccer && game.state === "in" && athlete && onCourt !== previous.onCourt && allowed("court")) {
        messages.push({ title: "Court update", body: onCourt ? `${tracker.name} is on the court.` : `${tracker.name} went to the bench.`, tag: `court-${tracker.key}` });
      }
      if (fouls > previous.fouls && allowed("foul")) messages.push({ title: "Foul", body: `${tracker.name} committed a foul (${fouls} PF).`, tag: `foul-${tracker.key}` });
      if (injury && injuryKey !== previous.injuryKey && allowed("injury")) messages.push({ title: "Injury report", body: injuryText(tracker.name, injury), tag: `inj-${tracker.key}` });
    }
    if (lockedNow && !next.locked && game.state === "in" && allowed("score")) {
      messages.push({ title: "✅ Under locked", body: `${tracker.name} fouled out with ${current} ${label} — Under ${line} is safe.`, tag: `lock-${tracker.key}` });
    }
  }
  next.hit = next.hit || current >= target;
  const voided = game.state === "post" && !scoreScope && (((under || tracker.stat === "TD") && !athlete) || (soccer && !athlete?.appeared));
  const finished = game.state === "post" || fouls >= 6;
  next.outcome = voided ? "void" : under
    ? current >= target ? "lost" : finished ? "won" : "live"
    : current >= target ? "won" : finished ? "lost" : "live";
  if (under) next.locked = next.locked || lockedNow;
  if (game.state === "post" && previous) {
    next.done = true;
    if (allowed("score")) {
      if (!scoreScope && (((under || tracker.stat === "TD") && !athlete) || (soccer && !athlete.appeared))) {
        // Sportsbooks refund props on players who don't play.
        messages.push({ title: "↩️ Final — no action", body: soccer
          ? `${tracker.name} didn't play. Check your sportsbook's void rules for this pick.`
          : tracker.stat === "TD" ? `${tracker.name} did not appear in the box score. Check your sportsbook's Anytime Touchdown participation/void rules.`
          : `${tracker.name} didn't play, so Under ${line} ${label} is void.`, tag: `final-${tracker.key}` });
      } else {
        const hit = under ? current < target : current >= target;
        messages.push({
          title: hit ? "✅ Final — pick hit" : "❌ Final — pick missed",
          body: under ? `${tracker.name} finished with ${current} ${label} (Under ${line}).` : `${tracker.name} finished with ${current} ${label} (target ${target}).`,
          tag: `final-${tracker.key}`
        });
      }
    }
  }
  return { next, messages };
}

// Administrative display uses the same outcome rules but refuses to settle incomplete box scores.
export function trackerDisplayStatus(tracker, game) {
  const unavailable = { state: "unknown", outcome: "unknown", current: null };
  if (!["pre", "in", "post"].includes(game?.state)) return unavailable;
  const state = { pre: "upcoming", in: "live", post: "final" }[game.state];
  if (game.state === "pre") return { state, outcome: "pending", current: null };
  const target = Number(tracker.target);
  if (!Number.isSafeInteger(target) || target < 1 || ![undefined, "over", "under"].includes(tracker.side)) {
    return { state, outcome: "unknown", current: null };
  }
  if (tennisSupport.isTennis(tracker.sport)) {
    if (game.state !== "post" || !game.tennis?.complete || game.tennis.review ||
        (tracker.stat === "TGAMES" && !game.tennis.scoresKnown) ||
        !["TGAMES", "TWIN"].includes(tracker.stat)) return { state, outcome: "unknown", current: null };
    if (!Array.isArray(game.teams) || game.teams.length !== 2 ||
        (tracker.stat === "TGAMES" && game.teams.some(team => team.score == null || !Number.isFinite(Number(team.score)))) ||
        (tracker.stat === "TWIN" && !game.teams.some(team => tennisSupport.nameKey(team.name) === tennisSupport.nameKey(tracker.name) && typeof team.winner === "boolean"))) {
      return { state, outcome: "unknown", current: null };
    }
    const result = trackerAlerts(tracker, null, game).next;
    return result.done ? { state, outcome: result.outcome, current: result.current } : { state, outcome: "unknown", current: null };
  }
  if (tracker.stat === "BTTS") {
    if (soccerSupport.bothTeamsScored(game) === null) return { state, outcome: "unknown", current: null };
    const result = trackerAlerts(tracker, null, game).next;
    return { state, outcome: result.outcome, current: result.current };
  }
  if (tracker.stat === "ML") {
    if (!moneylineScore(tracker, game)) return { state, outcome: "unknown", current: null };
    const result = trackerAlerts(tracker, null, game).next;
    return { state, outcome: result.outcome, current: result.current };
  }
  const scope = scoreTrackerStats[tracker.stat];
  if (!scope && !Object.hasOwn(statNames, tracker.stat)) return { state, outcome: "unknown", current: null };
  if (scope) {
    const teams = game.teams || [];
    const home = teams.find(team => team.homeAway === "home"), away = teams.find(team => team.homeAway === "away");
    if (!home || !away || [home.score, away.score].some(score => score === "" || score == null || !Number.isFinite(Number(score))) ||
        (scope === "team" && ![tracker.home, tracker.away].some(team => normalize(team) && normalize(team) === normalize(tracker.name)))) {
      return { state, outcome: "unknown", current: null };
    }
  } else {
    const athlete = findAthlete(game, tracker.name);
    if (!athlete) return { state, outcome: "unknown", current: null };
    if (soccerSupport.isSoccer(tracker.sport) && (Number(game.period) > 2 || (game.state === "post" && athlete.appeared !== true))) {
      return { state, outcome: "unknown", current: null };
    }
    const raw = Object.fromEntries((athlete.stats || []).map(item => [item.label, item.value]));
    const required = tracker.sport === "icehockey_nhl" && tracker.stat === "PTS" ? ["G", "A"]
      : tracker.sport === "baseball_mlb" && tracker.stat === "HRR" ? ["Batting H", "Batting R", "Batting RBI"]
      : tracker.sport === "baseball_mlb" && tracker.stat === "POUT" ? ["Pitching IP"]
      : isFootball(tracker.sport) && tracker.stat === "PRYD" ? ["passing YDS", "rushing YDS"]
      : isFootball(tracker.sport) && tracker.stat === "RRYD" ? ["rushing YDS", "receiving YDS"]
      : [];
    if (required.some(key => raw[key] == null || raw[key] === "" || !Number.isFinite(Number(raw[key])))) {
      return { state, outcome: "unknown", current: null };
    }
    if (isFootball(tracker.sport) && ["PCMP", "PATT"].includes(tracker.stat) &&
        !/^\d+\/\d+$/.test(String(raw["passing C/ATT"] || ""))) return { state, outcome: "unknown", current: null };
    if (isFootball(tracker.sport) && tracker.stat === "TD") return { state, outcome: "unknown", current: null };
    const stat = deriveStats(tracker.sport, tracker.stat, athlete)[tracker.stat];
    if (stat == null || stat === "" || !Number.isFinite(Number(stat))) return { state, outcome: "unknown", current: null };
  }
  const result = trackerAlerts(tracker, null, game).next;
  return { state, outcome: result.outcome || "unknown", current: Number.isFinite(result.current) ? result.current : null };
}

async function checkParlaySuggestions({ userKey, data }, settings, userState, fetchParlay) {
  if (settings.alerts?.suggestion === false || !settings.parlayBook) {
    if (data[parlayAlertDataKey]) await updateUserData(userKey, { data: { [parlayAlertDataKey]: null } }, true);
    userState.delete("parlay-check");
    return;
  }
  const now = Date.now();
  const selectionKey = value => JSON.stringify([value.parlayBook, value.parlaySports || value.parlaySport,
    value.parlaySide, value.parlayGames, parlayAlerts.strategy(value), value.parlayLegs, value.parlayTotals,
    value.parlayPeriod, value.parlayTimeZone, value.parlayStat]);
  const selection = selectionKey(settings);
  const checked = userState.get("parlay-check");
  if (checked?.selection === selection && now - checked.at < 60_000) return;
  userState.set("parlay-check", { selection, at: now });
  const result = await fetchParlay(settings);
  if (!result) {
    if (data[parlayAlertDataKey]) await updateUserData(userKey, { data: { [parlayAlertDataKey]: null } }, true);
    return;
  }
  const previous = JSON.parse(data[parlayAlertDataKey] || "null");
  const removed = JSON.parse(data["courtside.bpRemoved.v1"] || "{}");
  if (!removed || typeof removed !== "object" || Array.isArray(removed)) throw new Error("Invalid removed parlay picks.");
  const isRemoved = leg => removed[`${leg.eventId}|${String(leg.player || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`] > now;
  const next = parlayAlerts.check(previous, result, parlayAlerts.legTarget(settings), isRemoved, now);
  if (!next) return;
  if (next.message) {
    // Odds can take time to load; honor an unsubscribe, changed selection or break made while waiting.
    const current = await getUserData(userKey);
    const currentSettings = JSON.parse(current["courtside.settings.v1"] || "{}");
    const currentSubs = JSON.parse(current[pushDataKey] || "[]");
    if (!Array.isArray(currentSubs)) throw new Error("Saved phone subscriptions are invalid.");
    if (!currentSubs.length || currentSettings.alerts?.suggestion === false ||
        selectionKey(currentSettings) !== selection || breakUntil(current[breakDataKey]) > Date.now() ||
        current["courtside.bpRemoved.v1"] !== data["courtside.bpRemoved.v1"]) return;
    if ((await getSubscription(userKey))?.status === "expired") return;
    const tickets = JSON.parse(current[parlayAlertTicketsKey] || "[]");
    if (!Array.isArray(tickets)) throw new Error("Invalid saved parlay notifications.");
    const ticket = parlayAlerts.validateTicket(next.ticket, now);
    const retained = [...tickets.filter(item => now - item.createdAt <= 24 * 60 * 60_000), ticket].slice(-20);
    // Save before sending: a phone can open the notification as soon as the push service accepts it.
    await updateUserData(userKey, { data: { [parlayAlertTicketsKey]: JSON.stringify(retained) } }, true);
    const sent = await deliver(userKey, currentSubs, { ...next.message, silent: Boolean(currentSettings.muted) });
    if (!sent) throw new Error("The push service did not accept the new parlay alert.");
  }
  const saved = JSON.stringify(next.state);
  if (saved !== data[parlayAlertDataKey]) await updateUserData(userKey, { data: { [parlayAlertDataKey]: saved } }, true);
}

async function checkUser({ userKey, data }, fetchGame, fetchParlay) {
  // No alerts while the user is taking a break.
  if (breakUntil(data[breakDataKey]) > Date.now()) return;
  let subs, trackers, followed, settings, parlays;
  try {
    subs = JSON.parse(data[pushDataKey] || "[]");
    trackers = JSON.parse(data["courtside.trackers.v1"] || "[]");
    parlays = JSON.parse(data["courtside.parlays.v1"] || "[]");
    followed = JSON.parse(data["courtside.followedPlayers.v1"] || "[]");
    settings = JSON.parse(data["courtside.settings.v1"] || "{}");
  } catch (error) {
    console.error("Push settings could not be read:", error.message);
    return;
  }
  if (!Array.isArray(subs) || !subs.length) return;
  const sub = await getSubscription(userKey);
  if (sub && sub.status === "expired") return;
  const userState = states.get(userKey) || new Map();
  forgetFinishedPicks(userState);
  const alerts = settings?.alerts || {};
  const allowed = kind => alerts[kind] !== false;
  const tz = subs[0].tz || "UTC";
  states.set(userKey, userState);
  if (fetchParlay) {
    try { await checkParlaySuggestions({ userKey, data }, settings, userState, fetchParlay); }
    catch (error) { console.error("Parlay push check failed:", error.message); }
  }
  if (!fetchGame) return;
  const live = list => (Array.isArray(list) ? list : []).filter(item => item && item.name && item.sport && item.home && item.away && inWindow(item));
  const activeTrackers = live(trackers).filter(item => !item.demo && Number(item.target) > 0 && item.stat);
  const activeFollowed = live(followed);
  if (!activeTrackers.length && !activeFollowed.length) return;

  const messages = [];
  const games = new Map();
  const gameFor = async entry => {
    const date = localDate(entry.date, tz);
    const key = JSON.stringify([entry.sport, entry.home, entry.away, date]);
    if (!games.has(key)) games.set(key, fetchGame(entry.sport, date, entry.home, entry.away).catch(() => null));
    return games.get(key);
  };

  const pendingAlerts = [];
  for (const tracker of activeTrackers) {
    const id = `t:${tracker.key}`;
    const previous = userState.get(id);
    if (previous?.done) continue;
    const game = await gameFor(tracker);
    if (!game?.teams) continue;
    const result = trackerAlerts(tracker, previous, game, allowed);
    pendingAlerts.push({ tracker, messages: result.messages });
    userState.set(id, { ...result.next, until: Date.parse(tracker.date) + trackerWindowAfterMs });
  }
  const failed = new Set((Array.isArray(parlays) ? parlays : []).filter(parlay =>
    (Array.isArray(trackers) ? trackers : []).some(tracker => tracker.parlay === parlay.id &&
      userState.get(`t:${tracker.key}`)?.outcome === "lost")).map(parlay => parlay.id));
  for (const entry of pendingAlerts) {
    if (!failed.has(entry.tracker.parlay)) messages.push(...entry.messages);
  }

  const trackedNames = new Set(activeTrackers.filter(item => !failed.has(item.parlay)).map(item => normalize(item.name)));
  for (const player of activeFollowed) {
    if (trackedNames.has(normalize(player.name))) continue;
    const id = `f:${player.key}`;
    const previous = userState.get(id);
    const game = await gameFor(player);
    if (!game?.teams) continue;
    const athlete = findAthlete(game, player.name);
    const injuryEntry = (game.injuries || []).find(item => normalize(item.name) === normalize(player.name));
    const injury = injuryEntry ? { status: injuryEntry.status, detail: injuryEntry.detail } : null;
    const injuryKey = injury ? `${injury.status}|${injury.detail}` : "";
    const seen = new Set((game.plays || []).map(play => play.id));
    const next = { onCourt: Boolean(athlete?.onCourt), found: Boolean(athlete), injuryKey, seen };
    if (!previous) {
      if (injury && allowed("injury")) messages.push({ title: "Injury report", body: injuryText(player.name, injury), tag: `inj-${player.key}` });
    } else {
      if (game.state === "in" && player.sport.startsWith("basketball") && next.found && next.onCourt !== previous.onCourt && allowed("court")) {
        messages.push({ title: "Court update", body: next.onCourt ? `${player.name} is on the court.` : `${player.name} went to the bench.`, tag: `court-${player.key}` });
      }
      if (injury && injuryKey !== previous.injuryKey && allowed("injury")) {
        messages.push({ title: "Injury report", body: injuryText(player.name, injury), tag: `inj-${player.key}` });
      }
      const wanted = normalize(player.name);
      for (const play of [...(game.plays || [])].filter(item => !previous.seen.has(item.id) && item.text).reverse()) {
        if (!normalize(play.text).includes(wanted)) continue;
        const detail = `${play.type} ${play.text}`;
        const kind = soccerSupport.isSoccer(player.sport) ? soccerSupport.alertKind(play) :
          /injur/i.test(detail) ? "injury" : /foul|technical|flagrant|ejected|yellow.?card|red.?card/i.test(detail) ? "foul" : "";
        if (kind && allowed(kind)) messages.push({ title: kind === "injury" ? "Injury" : kind === "score" ? "Goal" : kind === "court" ? "Substitution" : "Foul / card", body: play.text, tag: `play-${play.id}` });
      }
    }
    userState.set(id, next);
  }

  for (const message of uniqueMessages(messages).slice(0, 6)) await deliver(userKey, subs, { ...message, url: "/" });
}

// The same pick can be in several parlays (and one player tracked for several stats), so their copies raise the
// same alert in the same check; each is sent once.
export function uniqueMessages(messages) {
  const seen = new Set();
  return messages.filter(message => {
    const id = `${message.title}\n${message.body}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function runParlayChecks(users, fetchParlay) {
  if (parlayRunning || !fetchParlay) return;
  parlayRunning = true;
  try {
    for (const user of users) {
      try { await checkUser(user, null, fetchParlay); }
      catch (error) { console.error("Parlay push check failed:", error.message); }
    }
  } finally {
    parlayRunning = false;
  }
}

async function runChecks(fetchGame, fetchParlay) {
  if (running) return;
  running = true;
  try {
    const users = await listPushUsers();
    // Odds requests must not hold up the existing live-score alert loop.
    void runParlayChecks(users, fetchParlay).catch(error => console.error("Parlay push check failed:", error.message));
    for (const user of users) {
      try { await checkUser(user, fetchGame); } catch (caught) { console.error("Push check failed:", caught.message); }
    }
  } catch (caught) {
    console.error("Push check failed:", caught.message);
  } finally {
    running = false;
  }
}

export function startPushChecker(fetchGame, fetchParlay) {
  if (!pushEnabled) return;
  setInterval(() => void runChecks(fetchGame, fetchParlay), intervalMs).unref();
}
