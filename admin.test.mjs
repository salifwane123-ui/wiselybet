import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createAdminService } from "./admin.mjs";
import { createPickReports } from "./pick-reports.mjs";
import { archiveSelections, archiveSnapshots, createParlayArchive } from "./parlay-archive.mjs";

function fakeDatabase(stripeBilling = false) {
  const data = new Map();
  let sequence = 0;
  const copy = value => value === undefined ? undefined : structuredClone(value);
  function doc(path) {
    return {
      path, id: path.split("/").pop(),
      collection: name => collection(`${path}/${name}`),
      get: async () => ({ id: path.split("/").pop(), exists: data.has(path), data: () => copy(data.get(path)), ref: doc(path) }),
      set: async value => { data.set(path, copy(value)); },
      delete: async () => { data.delete(path); }
    };
  }
  function collection(path) {
    let filter = () => true;
    return {
      doc: id => doc(`${path}/${id || `new${++sequence}`}`),
      add: async value => { const ref = doc(`${path}/new${++sequence}`); await ref.set(value); return ref; },
      orderBy() { return this; },
      limit() { return this; },
      select() { return this; },
      where(field, operator, value) { assert.equal(operator, "=="); filter = entry => entry[field] === value; return this; },
      async get() {
        const docs = [...data].filter(([key, value]) => key.startsWith(`${path}/`) && !key.slice(path.length + 1).includes("/") && filter(value))
          .map(([key, value]) => ({ id: key.split("/").pop(), ref: doc(key), data: () => copy(value) }));
        return { docs, empty: !docs.length };
      }
    };
  }
  function writer() {
    const writes = [];
    return {
      set(ref, value, options) { writes.push(() => data.set(ref.path, options?.merge || options?.mergeFields ? { ...data.get(ref.path), ...copy(value) } : copy(value))); },
      update(ref, value) { writes.push(() => data.set(ref.path, { ...data.get(ref.path), ...copy(value) })); },
      delete(ref) { writes.push(() => data.delete(ref.path)); },
      get: ref => ref.get(),
      commit: async () => { for (const write of writes) write(); }
    };
  }
  return {
    data, collection, batch: writer,
    async getAll(...args) {
      if (args.at(-1)?.fieldMask) {
        const options = args.pop();
        assert.deepEqual(options.fieldMask, ["plan", "planUntil", "trialStartedAt", "trialEndsAtOverride",
          ...(stripeBilling ? ["stripeBilling.status", "stripeBilling.plan", "stripeBilling.periodEnd"] : []), "lastActiveAt"]);
      }
      return Promise.all(args.map(ref => ref.get()));
    },
    async runTransaction(fn) { const transaction = writer(); const result = await fn(transaction); await transaction.commit(); return result; }
  };
}
function fixture(options = {}) {
  const db = fakeDatabase(Boolean(options.prepareStripePlanChange)), invalidated = [], updated = [], revoked = [];
  const users = new Map([["user1", { uid: "user1", email: "one@example.test", disabled: false }]]);
  const missing = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
  const auth = {
    async getUser(uid) { if (!users.has(uid)) throw missing(); return users.get(uid); },
    async getUserByEmail(email) { const user = [...users.values()].find(item => item.email === email); if (!user) throw missing(); return user; },
    async listUsers(limit, token) {
      assert.equal(limit, 50);
      if (token === "bad") throw Object.assign(new Error("bad token"), { code: "auth/invalid-page-token" });
      return token ? { users: [] } : { users: [...users.values()], pageToken: "next" };
    },
    async updateUser(uid, update) { updated.push([uid, update]); Object.assign(users.get(uid), update); },
    async revokeRefreshTokens(uid) { revoked.push(uid); }
  };
  const service = createAdminService({ auth, db, invalidateAccountCaches: uid => invalidated.push(uid), now: () => 1_000_000, ...options });
  return { db, service, invalidated, updated, revoked };
}
const original = { parlay: { id: "p1", name: "Ticket" }, picks: [{ key: "pick1", parlay: "p1", name: "Player", stat: "PTS", target: 20 }] };
function saveParlay(db, data = original) {
  db.data.set("users/user1", { data: { "courtside.parlays.v1": JSON.stringify([data.parlay]), "courtside.trackers.v1": JSON.stringify(data.picks) } });
}

test("admin parlay details group game lookups, use the requested time zone and leave saved picks unchanged", async () => {
  const calls = [];
  const { db, service } = fixture({
    fetchGame: async (...args) => { calls.push(args); return { state: "in" }; },
    summarizeTracker: pick => ({ state: "live", outcome: pick.side === "under" ? "lost" : "won", current: 20 })
  });
  const picks = [
    { key: "a", parlay: "p1", sport: "basketball_nba", home: "Home", away: "Away", date: "2026-01-02T01:00:00Z", target: 20, stat: "PTS" },
    { key: "b", parlay: "p1", sport: "basketball_nba", home: "Home", away: "Away", date: "2026-01-02T01:00:00Z", target: 20, stat: "REB", side: "under" },
    { key: "c", parlay: "p1", sport: "basketball_nba", date: null, target: 20, stat: "PTS" }
  ];
  saveParlay(db, { parlay: original.parlay, picks });
  const result = await service.parlays("admin", "user1", "America/New_York");
  assert.deepEqual(calls, [["basketball_nba", "2026-01-01", "Home", "Away"]]);
  assert.equal(result[0].picks[0].displayStatus.outcome, "won");
  assert.equal(result[0].picks[1].displayStatus.outcome, "lost");
  assert.equal(result[0].picks[2].displayStatus, undefined);
  assert.deepEqual(JSON.parse(db.data.get("users/user1").data["courtside.trackers.v1"]), picks);
  await assert.rejects(service.parlays("admin", "user1", "not/a-zone"), { status: 400 });
});

