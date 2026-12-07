const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

const html = readFileSync(join(__dirname, "index.html"), "utf8");
function slice(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Couldn't find the code starting at ${JSON.stringify(start)}`);
  return html.slice(from, to);
}
const code = [
  slice("    function sportsbookSelectionIdentity(", "    function sportsbookTitle(key) {"),
  slice("    function safeLink(value) {", "    function fillStateOptions(select) {")
].join("\n");
const settings = { parlayState: "" };
const page = runInNewContext(`${code}
({ combineBetslipLinks, selectBetslipLink, resolveBookLink, sportsbookSelectionIdentity });`, { URL, settings });

const betrivers = outcome => `https://{state}.betrivers.com/?page=sportsbook#event/1028744840?coupon={pickType}|${outcome}|{wagerAmount}`;

test("BetRivers links open a single pick at the user's state site", () => {
  assert.equal(page.resolveBookLink(betrivers("4396572427"), "PA"),
    "https://pa.betrivers.com/?page=sportsbook#event/1028744840?coupon=single|4396572427|");
  assert.equal(page.resolveBookLink(betrivers("4396572427").replace("{pickType}", "%7BpickType%7D"), "PA"),
    "https://pa.betrivers.com/?page=sportsbook#event/1028744840?coupon=single|4396572427|");
  // Without a state there's no site to open.
  assert.equal(page.resolveBookLink(betrivers("4396572427"), ""), "");
  settings.parlayState = "NJ";
  assert.equal(page.resolveBookLink(betrivers("4396572427")), "https://nj.betrivers.com/?page=sportsbook#event/1028744840?coupon=single|4396572427|");
  settings.parlayState = "";
});

test("BetRivers picks combine into one coupon", () => {
  const links = ["4396572427", "4396572499"].map(outcome => page.resolveBookLink(betrivers(outcome), "PA"));
  assert.equal(page.combineBetslipLinks("betrivers", links),
    "https://pa.betrivers.com/?page=sportsbook#event/1028744840?coupon=combination|4396572427,4396572499|");
});

test("links with an unknown placeholder or another protocol are dropped", () => {
  assert.equal(page.resolveBookLink("https://sportsbook.example.com/?bet={betId}"), "");
  assert.equal(page.resolveBookLink("http://sportsbook.example.com/"), "");
  assert.equal(page.resolveBookLink("https://sportsbook.draftkings.com/event/1?outcomes=0QA1"), "https://sportsbook.draftkings.com/event/1?outcomes=0QA1");
});

test("only identifiable single-selection links can be presented as direct bets", () => {
  const identity = page.sportsbookSelectionIdentity;
  assert.ok(identity("draftkings", "https://sportsbook.draftkings.com/?outcomes=0QA1%232"));
  assert.ok(identity("fanduel", "https://sportsbook.fanduel.com/addToBetslip?marketId=1&selectionId=2"));
  assert.equal(identity("draftkings", "https://sportsbook.draftkings.com/event/1"), "");
  assert.equal(identity("draftkings", "https://sportsbook.draftkings.com/?outcomes=1+2"), "");
  assert.equal(identity("draftkings", "https://example.com/?outcomes=1"), "");
  assert.equal(identity("fanduel", "https://sportsbook.fanduel.com/?marketId=1&selectionId=2&selectionId=3"), "");
});

test("combined links require one unique selection per leg and compatible link context", () => {
  const dk = id => `https://sportsbook.draftkings.com/?outcomes=${id}`;
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("2")]),
    "https://sportsbook.draftkings.com/?outcomes=1+2");
  assert.equal(page.selectBetslipLink("draftkings", [dk("1")]).link, dk("1"));
  const all = page.selectBetslipLink("draftkings", [dk("1"), dk("2")]);
  assert.equal(all.count, 2);
  assert.equal(all.link, "https://sportsbook.draftkings.com/?outcomes=1+2");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("1")]), "");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("2") + "&extra=1"]), "");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("2").replace(".com/?", ".com/event/1?")]), "");
  const otherEvent = page.resolveBookLink(betrivers("4396572499").replace("1028744840", "999"), "PA");
  assert.equal(page.combineBetslipLinks("betrivers", [page.resolveBookLink(betrivers("4396572427"), "PA"), otherEvent]), "");
});

