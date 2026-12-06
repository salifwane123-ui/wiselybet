import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { hasAdminAccess, verifyAdminCookie } from "./admin-auth.mjs";

function fixture({ enabled = true, uid = "admin", revoked = false } = {}) {
  const calls = [];
  return {
    calls,
    args: {
      cookie: "session", allowedUids: new Set(["admin"]),
      auth: { async verifySessionCookie(cookie, checkRevoked) {
        calls.push(["verify", cookie, Boolean(checkRevoked)]);
        if (checkRevoked && revoked) throw Object.assign(new Error("revoked"), { code: "auth/session-cookie-revoked" });
        return { uid };
      } },
      db: { collection(name) {
        assert.equal(name, "adminAccess");
        return { doc(id) { return { async get() {
          calls.push(["access", id]);
          return { exists: true, data: () => ({ enabled }) };
        } }; } };
      } }
    }
  };
}

test("admin access requires both allowlist and an exact enabled flag", async () => {
  const yes = fixture();
  assert.equal(await verifyAdminCookie(yes.args), "admin");
  assert.deepEqual(yes.calls, [["verify", "session", false], ["verify", "session", true], ["access", "admin"]]);
  for (const enabled of [false, "true", null]) {
    assert.equal(await verifyAdminCookie(fixture({ enabled }).args), null);
  }
  const other = fixture({ uid: "other" });
  assert.equal(await verifyAdminCookie(other.args), null);
  assert.equal(other.calls.length, 1);
});

test("revoked sessions are rejected and database errors are not mistaken for access denial", async () => {
  assert.equal(await verifyAdminCookie(fixture({ revoked: true }).args), null);
  const broken = fixture();
  broken.args.db.collection = () => { throw new Error("Firestore unavailable"); };
  await assert.rejects(verifyAdminCookie(broken.args), /Firestore unavailable/);
});

test("complimentary admin status follows both authorization checks and fails closed on errors", async () => {
  const source = readFileSync(new URL("./auth.mjs", import.meta.url), "utf8");
  const start = source.indexOf("export async function hasComplimentaryAdminAccess(");
  const end = source.indexOf("export async function getSubscription(", start);
  let enabled = true, consoleEnabled = true, failing = false;
  const db = { collection() { return { doc() { return { async get() {
    if (failing) throw new Error("unavailable");
    return { exists: true, data: () => ({ enabled }) };
  } }; } }; } };
  const context = {
    adminEnabled: () => consoleEnabled, allowedAdminUids: () => new Set(["admin"]),
    hasAdminAccess, firebase: async () => ({ db }), console: { error() {} },
    httpError: (status, message) => Object.assign(new Error(message), { status })
  };
  runInNewContext(source.slice(start, end).replace("export ", ""), context);
  assert.equal(await context.hasComplimentaryAdminAccess("admin"), true);
  assert.equal(await context.hasComplimentaryAdminAccess("other"), false);
  enabled = false;
  assert.equal(await context.hasComplimentaryAdminAccess("admin"), false);
  enabled = true; consoleEnabled = false;
  assert.equal(await context.hasComplimentaryAdminAccess("admin"), false);
  consoleEnabled = true; failing = true;
  await assert.rejects(context.hasComplimentaryAdminAccess("admin"), { status: 503 });
});