test("admin parlay game checks are bounded and failed lookups leave results unavailable", async () => {
  let calls = 0;
  const { db, service } = fixture({
    fetchGame: async () => { calls++; throw new Error("Game unavailable"); },
    summarizeTracker: () => { throw new Error("Should not summarize a failed lookup"); }
  });
  const picks = Array.from({ length: 41 }, (_, index) => ({
    key: `p${index}`, parlay: "p1", sport: "basketball_nba", home: `Home ${index}`, away: "Away",
    date: "2026-01-02T01:00:00Z", target: 20, stat: "PTS"
  }));
  saveParlay(db, { parlay: original.parlay, picks });
  const previous = console.error;
  console.error = () => {};
  try {
    const result = await service.parlays("admin", "user1");
    assert.equal(calls, 40);
    assert.deepEqual(result[0].picks[0].displayStatus, { state: "unknown", outcome: "unknown", current: null });
    assert.equal(result[0].picks[40].displayStatus, undefined);
  } finally { console.error = previous; }
});

test("support inbox counts legacy unread requests and paginates independently of request status", async () => {
  const { db, service } = fixture();
  for (let i = 0; i < 55; i++) db.data.set(`supportRequests/r${String(i).padStart(2, "0")}`, {
    uid: "user1", topic: "other", message: `Message ${i}`, status: i % 2 ? "closed" : "open", createdAt: i + 1
  });
  assert.deepEqual(await service.supportInbox("admin", "all", 1, true), { unread: 55 });
  const first = await service.supportInbox("admin");
  assert.equal(first.unread, 55);
  assert.equal(first.total, 55);
  assert.equal(first.pages, 6);
  assert.equal(first.requests[0].id, "r54");
  const last = await service.supportInbox("admin", "all", 9);
  assert.equal(last.page, 6);
  assert.equal(last.requests.at(-1).id, "r00");
  await service.openSupport("admin", "r00");
  await service.openSupport("admin", "r00");
  assert.equal((await service.supportInbox("admin", "unread")).total, 54);
  assert.equal((await service.supportInbox("admin", "read")).requests[0].id, "r00");
  assert.equal((await service.supportInbox("admin", "open")).total, 28);
  assert.equal([...db.data.values()].filter(item => item.action === "support.opened").length, 1);
  assert.equal((await service.support("admin", "user1", "r00")).at(-1).id, "r00");
  await assert.rejects(service.support("admin", "user1", "missing"), { status: 404 });
  await assert.rejects(service.supportInbox("admin", "invalid"), { status: 400 });
  await assert.rejects(service.openSupport("admin", "missing"), { status: 404 });
});

test("support chat isolates conversations, queues inbox messages and blocks writes during deletion", async () => {
  const { db, service } = fixture();
  db.data.set("users/user1", {});
  db.data.set("users/user2", {});
  await service.sendChat("user1", "user", "Need help");
  await service.sendChat("user1", "admin", "Happy to help", "admin");
  await service.sendChat("user2", "user", "Private message");
  assert.deepEqual((await service.chat("user1")).map(item => [item.sender, item.message]), [
    ["user", "Need help"], ["admin", "Happy to help"]
  ]);
  assert.equal((await service.chat("user2"))[0].message, "Private message");
  assert.equal((await service.supportInbox("admin", "all", 1, true)).unread, 2);
  assert.deepEqual((await service.exportAccountData("user1")).chatMessages, await service.chat("user1"));
  assert.ok([...db.data.values()].some(entry => entry.action === "support.chat.reply" && entry.target === "user1"));
  await assert.rejects(service.sendChat("user1", "user", " ".repeat(2)), { status: 400 });
  await assert.rejects(service.sendChat("user1", "user", "x".repeat(2001)), { status: 400 });
  db.data.get("users/user1").deleting = true;
  await assert.rejects(service.sendChat("user1", "user", "Late message"), { status: 409 });
  await assert.rejects(service.sendChat("user1", "admin", "Late reply", "admin"), { status: 409 });
  db.data.delete("users/user1");
  await assert.rejects(service.sendChat("user1", "user", "After deletion"), { status: 409 });
});

test("targeted messages belong only to their account and may be retracted", async () => {
  const { db, service } = fixture();
  await service.sendNotice("admin", "user1", "Support message");
  const [notice] = await service.notices("user1");
  assert.equal(notice.text, "Support message");
  assert.deepEqual(await service.notices("other"), []);
  await assert.rejects(service.dismissNotice("other", notice.id), { status: 404 });
  await service.retractNotice("admin", "user1", notice.id);
  assert.deepEqual(await service.notices("user1"), []);
  assert.ok([...db.data.values()].some(entry => entry.action === "notification.retracted"));
});

