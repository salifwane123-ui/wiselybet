import { test } from "node:test";
import assert from "node:assert/strict";
import { createStripeBilling } from "./stripe-billing.mjs";

function fixture() {
  const data = new Map([["users/tester", {}]]);
  let queue = Promise.resolve();
  const doc = path => ({
    path,
    async get() { return { exists: data.has(path), data: () => structuredClone(data.get(path)) }; }
  });
  const db = {
    data,
    collection: name => ({ doc: id => doc(`${name}/${id}`) }),
    runTransaction(fn) {
      const task = queue.then(async () => {
        const writes = [];
        const result = await fn({
          get: ref => ref.get(),
          set: (ref, value, options) => writes.push(() => data.set(ref.path, options?.merge
            ? { ...data.get(ref.path), ...structuredClone(value) } : structuredClone(value))),
          delete: ref => writes.push(() => data.delete(ref.path))
        });
        for (const write of writes) write();
        return result;
      });
      queue = task.then(() => undefined, () => undefined);
      return task;
    }
  };
  const sessions = new Map(), subscriptions = new Map();
  let count = 0, params;
  const stripe = {
    prices: { async retrieve(id) { return { livemode: false, active: true, currency: "usd",
      unit_amount: id === "price_month" ? 999 : 7999, billing_scheme: "per_unit",
      recurring: { interval: id === "price_month" ? "month" : "year", interval_count: 1 } }; } },
    checkout: { sessions: {
      async create(input, options) {
        params = input;
        if (!sessions.has(options.idempotencyKey)) {
          count++;
          sessions.set(options.idempotencyKey, { id: `cs_test_${count}`, livemode: false, status: "open", url: "https://checkout.stripe.com/test" });
        }
        return sessions.get(options.idempotencyKey);
      },
      async retrieve(id) { return [...sessions.values()].find(session => session.id === id); },
      async expire(id) { const session = [...sessions.values()].find(item => item.id === id); session.status = "expired"; return session; }
    } },
    subscriptions: {
      async retrieve(id) { return structuredClone(subscriptions.get(id)); },
      async cancel(id) { subscriptions.get(id).status = "canceled"; }
    },
    billingPortal: { sessions: { async create() { return { url: "https://billing.stripe.com/test" }; } } },
    webhooks: { constructEvent(raw, signature) {
      if (signature !== "valid") throw new Error("invalid");
      return JSON.parse(raw.toString());
    } }
  };
  const billing = createStripeBilling({ db, stripe, prices: { monthly: "price_month", yearly: "price_year" },
    webhookSecret: "whsec_test", baseUrl: "http://127.0.0.1:3000", liveMode: false });
  return { billing, db, stripe, sessions, subscriptions, get count() { return count; }, get params() { return params; } };
}

test("checkout is idempotent and only a verified subscription grants access", async () => {
  const f = fixture();
  const trialEndsAt = Date.now() + 7 * 86400_000;
  const [first, second] = await Promise.all([
    f.billing.checkout("tester", "monthly", { trialEndsAt }),
    f.billing.checkout("tester", "monthly", { trialEndsAt })
  ]);
  assert.equal(first.url, second.url);
  assert.equal(f.count, 1);
  assert.equal(f.params.subscription_data.trial_end, Math.ceil(trialEndsAt / 1000));
  assert.equal(await f.billing.entitlement("tester"), null);
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const session = [...f.sessions.values()][0];
  session.status = "complete";
  session.subscription = "sub_1";
  f.subscriptions.set("sub_1", { id: "sub_1", livemode: false, customer: "cus_1", status: "trialing",
    metadata: { wiselybetReference: reference },
    items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } });
  const event = Buffer.from(JSON.stringify({ type: "customer.subscription.updated", livemode: false,
    data: { object: { id: "sub_1", metadata: { wiselybetReference: reference } } } }));
  await assert.rejects(f.billing.webhook(event, "invalid"), /signature/);
  await f.billing.webhook(event, "valid");
  assert.equal((await f.billing.entitlement("tester")).billingStatus, "trialing");
  assert.equal((await f.billing.portal("tester")).url, "https://billing.stripe.com/test");
  await assert.rejects(f.billing.checkout("tester", "monthly", {}), /already exists/);
});

test("reconciliation recovers a resubscription when its webhook was missed", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const first = [...f.sessions.values()][0];
  first.status = "complete";
  first.subscription = "sub_old";
  const record = { livemode: false, customer: "cus_1", metadata: { wiselybetReference: reference },
    items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } };
  f.subscriptions.set("sub_old", { ...record, id: "sub_old", status: "canceled" });
  const event = Buffer.from(JSON.stringify({ type: "customer.subscription.updated", livemode: false,
    data: { object: { id: "sub_old", metadata: { wiselybetReference: reference } } } }));
  await f.billing.webhook(event, "valid");
  await assert.rejects(f.billing.checkout("tester", "monthly", {}), /start checkout again/);
  await f.billing.checkout("tester", "monthly", {});
  const second = [...f.sessions.values()][1];
  second.status = "complete";
  second.subscription = "sub_new";
  f.subscriptions.set("sub_new", { ...record, id: "sub_new", status: "active" });
  f.db.data.get("users/tester").stripeBilling.checkedAt = 0;
  assert.equal((await f.billing.entitlement("tester")).billingStatus, "active");
  assert.equal(f.db.data.get("users/tester").stripeBilling.subscriptionId, "sub_new");
});