test("admins receive complimentary access without starting a trial or purchasing, and revocation restores the normal plan", async () => {
  const source = readFileSync(new URL("./auth.mjs", import.meta.url), "utf8");
  const start = source.indexOf("export async function getSubscription(");
  const end = source.indexOf("export function displayName(", start);
  let admin = true, reads = 0;
  const context = {
    process: { env: {} },
    hasComplimentaryAdminAccess: async () => admin,
    complimentarySubscription: () => ({ status: "active", plan: "administrator", complimentary: true }),
    subscriptionDetails: record => ({ status: record.planUntil > Date.now() ? "active" : "expired", plan: record.plan }),
    subscriptions: new Map(), subscriptionsDemo: true, stripeBillingResolver: null,
    subscriptionPlans: { monthly: { days: 30 } },
    readSubscription: async () => { reads++; return { trialStartedAt: 1, plan: "", planUntil: 0 }; },
    writeSubscription: async () => {}, console,
    httpError: (status, message) => Object.assign(new Error(message), { status })
  };
  runInNewContext(source.slice(start, end).replaceAll("export ", ""), context);
  assert.equal((await context.getSubscription("admin")).complimentary, true);
  assert.equal(reads, 0);
  await assert.rejects(context.subscribe("admin", "monthly"), { status: 409 });
  admin = false;
  assert.equal((await context.getSubscription("admin")).status, "expired");
  assert.equal(reads, 1);
  admin = true;
  assert.equal((await context.getSubscription("admin")).complimentary, true);
  admin = false;
  assert.equal((await context.getSubscription("admin")).status, "expired");
});

test("Stripe trial initialization limits seven-day trials to new accounts and preserves existing plans", async () => {
  const source = readFileSync(new URL("./auth.mjs", import.meta.url), "utf8");
  const start = source.indexOf("async function stripeTrialRecord(");
  const end = source.indexOf("async function readSubscription(", start);
  let record = {}, creation = Date.now();
  const ref = {};
  const context = {
    stripeTrialCutoff: creation - 1000,
    httpError: (status, message) => Object.assign(new Error(message), { status }),
    firebase: async () => ({
      auth: { getUser: async () => ({ metadata: { creationTime: new Date(creation).toISOString() } }) },
      db: {
        collection: () => ({ doc: () => ref }),
        runTransaction: async callback => callback({
          get: async () => ({ exists: true, data: () => ({ ...record }) }),
          set: (_, value) => { record = { ...record, ...value }; }
        })
      }
    })
  };
  runInNewContext(source.slice(start, end), context);
  await context.stripeTrialRecord("new");
  assert.equal(record.trialEndsAtOverride - record.trialStartedAt, 7 * 86400_000);
  record = { plan: "yearly", planUntil: creation + 30 * 86400_000 };
  creation -= 60_000;
  await context.stripeTrialRecord("existing");
  assert.equal(record.trialStartedAt, 1);
  assert.equal(record.trialEndsAtOverride, undefined);
  assert.ok(record.planUntil > Date.now());
  record = { deleting: true };
  await assert.rejects(context.stripeTrialRecord("deleting"), { status: 409 });
});

test("the subscription page hides checkout and explains complimentary access to administrators", () => {
  const source = readFileSync(new URL("./subscribe.html", import.meta.url), "utf8");
  const start = source.indexOf("    function render(sub) {");
  const end = source.indexOf("    async function load()", start);
  const elements = new Map();
  for (const selector of ["#demo", ".plans", "#back", "#sandbox", "#sandbox-portal", "#billing-delete-notice"]) elements.set(selector, { hidden: false });
  const statusBox = { className: "", classList: { add() {} }, children: [], append(...items) { this.children.push(...items); } };
  const context = {
    statusBox, timer: null, sandboxMode: false, stripeMode: false, clearInterval() {},
    document: {
      querySelector: selector => elements.get(selector),
      createElement: tag => ({ tag, textContent: "" })
    }
  };
  runInNewContext(source.slice(start, end), context);
  context.render({ status: "active", plan: "administrator", complimentary: true });
  assert.equal(elements.get(".plans").hidden, true);
  assert.equal(elements.get("#demo").hidden, true);
  assert.match(statusBox.children[0].textContent, /complimentary/i);
  assert.equal(elements.get("#back").hidden, false);
  context.render({ status: "active", plan: "monthly", planUntil: Date.now() + 86400000 });
  assert.equal(elements.get(".plans").hidden, false);
  assert.equal(elements.get("#demo").hidden, false);
});