test("parlay changes are proposals, require unchanged saved data and cannot be retracted after approval", async () => {
  const { db, service } = fixture(); saveParlay(db);
  await service.proposeParlay("admin", "user1", { action: "rename", parlayId: "p1", name: "Renamed" });
  let [notice] = await service.notices("user1");
  assert.deepEqual(JSON.parse(db.data.get("users/user1").data["courtside.parlays.v1"]), [original.parlay]);
  saveParlay(db, { ...original, parlay: { ...original.parlay, name: "Changed elsewhere" } });
  await assert.rejects(service.claimProposal("user1", notice.id), { status: 409 });
  saveParlay(db);
  const accepted = await service.claimProposal("user1", notice.id);
  assert.equal(accepted.proposal.name, "Renamed");
  assert.deepEqual(await service.claimProposal("user1", notice.id), accepted);
  await assert.rejects(service.retractNotice("admin", "user1", notice.id), { status: 409 });
  await service.dismissNotice("user1", notice.id);
  assert.deepEqual(await service.notices("user1"), []);
});

test("ambiguous pick proposals are rejected and retracted proposals cannot be approved", async () => {
  const { db, service } = fixture();
  saveParlay(db, { ...original, picks: [original.picks[0], original.picks[0]] });
  await assert.rejects(service.proposeParlay("admin", "user1", {
    action: "remove-pick", parlayId: "p1", pickKey: "pick1"
  }), { status: 409 });
  saveParlay(db, { ...original, picks: [original.picks[0], { ...original.picks[0], parlay: "p2" }] });
  await assert.rejects(service.proposeParlay("admin", "user1", {
    action: "remove-pick", parlayId: "p1", pickKey: "pick1"
  }), { status: 409 });
  saveParlay(db);
  await service.proposeParlay("admin", "user1", { action: "delete", parlayId: "p1" });
  const [notice] = await service.notices("user1");
  await service.retractNotice("admin", "user1", notice.id);
  await assert.rejects(service.claimProposal("user1", notice.id), { status: 409 });
});

test("account disable revokes sessions and plan changes invalidate the account cache", async () => {
  const { service, db, invalidated, updated, revoked } = fixture();
  assert.equal((await service.lookup("admin", "one@example.test")).uid, "user1");
  await service.setDisabled("admin", "user1", true);
  assert.deepEqual(updated, [["user1", { disabled: true }]]);
  assert.deepEqual(revoked, ["user1"]);
  await service.setSubscription("admin", "user1", "trial", "", 2_000_000);
  assert.equal(db.data.get("users/user1").trialEndsAtOverride, 2_000_000);
  assert.deepEqual(invalidated, ["user1", "user1"]);
  await assert.rejects(service.setDisabled("user1", "user1", true), { status: 400 });
  await assert.rejects(service.setSubscription("admin", "user1", "trial", "", 999_999), { status: 400 });
});

test("admin plan changes cannot override an active Stripe subscription or concurrent checkout", async () => {
  const { db, service } = fixture({ prepareStripePlanChange: async () => {} });
  db.data.set("users/user1", { stripeBilling: { subscriptionId: "sub_1", status: "active" } });
  await assert.rejects(service.setSubscription("admin", "user1", "expired", "", 0), /Cancel the Stripe subscription/);
  db.data.set("users/user1", { stripeBilling: { status: "canceled", checkout: { key: "pending" } } });
  await assert.rejects(service.setSubscription("admin", "user1", "trial", "", 2_000_000), /resolve any checkout/);
  db.data.set("users/user1", { stripeBilling: { subscriptionId: "sub_1", status: "canceled" } });
  await service.setSubscription("admin", "user1", "trial", "", 2_000_000);
  assert.equal(db.data.get("users/user1").trialEndsAtOverride, 2_000_000);
});

test("admin views reflect Stripe access without starting a new trial", async () => {
  const { db, service } = fixture({ prepareStripePlanChange: async () => {} });
  db.data.set("users/user1", { stripeBilling: { status: "past_due", plan: "monthly", periodEnd: 2_000_000 } });
  const account = await service.lookup("admin", "user1");
  assert.equal(account.subscription.status, "active");
  assert.equal(account.subscription.billingStatus, "past_due");
  assert.equal((await service.listUsers("admin", null)).users[0].subscriptionStatus, "active");
  assert.equal(db.data.get("users/user1").trialStartedAt, undefined);
});

test("customer directory returns paginated public account fields and audits access", async () => {
  const { db, service } = fixture();
  const first = await service.listUsers("admin", null);
  assert.deepEqual(first.users.map(user => user.uid), ["user1"]);
  assert.equal(first.nextPageToken, "next");
  assert.equal(first.users[0].email, "one@example.test");
  assert.equal(first.users[0].activity.status, "unknown");
  assert.equal(first.users[0].subscriptionStatus, "not-started");
  assert.deepEqual(await service.listUsers("admin", first.nextPageToken), { users: [], nextPageToken: null });
  await assert.rejects(service.listUsers("admin", "bad"), { status: 400 });
  assert.ok([...db.data.values()].some(entry => entry.action === "account.list" && entry.actor === "admin"));
});