test("incompatible or duplicate links still transfer the largest compatible subset", () => {
  const dk = id => `https://sportsbook.draftkings.com/?outcomes=${id}`;
  const other = id => `https://sportsbook.draftkings.com/event/1?outcomes=${id}`;
  const partial = page.selectBetslipLink("draftkings", [dk("1"), other("2"), other("3")]);
  assert.equal(partial.count, 2);
  assert.equal(partial.link, "https://sportsbook.draftkings.com/event/1?outcomes=2+3");
  const duplicate = page.selectBetslipLink("draftkings", [dk("1"), dk("1")]);
  assert.equal(duplicate.count, 0);
  assert.equal(duplicate.link, "");
  assert.equal(page.selectBetslipLink("draftkings", ["https://sportsbook.draftkings.com/event/1"]).count, 0);
});

test("PrizePicks board link requires a supported state and completed review", () => {
  const node = (tag, className = "", textContent = "") => ({
    tag, className, textContent, childNodes: [], attributes: {}, listeners: {},
    append(...children) { this.childNodes.push(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; if (name === "href") delete this.href; },
    addEventListener(name, callback) { this.listeners[name] = callback; }
  });
  let saves = 0, renders = 0, reviewing = false;
  const context = {
    settings: { prizePicksState: "" }, element: node,
    Option: function Option(text, value) { this.text = text; this.value = value; },
    saveSettings: () => saves++, renderTrackers: () => renders++,
    parlayReviewRunning: () => reviewing
  };
  runInNewContext(slice("    // States with legal online sports betting.", "    function bettingStateName(") +
    slice("    // PrizePicks Player Picks availability,", "    function trackerMarket("), context);
  const panel = context.createPrizePicksTools({ id: "p1" });
  const [select, open] = panel.childNodes[1].childNodes;
  const notice = panel.childNodes[2];
  assert.equal(select.childNodes.length, 52);
  assert.equal(open.attributes["aria-disabled"], "true");
  assert.match(notice.textContent, /Choose your state/);
  panel.open = true;
  select.value = "CA";
  select.listeners.change();
  assert.equal(context.settings.prizePicksState, "CA");
  assert.equal(open.href, "https://app.prizepicks.com/");
  assert.equal(open.attributes["aria-disabled"], undefined);
  assert.match(notice.textContent, /not a prefilled lineup.*not checked/i);
  assert.equal(saves, 1);
  assert.equal(renders, 1);
  select.value = "OH";
  select.listeners.change();
  assert.equal(open.href, undefined);
  assert.equal(open.attributes["aria-disabled"], "true");
  assert.match(notice.textContent, /not listed.*other PrizePicks products/i);
  reviewing = true;
  context.settings.prizePicksState = "TX";
  const waiting = context.createPrizePicksTools({ id: "p1" });
  assert.equal(waiting.open, true);
  assert.equal(waiting.childNodes[1].childNodes[1].attributes["aria-disabled"], "true");
  assert.match(waiting.childNodes[2].textContent, /after expert review/);
});

test("incomplete quotes do not generate removal suggestions or claim unavailable lines", async () => {
  const missing = { key: "missing", name: "Player A", stat: "PTS", target: 20, eventId: "missing" };
  const harder = { key: "harder", name: "Player B", stat: "PTS", target: 20, eventId: "harder" };
  const parlay = { id: "p1", sportsbook: "draftkings" };
  const context = {
    parlayBookState: new Map(), trackers: [missing, harder], trackerStats: { PTS: { label: "Points" } },
    trackerMarket: () => "player_points", trackerSide: () => "over", scoreTrackerStats: {},
    footballSupport: { anytimeMarket: "player_anytime_td" }, sportsbookTitle: () => "DraftKings",
    fetchBookProps: async (sport, eventId) => ({ bookmakers: [{ key: "draftkings", markets: [{
      outcomes: eventId === "harder" ? [{ name: "Over", description: "Player B", point: 20.5, price: 2.2 }] : []
    }] }] }),
    safeLink: () => "", sportsbookSelectionIdentity: () => "", resolveBookLink: () => "",
    formatAmericanOdds: () => "+120", renderTrackers: () => {}
  };
  runInNewContext(slice("    function chooseBookLine(", "    const bookPropsCache") +
    slice("    async function resolveParlayBook(", "    const suggestionId"), context);
  await context.resolveParlayBook(parlay, [missing, harder], "current");
  const state = context.parlayBookState.get("p1");
  assert.match(state.legs.get("missing").missing, /Availability is unconfirmed/);
  assert.match(state.legs.get("harder").missing, /feed returned.*check DraftKings/i);
  assert.equal(state.legs.get("missing").suggestRemove, undefined);
  assert.equal(state.legs.get("harder").suggestRemove, undefined);
});

test("a matched 40+ receiving-yards quote is retained even without a direct link", async () => {
  const tracker = { key: "dk", name: "DK Metcalf", stat: "RECYD", target: 40, eventId: "game" };
  const parlay = { id: "p1", sportsbook: "fanduel" };
  const context = {
    parlayBookState: new Map(), trackers: [tracker], trackerStats: { RECYD: { label: "Receiving yards" } },
    trackerMarket: () => "player_reception_yds", trackerSide: () => "over", scoreTrackerStats: {},
    footballSupport: { anytimeMarket: "player_anytime_td" }, sportsbookTitle: () => "FanDuel",
    fetchBookProps: async () => ({ bookmakers: [{ key: "fanduel", markets: [{
      outcomes: [{ name: "Over", description: "DK Metcalf", point: 39.5, price: 7 / 6 }]
    }] }] }),
    safeLink: () => "", sportsbookSelectionIdentity: () => "", resolveBookLink: () => "",
    formatAmericanOdds: () => "-600", renderTrackers: () => {}
  };
  runInNewContext(slice("    function chooseBookLine(", "    const bookPropsCache") +
    slice("    async function resolveParlayBook(", "    const suggestionId"), context);
  await context.resolveParlayBook(parlay, [tracker], "current");
  const info = context.parlayBookState.get("p1").legs.get("dk");
  assert.equal(info.suggest.kind, "exact");
  assert.equal(info.suggest.target, 40);
  assert.equal(info.suggest.point, 39.5);
  assert.equal(info.direct, false);
  assert.equal(info.missing, undefined);
});

test("rechecking an accepted target uses its exact link, not the original target's link", async () => {
  const tracker = { key: "pick", name: "Player A", stat: "PTS", target: 18, requestedTarget: 20,
    bookLine: { book: "draftkings", point: 17.5 }, eventId: "game" };
  const parlay = { id: "p1", sportsbook: "draftkings" };
  const currentLink = "https://sportsbook.draftkings.com/?outcomes=current";
  const originalLink = "https://sportsbook.draftkings.com/?outcomes=original";
  const context = {
    parlayBookState: new Map(), trackers: [tracker], trackerStats: { PTS: { label: "Points" } },
    trackerMarket: () => "player_points", trackerSide: () => "over", scoreTrackerStats: {},
    footballSupport: { anytimeMarket: "player_anytime_td" }, sportsbookTitle: () => "DraftKings",
    fetchBookProps: async () => ({ bookmakers: [{ key: "draftkings", markets: [{
      outcomes: [
        { name: "Over", description: "Player A", point: 19.5, price: 1.8, link: originalLink },
        { name: "Over", description: "Player A", point: 17.5, price: 1.5, link: currentLink }
      ]
    }] }] }),
    safeLink: value => value || "", sportsbookSelectionIdentity: (book, link) => link,
    resolveBookLink: value => value || "", renderTrackers: () => {}
  };
  runInNewContext(slice("    function chooseBookLine(", "    const bookPropsCache") +
    slice("    function parlayBookSignature(", "    function restoreRequestedTargets(") +
    slice("    async function resolveParlayBook(", "    const suggestionId"), context);
  const signature = context.parlayBookSignature(parlay, [tracker]);
  await context.resolveParlayBook(parlay, [tracker], signature);
  const info = context.parlayBookState.get("p1").legs.get("pick");
  assert.equal(info.suggest.target, 18);
  assert.equal(info.suggest.point, 17.5);
  assert.equal(info.suggest.kind, "exact");
  assert.equal(info.link, currentLink);
  assert.equal(info.direct, true);
  tracker.target = 19;
  assert.notEqual(context.parlayBookSignature(parlay, [tracker]), signature);
});

test("tracker opens the matched subset and clearly labels the remaining picks", () => {
  const first = { key: "first", name: "Player A", stat: "PTS", target: 20, parlay: "p1" };
  const second = { key: "second", name: "Player B", stat: "PTS", target: 20, parlay: "p1" };
  const link = "https://sportsbook.draftkings.com/?outcomes=123";
  const state = { signature: "current", status: "ready", title: "DraftKings", legs: new Map([
    ["first", { link, direct: true, suggest: { target: 20, point: 19.5, kind: "exact" } }],
    ["second", { link: "https://sportsbook.draftkings.com/event/123", suggest: { target: 20, point: 19.5, kind: "exact" } }]
  ]) };
  const node = (tag, className = "", textContent = "") => ({
    tag, className, textContent, childNodes: [], style: {}, attributes: {}, listeners: {}, classList: { add() {}, toggle() {} },
    append(...children) { this.childNodes.push(...children); },
    prepend(...children) { this.childNodes.unshift(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.listeners[name] = callback; }
  });
  const removed = [];
  const confirmations = [];
  let confirmed = false;
  const context = {
    URL, settings, element: node, Option: function Option(text, value) { this.text = text; this.value = value; },
    trackers: [first, second], window: { confirm: message => { confirmations.push(message); return confirmed; } },
    parlayReviewRunning: () => false, suggestionShownAt: () => Date.now(), parlayBookSignature: () => "current",
    parlayBookState: new Map([["p1", state]]), sportsbookTitle: () => "DraftKings",
    sportsbooks: [{ key: "draftkings", home: "https://sportsbook.draftkings.com" }],
    sportsbookTitles: new Map([["draftkings", "DraftKings"]]), stateSportsbooks: new Set(),
    createStateSelect: () => node("select"),
    bookSuggestionMatches: (tracker, suggest) => Boolean(suggest) && tracker.target === suggest.target &&
      (suggest.kind === "exact" || (tracker.bookLine?.book === suggest.book && tracker.bookLine.point === suggest.point)),
    bookSuggestionPending: () => false,
    suggestionsSettled: () => false, followOnOpen: () => {}, trackerStats: { PTS: { short: "PTS" } },
    pickGoal: tracker => `${tracker.target}+`, isUnderPick: () => false, suggestionTimeoutMs: 60_000,
    removeTracker: key => removed.push(key)
  };
  runInNewContext(code + slice("    function createParlayBookTools(", "    function dismissBookInfo("), context);
  const parlay = { id: "p1", name: "Test", sportsbook: "draftkings", bookInfoDismissed: true };
  const result = context.createParlayBookTools(parlay, [first, second]);
  const open = result.controls[1];
  assert.equal(open.href, link);
  assert.match(open.textContent, /1 of 2 picks/);
  assert.ok(result.status.childNodes.some(child => /1 of 2 picks/.test(child.textContent)));
  const list = result.status.childNodes.find(child => child.tag === "ul");
  assert.equal(list.childNodes.length, 1);
  assert.match(list.childNodes[0].childNodes[0].textContent, /Player B.*exact line found in odds feed; add manually \(no usable direct link\)/);
  assert.ok(result.status.childNodes.some(child => /does not mean a pick is unavailable or rejected/.test(child.textContent)));
  assert.ok(result.status.childNodes.some(child => /Odds feed data may be delayed/.test(child.textContent)));
  assert.ok(result.status.childNodes.some(child => /fewer outcomes need to win, but winning is not guaranteed/.test(child.textContent)));
  assert.ok(result.status.childNodes.some(child => /tracker so it matches your sportsbook betslip/.test(child.textContent)));
  assert.deepEqual(removed, []);
  const actions = list.childNodes[0].childNodes.find(child => child.className === "tracker-book-actions");
  assert.ok(actions.childNodes.some(child => child.textContent === "Find ↗"));
  const remove = actions.childNodes.find(child => child.textContent === "Remove…");
  remove.listeners.click();
  assert.match(confirmations[0], /does not change your sportsbook betslip/);
  assert.deepEqual(removed, []);
  confirmed = true;
  remove.listeners.click();
  assert.deepEqual(removed, ["second"]);
  removed.length = 0;
  second.parlay = "other";
  remove.listeners.click();
  assert.deepEqual(removed, []);
  assert.equal(confirmations.length, 2);
  second.parlay = "p1";
  state.legs.set("second", { link: "https://sportsbook.draftkings.com/?outcomes=456", direct: true,
    suggest: { target: 21, point: 20.5, kind: "higher" } });
  const differentTarget = context.createParlayBookTools(parlay, [first, second]);
  assert.equal(differentTarget.controls[1].href, link);
  const differentList = differentTarget.status.childNodes.find(child => child.tag === "ul");
  assert.match(differentList.childNodes[0].childNodes[0].textContent, /exact target not found in returned quotes; check sportsbook/);
  assert.ok(!differentList.childNodes[0].childNodes.some(child => child.className === "tracker-book-actions" &&
    child.childNodes.some(action => action.textContent === "Add ↗")));
  state.legs.set("second", { link: "https://sportsbook.draftkings.com/event/456?outcomes=456", direct: true,
    suggest: { target: 20, point: 19.5, kind: "exact" } });
  const incompatible = context.createParlayBookTools(parlay, [first, second]);
  const incompatibleList = incompatible.status.childNodes.find(child => child.tag === "ul");
  assert.equal(incompatibleList.childNodes.length, 1);
  assert.match(incompatibleList.childNodes[0].childNodes[0].textContent, /link could not be combined, add separately/);
  state.legs.get("second").link = "https://sportsbook.draftkings.com/?outcomes=456";
  const complete = context.createParlayBookTools({ ...parlay, bookInfoDismissed: false }, [first, second]);
  assert.match(complete.controls[1].textContent, /2 picks/);
  assert.ok(!complete.status.childNodes.some(child => child.tag === "ul"));
  const stateMissing = context.createParlayBookTools({ ...parlay, sportsbook: "betmgm", bookInfoDismissed: false }, [first, second]);
  assert.equal(stateMissing.controls[2].attributes["aria-disabled"], "true");
  assert.ok(stateMissing.status.childNodes.some(child => /Choose your state/.test(child.textContent)));
  assert.ok(!stateMissing.status.childNodes.some(child => child.tag === "ul"));
  state.legs.set("second", { link: "https://sportsbook.draftkings.com/event/123",
    suggest: { target: 20, point: 19.5, kind: "exact" } });
  state.legs.get("first").direct = false;
  const noneLinked = context.createParlayBookTools(parlay, [first, second]);
  assert.ok(noneLinked.status.childNodes.some(child => /0 of 2 picks/.test(child.textContent)));
  const noneList = noneLinked.status.childNodes.find(child => child.tag === "ul");
  assert.ok(noneList.childNodes.every(item => item.childNodes.some(child => child.className === "tracker-book-actions" &&
    child.childNodes.some(action => action.textContent === "Remove…"))));
  state.legs.get("first").direct = true;
  state.legs.set("second", { missing: "Lines couldn't be loaded.", checkFailed: true });
  state.error = "Unable to load quotes.";
  state.status = "error";
  const failed = context.createParlayBookTools(parlay, [first, second]);
  const failedList = failed.status.childNodes.find(child => child.tag === "ul");
  assert.match(failedList.childNodes[0].childNodes[0].textContent, /check failed; retry/);
  assert.ok(failed.status.childNodes.some(child => child.textContent === "Retry"));
  assert.deepEqual(removed, []);
  state.legs.set("second", { missing: "No matching quote was returned. Availability is unconfirmed." });
  state.error = "";
  state.status = "ready";
  const missing = context.createParlayBookTools(parlay, [first, second]);
  const missingList = missing.status.childNodes.find(child => child.tag === "ul");
  assert.match(missingList.childNodes[0].childNodes[0].textContent, /Availability is unconfirmed.*not included/);
  assert.doesNotMatch(missingList.childNodes[0].childNodes[0].textContent, /exact line found/);
  assert.equal(missingList.childNodes[0].className, "");
  assert.doesNotMatch(missingList.childNodes[0].childNodes[0].textContent, /rejected/i);
  assert.deepEqual(removed, []);
  state.status = "loading";
  const loading = context.createParlayBookTools({ ...parlay, bookInfoDismissed: false }, [first, second]);
  assert.equal(loading.controls[1].href, undefined);
  assert.equal(loading.controls[1].attributes["aria-disabled"], "true");
});
