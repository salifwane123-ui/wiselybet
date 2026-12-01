import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdminService } from "./admin.mjs";

function fakeDatabase() {
  const data = new Map();
  let sequence = 0;
  const copy = value => value === undefined ? undefined : structuredClone(value);
  function doc(path) {
    return {
      path, id: path.split("/").pop(),
      collection: name => collection(`${path}/${name}`),
      get: async () => ({ exists: data.has(path), data: () => copy(data.get(path)), ref: doc(path) }),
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
      set(ref, value, options) { writes.push(() => data.set(ref.path, options?.merge ? { ...data.get(ref.path), ...copy(value) } : copy(value))); },
      update(ref, value) { writes.push(() => data.set(ref.path, { ...data.get(ref.path), ...copy(value) })); },
      delete(ref) { writes.push(() => data.delete(ref.path)); },
      get: ref => ref.get(),
      commit: async () => { for (const write of writes) write(); }
    };
  }
  return {
    data, collection, batch: writer,
    async runTransaction(fn) { const transaction = writer(); const result = await fn(transaction); await transaction.commit(); return result; }
  };
}
function fixture() {
  const db = fakeDatabase(), invalidated = [], updated = [], revoked = [];
  const users = new Map([["user1", { uid: "user1", email: "one@example.test", disabled: false }]]);
  const missing = () => Object.assign(new Error("not found"), { code: "auth/user-not-found" });
  const auth = {
    async getUser(uid) { if (!users.has(uid)) throw missing(); return users.get(uid); },
    async getUserByEmail(email) { const user = [...users.values()].find(item => item.email === email); if (!user) throw missing(); return user; },
    async updateUser(uid, update) { updated.push([uid, update]); Object.assign(users.get(uid), update); },
    async revokeRefreshTokens(uid) { revoked.push(uid); }
  };
  const service = createAdminService({ auth, db, invalidateAccountCaches: uid => invalidated.push(uid), now: () => 1_000_000 });
  return { db, service, invalidated, updated, revoked };
}
const original = { parlay: { id: "p1", name: "Ticket" }, picks: [{ key: "pick1", parlay: "p1", name: "Player", stat: "PTS", target: 20 }] };
function saveParlay(db, data = original) {
  db.data.set("users/user1", { data: { "courtside.parlays.v1": JSON.stringify([data.parlay]), "courtside.trackers.v1": JSON.stringify(data.picks) } });
}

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