test("directory and account report recent activity and subscription independently", async () => {
  const { db, service } = fixture();
  db.data.set("users/user1", { plan: "monthly", planUntil: 2_000_000 });
  db.data.set("presence/user1", { lastActiveAt: new Date(700_001).toISOString() });
  let user = (await service.listUsers("admin", null)).users[0];
  assert.equal(user.activity.status, "recent");
  assert.equal(user.activity.checkedAt, 1_000_000);
  assert.equal(user.subscriptionStatus, "active");
  const account = await service.lookup("admin", "user1");
  assert.deepEqual(account.activity, user.activity);
  db.data.set("presence/user1", { lastActiveAt: new Date(700_000).toISOString() });
  user = (await service.listUsers("admin", null)).users[0];
  assert.equal(user.activity.status, "not-recent");
  assert.equal(user.subscriptionStatus, "active");
  db.data.set("presence/user1", { lastActiveAt: new Date(1_000_001).toISOString() });
  assert.equal((await service.lookup("admin", "user1")).activity.status, "unknown");
  db.data.set("presence/user1", { lastActiveAt: "invalid" });
  assert.equal((await service.lookup("admin", "user1")).activity.status, "unknown");
});

test("customer lookup reports subscription status without starting a trial", async () => {
  const { db, service } = fixture();
  assert.equal((await service.lookup("admin", "user1")).subscription.status, "not-started");
  assert.equal(db.data.has("users/user1"), false);
  db.data.set("users/user1", { plan: "monthly", planUntil: 2_000_000 });
  let subscription = (await service.lookup("admin", "user1")).subscription;
  assert.equal(subscription.status, "active");
  assert.equal(subscription.plan, "monthly");
  db.data.set("users/user1", { trialStartedAt: 900_000, trialEndsAtOverride: 2_000_000 });
  subscription = (await service.lookup("admin", "user1")).subscription;
  assert.equal(subscription.status, "trial");
  assert.equal(subscription.trialEndsAt, 2_000_000);
  db.data.set("users/user1", { trialStartedAt: 900_000, trialEndsAtOverride: 1 });
  assert.equal((await service.lookup("admin", "user1")).subscription.status, "expired");
});

test("customer support history excludes other accounts and returns the newest requests", async () => {
  const { db, service } = fixture();
  for (let i = 0; i < 55; i++) db.data.set(`supportRequests/r${i}`, { uid: "user1", createdAt: i, message: `request ${i}` });
  db.data.set("supportRequests/other", { uid: "other", createdAt: 100, message: "Private" });
  const requests = await service.support("admin", "user1");
  assert.equal(requests.length, 50);
  assert.equal(requests[0].message, "request 54");
  assert.equal(requests.at(-1).message, "request 5");
  assert.ok(requests.every(item => item.uid === "user1"));
  await assert.rejects(service.support("admin", ""), { status: 400 });
  assert.ok([...db.data.values()].some(entry => entry.action === "support.list" && entry.target === "user1"));
});

