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
({ combineBetslipLinks, completeBetslipLink, resolveBookLink, sportsbookSelectionIdentity });`, { URL, settings });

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
  assert.equal(page.completeBetslipLink("draftkings", [dk("1")], 2), "");
  assert.equal(page.completeBetslipLink("draftkings", [dk("1"), dk("2")], 2),
    "https://sportsbook.draftkings.com/?outcomes=1+2");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("1")]), "");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("2") + "&extra=1"]), "");
  assert.equal(page.combineBetslipLinks("draftkings", [dk("1"), dk("2").replace(".com/?", ".com/event/1?")]), "");
  const otherEvent = page.resolveBookLink(betrivers("4396572499").replace("1028744840", "999"), "PA");
  assert.equal(page.combineBetslipLinks("betrivers", [page.resolveBookLink(betrivers("4396572427"), "PA"), otherEvent]), "");
});
