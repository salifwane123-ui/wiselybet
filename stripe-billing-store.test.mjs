import { test } from "node:test";
import assert from "node:assert/strict";
import { createStripeBillingStore } from "./stripe-billing-store.mjs";

function database() {
  const data = new Map([["users/tester", {}]]);
  let queue = Promise.resolve();
  const ref = path => ({
    path,
    async get() {
      return { exists: data.has(path), data: () => structuredClone(data.get(path)) };
    }
  });
  return {
    data,
    collection: name => ({ doc: id => ref(`${name}/${id}`) }),
    runTransaction(fn) {
      const task = queue.then(async () => {
        const writes = [];
        const tx = {
          get: doc => doc.get(),
          set(doc, value, options) {
            writes.push(() => data.set(doc.path, options?.merge
              ? { ...data.get(doc.path), ...structuredClone(value) } : structuredClone(value)));
          },
          delete(doc) { writes.push(() => data.delete(doc.path)); }
        };
        const result = await fn(tx);
        for (const write of writes) write();
        return result;
      });
      queue = task.then(() => undefined, () => undefined);
      return task;
    }
  };
}

test("concurrent checkout attempts share one durable reservation", async () => {
  const db = database();
  let id = 0;
  const store = createStripeBillingStore({ db, now: () => 1000, random: () => (++id).toString(16).padStart(32, "0") });
  const input = { plan: "monthly", priceId: "price_month", trialEnd: 2000 };
  const [first, second] = await Promise.all([store.reserveCheckout("tester", input), store.reserveCheckout("tester", input)]);
  assert.deepEqual(first, second);
  assert.equal(await store.findUser(first.reference), "tester");
  await assert.rejects(store.reserveCheckout("tester", { ...input, plan: "yearly" }), /different checkout/);
  await store.recordCheckout("tester", first.key, "cs_test_1");
  assert.equal(db.data.get("users/tester").stripeBilling.checkout.sessionId, "cs_test_1");
  await assert.rejects(store.recordCheckout("tester", first.key, "cs_test_other"), /Conflicting/);
  await assert.rejects(store.removeReference(first.reference, "other"), /ownership/);
  await store.removeReference(first.reference, "tester");
  assert.equal(await store.findUser(first.reference), null);
});

test("deletion blocks new reservations while allowing an in-flight checkout to be recorded", async () => {
  const db = database();
  const store = createStripeBillingStore({ db });
  const input = { plan: "monthly", priceId: "price_month", trialEnd: 0 };
  const reservation = await store.reserveCheckout("tester", input);
  await store.markDeleting("tester");
  await assert.rejects(store.reserveCheckout("tester", input), /deletion/);
  assert.deepEqual(await store.recordCheckout("tester", reservation.key, "cs_test_1"), { deleting: true });
  db.data.delete("users/tester");
  await assert.rejects(store.recordCheckout("tester", reservation.key, "cs_test_1"), /no longer available/);
});

test("older reconciliation results cannot overwrite a newer applied result", async () => {
  const db = database();
  const store = createStripeBillingStore({ db });
  const reservation = await store.reserveCheckout("tester", { plan: "monthly", priceId: "price_month", trialEnd: 0 });
  const first = await store.beginReconcile("tester", reservation.reference);
  const second = await store.beginReconcile("tester", reservation.reference);
  const subscription = { id: "sub_1", customerId: "cus_1", status: "canceled", plan: "monthly", periodEnd: 0, cancelAtPeriodEnd: false };
  assert.equal(await store.finishReconcile("tester", reservation.reference, second, subscription), true);
  assert.equal(await store.finishReconcile("tester", reservation.reference, first, { ...subscription, status: "active" }), false);
  assert.equal(db.data.get("users/tester").stripeBilling.status, "canceled");
  await assert.rejects(store.beginReconcile("tester", "other"), /ownership/);
});

test("a late old-subscription reconciliation cannot replace a newer terminal subscription", async () => {
  const db = database();
  const store = createStripeBillingStore({ db });
  const reservation = await store.reserveCheckout("tester", { plan: "monthly", priceId: "price_month", trialEnd: 0 });
  const subscription = { id: "sub_old", customerId: "cus_1", status: "canceled", plan: "monthly", periodEnd: 0, cancelAtPeriodEnd: false };
  await store.finishReconcile("tester", reservation.reference, await store.beginReconcile("tester", reservation.reference), subscription);
  const newer = await store.beginReconcile("tester", reservation.reference);
  const older = await store.beginReconcile("tester", reservation.reference);
  assert.equal(await store.finishReconcile("tester", reservation.reference, newer, { ...subscription, id: "sub_new" }), true);
  assert.equal(await store.finishReconcile("tester", reservation.reference, older, subscription), false);
  assert.equal(db.data.get("users/tester").stripeBilling.subscriptionId, "sub_new");
});

test("uncertain checkout beyond the idempotency window is not retried automatically", async () => {
  const db = database();
  let time = 0;
  const store = createStripeBillingStore({ db, now: () => time });
  const input = { plan: "monthly", priceId: "price_month", trialEnd: 0 };
  await store.reserveCheckout("tester", input);
  time += 23 * 60 * 60_000;
  await assert.rejects(store.reserveCheckout("tester", input), /needs review/);
  const key = db.data.get("users/tester").stripeBilling.checkout.key;
  await store.recordCheckout("tester", key, "cs_test_1");
  assert.equal((await store.reserveCheckout("tester", input)).sessionId, "cs_test_1");
});

test("checkout cannot start with an outdated access end", async () => {
  const db = database();
  db.data.set("users/tester", { planUntil: 900_000 });
  const store = createStripeBillingStore({ db, now: () => 1000 });
  const input = { plan: "monthly", priceId: "price_month", trialEnd: 800 };
  await assert.rejects(store.reserveCheckout("tester", input), /access changed/);
  assert.equal((await store.reserveCheckout("tester", { ...input, trialEnd: 900 })).trialEnd, 900);
});

test("deletion creates a marker even when the account has no billing document", async () => {
  const db = database();
  db.data.delete("users/tester");
  const store = createStripeBillingStore({ db });
  assert.deepEqual(await store.markDeleting("tester"), {});
  assert.equal(db.data.get("users/tester").deleting, true);
  await assert.rejects(store.reserveCheckout("tester", { plan: "monthly", priceId: "price_month", trialEnd: 0 }), /deletion/);
});