test("customer workspace loads more accounts and isolates selected account details", async () => {
  class Element {
    constructor(id = "") { this.id = id; this.value = ""; this.children = []; this.events = {}; this.dataset = {}; this.hidden = false; this.disabled = false; this.textContent = ""; }
    setAttribute(name, value) { this[name] = value; }
    removeAttribute(name) { delete this[name]; }
    addEventListener(name, callback) { this.events[name] = callback; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; if (this.id === "parlay-select" || this.id === "proposal-pick") this.value = ""; }
    add(option) { this.children.push(option); }
    contains(child) { return this === child || this.children.some(item => item.contains?.(child)); }
    scrollIntoView() {}
    focus() { if (this.id === "account-name") assert.equal(elements["workspace-controls"].disabled, false); this.focused = true; }
    reset() {
      for (const id of ({ "notice-form": ["notice-text"], "chat-form": ["chat-text"], "proposal-form": ["proposal-name"], "subscription-form": ["subscription-until"] })[this.id] || []) elements[id].value = "";
    }
    fire(name) { this.events[name]({ preventDefault() {} }); }
  }
  const html = readFileSync(new URL("./admin.html", import.meta.url), "utf8");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
  const elements = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
  elements["inbox-panel"].hidden = true;
  elements["proposal-action"].value = "rename";
  for (const id of ["filter-access", "filter-plan", "filter-activity", "filter-support", "inbox-filter"]) elements[id].value = "all";
  elements["sort-users"].value = "loaded";
  const calls = [];
  let failSecondMessages = true, failSupportRefresh = false;
  const allRequests = [
    { id: "r1", uid: "u1", topic: "Help", status: "open", createdAt: 1, message: "First request" },
    { id: "r2", uid: "u2", topic: "Billing", status: "closed", createdAt: 2, message: "Second request" }
  ];
  const responses = {
    "/api/admin/users": { users: [{ uid: "u1", email: "one@example.test", disabled: false, activity: { status: "recent", checkedAt: 1_000_000, lastActiveAt: new Date(900_000).toISOString() }, subscriptionStatus: "active" }], nextPageToken: "page2" },
    "/api/admin/users?pageToken=page2": { users: [{ uid: "u2", email: "two@example.test", disabled: true, activity: { status: "unknown", checkedAt: 1_000_000 }, subscriptionStatus: "expired" }], nextPageToken: null }
  };
  const timers = new Map();
  const fetch = async (path, options = {}) => {
    const body = options.body && JSON.parse(options.body); calls.push([path, body]);
    if (path === "/api/admin/notifications?uid=u2" && failSecondMessages) {
      failSecondMessages = false;
      return { ok: false, status: 503, json: async () => ({ error: "Temporarily unavailable" }) };
    }
    if (path === "/api/admin/support" && failSupportRefresh) {
      return { ok: false, status: 503, json: async () => ({ error: "Support unavailable" }) };
    }
    let data = responses[path];
    if (path === "/api/admin/support") data = { requests: allRequests };
    if (path.startsWith("/api/admin/support-inbox?")) {
      const params = new URLSearchParams(path.split("?")[1]);
      const unread = allRequests.filter(item => !item.adminOpenedAt).length;
      if (params.get("summary")) data = { unread };
      else {
        const filter = params.get("filter");
        const requests = allRequests.filter(item => filter === "all" ||
          (filter === "unread" ? !item.adminOpenedAt : filter === "read" ? Boolean(item.adminOpenedAt) : item.status === filter));
        data = { unread, requests, total: requests.length, page: 1, pages: 1 };
      }
    }
    if (path === "/api/admin/support-open") {
      allRequests.find(item => item.id === body.id).adminOpenedAt = 1_000_000;
      data = { ok: true };
    }
    if (path === "/api/admin/support-status") {
      allRequests.find(item => item.id === body.id).status = body.status;
      data = { ok: true };
    }
    if (path === "/api/admin/user") data = { uid: body.query, email: `${body.query}@example.test`, disabled: false,
      subscription: { status: "trial" }, activity: { status: "not-recent", checkedAt: 1_000_000, lastActiveAt: new Date(700_000).toISOString() } };
    if (path.startsWith("/api/admin/parlays?")) data = { parlays: [{ parlay: { id: "p1", name: "Ticket", sportsbook: "fanduel" }, picks: [{
      name: path.includes("u1") ? "First pick" : "Second pick", stat: "TPTS", target: 100, side: "under",
      home: "Home", away: "Away", date: "2026-01-01T22:00:00Z", odds: { target: 100, price: 1.91 },
      displayStatus: { state: "live", outcome: "lost", current: 100 }
    }] }] };
    if (path.startsWith("/api/admin/support?")) {
      const uid = new URLSearchParams(path.split("?")[1]).get("uid");
      data = { requests: allRequests.filter(item => item.uid === uid) };
    }
    if (path.startsWith("/api/admin/notifications?")) data = { notifications: [] };
    if (path.startsWith("/api/admin/chat?")) data = { messages: [{ sender: "user", message: path.includes("u1") ? "<b>First chat</b>" : "Second chat", createdAt: 1 }] };
    assert.ok(data, `Unexpected request ${path}`);
    return { ok: true, json: async () => data };
  };
  runInNewContext(script, {
    document: { hidden: false, getElementById: id => elements[id], createElement: () => new Element(), addEventListener() {} },
    window: { setInterval(callback, interval) { timers.set(interval, callback); } }, URLSearchParams,
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    fetch, confirm: () => true, console
  });
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
  await settle();
  assert.equal(elements["user-list"].children.length, 1);
  assert.equal(elements["user-list"].children[0].children[2].textContent, "Active plan");
  assert.equal(elements["user-list"].children[0].children[3].children[0].textContent, "Recent activity");
  assert.equal(elements["load-more-users"].hidden, false);
  elements["load-more-users"].fire("click"); await settle();
  assert.equal(elements["user-list"].children.length, 2);
  assert.equal(elements["load-more-users"].hidden, true);
  assert.equal(elements["overview-total"].textContent, "2");
  assert.equal(elements["overview-recent"].textContent, "1");
  assert.equal(elements["overview-active"].textContent, "1");
  assert.equal(elements["overview-disabled"].textContent, "1");
  elements["sort-users"].value = "name-desc"; elements["sort-users"].fire("change");
  assert.equal(elements["user-list"].children[0].children[1].textContent, "Disabled");
  elements["sort-users"].value = "activity-asc"; elements["sort-users"].fire("change");
  assert.equal(elements["user-list"].children[0].children[1].textContent, "Enabled");
  elements["sort-users"].value = "loaded"; elements["sort-users"].fire("change");
  elements["quick-active"].fire("click");
  assert.equal(elements["user-list"].children.length, 1);
  elements["quick-recent"].fire("click");
  assert.equal(elements["filter-plan"].value, "all");
  assert.equal(elements["filter-activity"].value, "recent");
  elements["clear-filters"].fire("click");
  assert.equal(elements["user-list"].children.length, 2);
  elements["filter-access"].value = "disabled"; elements["filter-access"].fire("change");
  assert.equal(elements["user-list"].children.length, 1);
  assert.equal(elements["user-list"].children[0].children[1].textContent, "Disabled");
  elements["filter-plan"].value = "active"; elements["filter-plan"].fire("change");
  assert.equal(elements["user-list"].children.length, 0);
  assert.equal(elements["directory-empty"].hidden, false);
  elements["filter-access"].value = "all"; elements["filter-plan"].value = "all";
  elements["filter-activity"].value = "recent"; elements["filter-activity"].fire("change");
  assert.equal(elements["user-list"].children.length, 1);
  elements["filter-activity"].value = "all"; elements["filter-activity"].fire("change");
  elements["user-list"].children[0].children[5].children[0].fire("click"); await settle();
  assert.equal(elements["account-name"].textContent, "u1@example.test");
  assert.match(elements["account-activity"].textContent, /No recent activity/);
  assert.equal(elements["account-subscription-status"].textContent, "Trial");
  assert.equal(elements["overview-active"].textContent, "0");
  assert.equal(elements["user-list"].children[0].children[2].textContent, "Trial");
  assert.equal(elements["user-list"].children[0].children[3].children[0].textContent, "No recent activity");
  assert.equal(elements["account-name"].focused, true);
  let leg = elements["parlay-list"].children[0].children[2].children[0];
  assert.equal(leg.children[0].children[0].textContent, "First pick");
  assert.equal(leg.children[0].children[1].children[0].textContent, "Live");
  assert.equal(leg.children[0].children[1].children[1].textContent, "Missed");
  assert.match(leg.children[1].textContent, /Team total · Team total points · Under 99.5/);
  assert.match(leg.children[3].textContent, /Current: 100 · Saved odds: -110/);
  assert.equal(elements["support-list"].children[0].children[1].textContent, "First request");
  assert.equal(elements["chat-list"].children[0].children[1].textContent, "<b>First chat</b>");
  elements["notice-text"].value = "Draft for first customer";
  elements["subscription-until"].value = "2027-01-01T10:00";
  elements["user-list"].children[1].children[5].children[0].fire("click"); await settle();
  assert.equal(elements["account-name"].textContent, "u2@example.test");
  leg = elements["parlay-list"].children[0].children[2].children[0];
  assert.equal(leg.children[0].children[0].textContent, "Second pick");
  assert.equal(elements["support-list"].children[0].children[1].textContent, "Second request");
  assert.equal(elements["chat-list"].children[0].children[1].textContent, "Second chat");
  assert.equal(elements["notice-text"].value, "");
  assert.equal(elements["subscription-until"].value, "");
  assert.ok(calls.some(([path]) => path === "/api/admin/support?uid=u2"));
  assert.match(elements["notices-state"].textContent, /Temporarily unavailable/);
  assert.equal(elements.status.role, "alert");
  elements["load-notices"].fire("click"); await settle();
  assert.equal(elements["notices-state"].textContent, "No active messages or proposals.");
  elements["load-all-support"].fire("click"); await settle();
  assert.match(elements["all-support-state"].textContent, /2 loaded · 1 open · 1 closed/);
  elements["filter-support"].value = "open"; elements["filter-support"].fire("change");
  assert.equal(elements["all-support-list"].children.length, 1);
  assert.match(elements["all-support-list"].children[0].children[2].textContent, /u1/);
  elements["all-support-list"].children[0].children[4].fire("click"); await settle();
  assert.match(elements["all-support-state"].textContent, /0 shown · 2 loaded · 0 open · 2 closed/);
  failSupportRefresh = true;
  elements["load-all-support"].fire("click"); await settle();
  assert.match(elements["all-support-state"].textContent, /Refresh failed; data may be outdated/);
  assert.equal(elements.status.role, "alert");
  failSupportRefresh = false;
  elements["notice-text"].value = "Unsent customer response";
  elements["parlay-select"].value = "0";
  elements["proposal-name"].value = "Unsaved proposal";
  elements["subscription-until"].value = "2027-01-01T10:00";
  timers.get(60_000)(); await settle();
  assert.equal(elements["notice-text"].value, "Unsent customer response");
  assert.equal(elements["parlay-select"].value, "0");
  assert.equal(elements["proposal-name"].value, "Unsaved proposal");
  assert.equal(elements["subscription-until"].value, "2027-01-01T10:00");
  assert.match(elements["auto-refresh-state"].textContent, /Background check completed/);
  elements["inbox-button"].fire("click"); await settle();
  assert.equal(elements["inbox-list"].children.length, 2);
  elements["inbox-list"].children[1].children[0].fire("click"); await settle();
  assert.equal(elements["account-name"].textContent, "u2@example.test");
  assert.equal(elements["notice-text"].value, "Unsent customer response");
  assert.equal(elements["proposal-name"].value, "Unsaved proposal");
  assert.equal(elements["inbox-badge"].textContent, "1");
  assert.equal(elements["support-list"].children[0].dataset.requestId, "r2");
  assert.equal(elements["support-list"].children[0].focused, true);
});