test("late webhooks from an old subscription cannot replace a newer subscription", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const first = [...f.sessions.values()][0];
  first.status = "complete";
  first.subscription = "sub_old";
  const record = { livemode: false, customer: "cus_1", metadata: { wiselybetReference: reference },
    items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } };
  const event = id => Buffer.from(JSON.stringify({ type: "customer.subscription.updated", livemode: false,
    data: { object: { id, metadata: { wiselybetReference: reference } } } }));
  f.subscriptions.set("sub_old", { ...record, id: "sub_old", status: "canceled" });
  await f.billing.webhook(event("sub_old"), "valid");
  await assert.rejects(f.billing.checkout("tester", "monthly", {}), /start checkout again/);
  await f.billing.checkout("tester", "monthly", {});
  const second = [...f.sessions.values()][1];
  second.status = "complete";
  second.subscription = "sub_new";
  f.subscriptions.set("sub_new", { ...record, id: "sub_new", status: "canceled" });
  const generation = f.db.data.get("users/tester").stripeBilling.reconcileGeneration;
  await f.billing.webhook(event("sub_old"), "valid");
  assert.equal(f.db.data.get("users/tester").stripeBilling.reconcileGeneration, generation);
  await f.billing.webhook(event("sub_new"), "valid");
  await f.billing.webhook(event("sub_old"), "valid");
  assert.equal(f.db.data.get("users/tester").stripeBilling.subscriptionId, "sub_new");
});

test("deletion expires an open checkout before deleting the account", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  await f.billing.deleteAccount("tester", async () => { f.db.data.delete("users/tester"); });
  assert.equal([...f.sessions.values()][0].status, "expired");
  assert.equal(f.db.data.has("users/tester"), false);
  assert.equal([...f.db.data.keys()].some(key => key.startsWith("stripeBillingReferences/")), false);
});

test("deletion cancels a completed subscription before deleting the account", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const session = [...f.sessions.values()][0];
  session.status = "complete";
  session.subscription = "sub_1";
  f.subscriptions.set("sub_1", { id: "sub_1", livemode: false, status: "active", metadata: { wiselybetReference: reference } });
  await f.billing.deleteAccount("tester", async () => {
    assert.equal(f.subscriptions.get("sub_1").status, "canceled");
    f.db.data.delete("users/tester");
  });
});

test("checkout rejects incorrect Stripe prices and short existing access", async () => {
  const f = fixture();
  f.stripe.prices.retrieve = async () => ({ livemode: false, active: true, currency: "usd", unit_amount: 1,
    billing_scheme: "per_unit", recurring: { interval: "month", interval_count: 1 } });
  await assert.rejects(f.billing.checkout("tester", "monthly", {}), /pricing/);
  const g = fixture();
  await assert.rejects(g.billing.checkout("tester", "monthly", { trialEndsAt: Date.now() + 3600_000 }), /after it expires/);
  assert.equal(g.count, 0);
});

test("a failed subscription cancellation leaves the account locked for a safe retry", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const session = [...f.sessions.values()][0];
  session.status = "complete";
  session.subscription = "sub_1";
  f.subscriptions.set("sub_1", { id: "sub_1", livemode: false, status: "active", metadata: { wiselybetReference: reference } });
  const cancel = f.stripe.subscriptions.cancel;
  f.stripe.subscriptions.cancel = async () => { throw new Error("Stripe unavailable"); };
  let deleted = false;
  await assert.rejects(f.billing.deleteAccount("tester", async () => { deleted = true; }), /unavailable/);
  assert.equal(deleted, false);
  await assert.rejects(f.billing.checkout("tester", "monthly", {}), /deletion/);
  f.stripe.subscriptions.cancel = cancel;
  await f.billing.deleteAccount("tester", async () => { deleted = true; });
  assert.equal(deleted, true);
});

test("admin plan changes require Stripe checkout and subscription to be resolved", async () => {
  const f = fixture();
  await f.billing.checkout("tester", "monthly", {});
  await assert.rejects(f.billing.prepareAdminPlanChange("tester"), /open Stripe checkout/);
  const reference = f.params.subscription_data.metadata.wiselybetReference;
  const session = [...f.sessions.values()][0];
  session.status = "complete";
  session.subscription = "sub_1";
  f.subscriptions.set("sub_1", { id: "sub_1", livemode: false, customer: "cus_1", status: "active",
    metadata: { wiselybetReference: reference },
    items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } });
  await assert.rejects(f.billing.prepareAdminPlanChange("tester"), /Cancel the Stripe subscription/);
  f.subscriptions.get("sub_1").status = "canceled";
  await f.billing.prepareAdminPlanChange("tester");
  assert.equal(f.db.data.get("users/tester").stripeBilling.checkout, null);
  assert.equal(f.db.data.get("users/tester").stripeBilling.status, "canceled");
});