test("deleting accounts reject new administrative writes and support requests", async () => {
  const { db, service } = fixture();
  saveParlay(db);
  db.data.get("users/user1").deleting = true;
  await assert.rejects(service.sendNotice("admin", "user1", "Hello"), { status: 409 });
  await assert.rejects(service.setSubscription("admin", "user1", "trial", "", 2_000_000), { status: 409 });
  await assert.rejects(service.proposeParlay("admin", "user1", { action: "delete", parlayId: "p1" }), { status: 409 });
  await assert.rejects(service.saveSupport("user1", "help", "A request"), { status: 409 });
  assert.equal([...db.data.keys()].some(path => path.startsWith("adminNotifications/") || path.startsWith("supportRequests/")), false);
});

test("account export includes only the user's support records and omits administrator identities", async () => {
  const { db, service } = fixture();
  await service.sendNotice("admin", "user1", "For user one");
  await service.saveSupport("user1", "help", "My request");
  db.data.set("supportRequests/other", { uid: "other", message: "Private" });
  db.data.set("adminAudit/other", { actor: "admin", target: "other", action: "private" });
  const result = await service.exportAccountData("user1");
  assert.equal(result.notifications.length, 1);
  assert.equal(result.supportRequests.length, 1);
  assert.equal(result.supportRequests[0].message, "My request");
  assert.equal(result.accountActions.length, 1);
  assert.equal(result.accountActions[0].action, "notification.sent");
  assert.equal("actor" in result.accountActions[0], false);
  assert.equal("target" in result.accountActions[0], false);
});

test("customer views identify complimentary administrator access without changing saved plans", async () => {
  const { db, service } = fixture({ isComplimentary: async uid => uid === "user1" });
  db.data.set("users/user1", { trialStartedAt: 1, plan: "", planUntil: 0 });
  const directory = await service.listUsers("admin", null);
  assert.equal(directory.users[0].subscriptionStatus, "active");
  const user = await service.lookup("admin", "user1");
  assert.equal(user.subscription.complimentary, true);
  assert.equal(user.subscription.plan, "administrator");
  assert.equal(db.data.get("users/user1").planUntil, 0);
});

test("manual reports require consent, remain account-owned and can be corrected or removed", async () => {
  const { db, service } = fixture();
  db.data.set("users/user1", {});
  db.data.set("users/user2", {});
  const reports = createPickReports(db);
  const report = {
    consent: true, pickKey: "event-player-points-20", sport: "basketball_nba", name: "Player",
    stat: "PTS", gameDate: "2026-12-01T00:00:00Z", target: 20, side: "over",
    outcome: "miss", observedValue: 19, explanation: "Possible limited playing time"
  };
  await assert.rejects(reports.save("user1", { ...report, consent: false }), { status: 400 });
  await assert.rejects(reports.save("user1", { ...report, observedValue: "19" }), { status: 400 });
  const first = await reports.save("user1", report);
  const corrected = await reports.save("user1", { ...report, outcome: "hit", observedValue: 20, explanation: "" });
  assert.equal(first.id, corrected.id);
  assert.equal((await reports.list("user1")).length, 1);
  assert.equal(db.data.get("users/user1").pickReportCount, 1);
  assert.equal((await reports.list("user1"))[0].outcome, "hit");
  assert.equal((await reports.list("user1"))[0].source, "user-reported");
  assert.deepEqual(await reports.list("user2"), []);
  await reports.remove("user2", first.id);
  assert.equal((await reports.list("user1")).length, 1);
  assert.equal((await service.exportAccountData("user1")).pickReports[0].id, first.id);
  assert.deepEqual((await service.exportAccountData("user2")).pickReports, []);
  await reports.remove("user1", first.id);
  assert.deepEqual(await reports.list("user1"), []);
  assert.equal(db.data.get("users/user1").pickReportCount, 0);
  db.data.set("users/user1", { pickReportCount: 1000 });
  await assert.rejects(reports.save("user1", report), { status: 409 });
  db.data.set("users/user1", { deleting: true });
  await assert.rejects(reports.save("user1", report), { status: 409 });
});

test("automatic archive captures only opted-in synced parlay selections and preserves distinct snapshots", async () => {
  const { db, service } = fixture();
  const trackerKey = "courtside.trackers.v1", parlayKey = "courtside.parlays.v1";
  const tennis = { name: "Player", sport: "tennis_atp", eventId: "event1", stat: "ML", target: "1", date: "2026-12-01T00:00:00Z", parlay: "p1", odds: { price: 2 }, result: "hit" };
  const nba = { name: "Other", sport: "basketball_nba", eventId: "event2", stat: "PTS", target: 20, side: "under", date: "2026-12-01T00:00:00Z", parlay: "p1" };
  const data = { [trackerKey]: JSON.stringify([tennis, nba]), [parlayKey]: JSON.stringify([{ id: "p1", name: "Private name" }]) };
  db.data.set("users/user1", { data });
  db.data.set("users/user2", { data });
  const archive = createParlayArchive(db);
  const source = readFileSync(new URL("./auth.mjs", import.meta.url), "utf8");
  const start = source.indexOf("export async function updateUserData(");
  const end = source.indexOf("// Writes the email", start);
  const context = {
    firebaseEnabled: true, firebase: async () => ({ db }), firebaseNames: new Map(), archiveSelections,
    pushDataKey: "courtside.push.v1", parlayAlertDataKey: "courtside.parlayAlerts.v1",
    parlayAlertTicketsKey: "courtside.parlayAlertTickets.v1", maxDataBytes: 1_000_000, Buffer,
    deletedUsers: new Set(), breakDataKey: "courtside.break.v1", breakUntil: () => 0, maxBreakMs: 31 * 86_400_000,
    httpError: (status, message) => Object.assign(new Error(message), { status })
  };
  runInNewContext(source.slice(start, end).replace("export ", ""), context);
  await context.updateUserData("user1", { data: { [trackerKey]: data[trackerKey] } });
  assert.deepEqual((await archive.list("user1")).entries, []);
  await archive.enable("user1");
  const first = (await archive.list("user1")).entries;
  assert.equal(first.length, 1);
  assert.ok(Number.isFinite(Date.parse(first[0].firstObservedAt)));
  assert.equal(first[0].legs.find(leg => leg.stat === "ML").target, 1);
  assert.equal(first[0].legs.find(leg => leg.stat === "PTS").side, "under");
  assert.equal(JSON.stringify(first).includes("odds"), false);
  assert.equal(JSON.stringify(first).includes("result"), false);
  assert.equal(JSON.stringify(first).includes("Private name"), false);
  await context.updateUserData("user1", { data: { [trackerKey]: JSON.stringify([nba, tennis]) } });
  assert.equal((await archive.list("user1")).entries.length, 1);
  assert.equal((await archive.list("user1")).entries[0].firstObservedAt, first[0].firstObservedAt);
  await context.updateUserData("user1", { data: { [trackerKey]: JSON.stringify([{ ...tennis, target: 2 }, nba]) } });
  await context.updateUserData("user1", { data: { [trackerKey]: "[]", [parlayKey]: "[]" } });
  assert.equal((await archive.list("user1")).entries.length, 2);
  assert.equal((await archive.list("user2")).entries.length, 0);
  await archive.enable("user2");
  assert.equal((await service.exportAccountData("user1")).parlayArchive.length, 2);
  assert.equal((await service.exportAccountData("user2")).parlayArchive.length, 1);
  const runTransaction = db.runTransaction;
  let transactionCount = 0;
  db.runTransaction = async callback => {
    if (++transactionCount === 2) throw new Error("Database unavailable");
    return runTransaction(callback);
  };
  await assert.rejects(archive.disableAndDelete("user1"), /Database unavailable/);
  assert.equal((await archive.list("user1")).deleting, true);
  await assert.rejects(archive.enable("user1"), { status: 409 });
  db.runTransaction = runTransaction;
  await archive.disableAndDelete("user1");
  assert.deepEqual((await archive.list("user1")).entries, []);
  assert.equal((await archive.list("user2")).entries.length, 1);
  await context.updateUserData("user1", { data });
  assert.deepEqual((await archive.list("user1")).entries, []);
  db.data.set("users/user1", { data, parlayArchiveEnabled: true, parlayArchiveCount: 1000 });
  await assert.rejects(context.updateUserData("user1", { data: { [trackerKey]: JSON.stringify([{ ...tennis, target: 3 }]) } }), { status: 409 });
  assert.equal(db.data.get("users/user1").data[trackerKey], data[trackerKey]);
  db.data.get("users/user1").deleting = true;
  await assert.rejects(archive.enable("user1"), { status: 409 });
  assert.throws(() => archiveSnapshots({ [trackerKey]: "invalid" }), { status: 400 });
  const singles = archiveSnapshots({ [trackerKey]: JSON.stringify([{ ...tennis, parlay: "" }, { ...nba, demo: true }]) });
  assert.equal(singles.length, 1);
  assert.equal(singles[0].parlayId, null);
  assert.equal(singles[0].legs[0].stat, "ML");
});

test("account deletion removes only that account's shared reports and archive", async () => {
  const { db } = fixture();
  db.data.set("users/user1", {});
  db.data.set("users/user2", {});
  db.data.set("pickReports/one", { uid: "user1" });
  db.data.set("pickReports/two", { uid: "user2" });
  db.data.set("parlayArchive/one", { uid: "user1" });
  db.data.set("parlayArchive/two", { uid: "user2" });
  db.data.set("supportChatMessages/one", { uid: "user1" });
  db.data.set("supportChatMessages/two", { uid: "user2" });
  db.recursiveDelete = async () => {};
  const source = readFileSync(new URL("./auth.mjs", import.meta.url), "utf8");
  const start = source.indexOf("export async function deleteAccount(");
  const end = source.indexOf("// A break taken in Settings", start);
  assert.ok(start >= 0 && end > start);
  const context = {
    firebaseEnabled: true, firebase: async () => ({ db, auth: { deleteUser: async () => {} } }),
    deletedUsers: new Set(), firebaseNames: new Map(), subscriptions: new Map(),
    lastReported: new Map(), lastAccountCheck: new Map(), setCookie: () => {}, console
  };
  runInNewContext(source.slice(start, end).replace("export ", ""), context);
  await context.deleteAccount("user1", {});
  assert.equal(db.data.has("pickReports/one"), false);
  assert.equal(db.data.has("pickReports/two"), true);
  assert.equal(db.data.has("parlayArchive/one"), false);
  assert.equal(db.data.has("parlayArchive/two"), true);
  assert.equal(db.data.has("supportChatMessages/one"), false);
  assert.equal(db.data.has("supportChatMessages/two"), true);
});
