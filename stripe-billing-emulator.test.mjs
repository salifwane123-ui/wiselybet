import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createStripeBillingStore } from "./stripe-billing-store.mjs";
import { createStripeBilling } from "./stripe-billing.mjs";

test("Firestore emulator serializes checkout and deletion across independent billing stores", async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8187") {
    throw new Error("This test requires the isolated Firestore emulator on 127.0.0.1:8187.");
  }
  const projectId = "demo-wiselybet-test";
  const app = initializeApp({ projectId }, `billing-test-${randomBytes(8).toString("hex")}`);
  const db = getFirestore(app);
  const uid = `test-${randomBytes(8).toString("hex")}`;
  const ref = db.collection("users").doc(uid);
  let reference;
  try {
    await ref.set({});
    const stores = Array.from({ length: 5 }, () => createStripeBillingStore({ db }));
    const input = { plan: "monthly", priceId: "price_month", trialEnd: 0 };
    const reservations = await Promise.all(stores.map(store => store.reserveCheckout(uid, input)));
    assert.equal(new Set(reservations.map(item => item.key)).size, 1);
    reference = reservations[0].reference;
    await stores[0].markDeleting(uid);
    await assert.rejects(stores[1].reserveCheckout(uid, input), { status: 409 });
    assert.deepEqual(await stores[2].recordCheckout(uid, reservations[0].key, "cs_test_1"), { deleting: true });
    assert.equal((await ref.get()).data().stripeBilling.checkout.sessionId, "cs_test_1");
    await stores[3].removeReference(reference, uid);
    reference = undefined;
  } finally {
    if (reference) await db.collection("stripeBillingReferences").doc(reference).delete();
    await ref.delete();
    await deleteApp(app);
  }
});

test("Firestore emulator persists verified billing state and cancellation before deletion", async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8187") {
    throw new Error("This test requires the isolated Firestore emulator on 127.0.0.1:8187.");
  }
  const app = initializeApp({ projectId: "demo-wiselybet-test" }, `billing-test-${randomBytes(8).toString("hex")}`);
  const db = getFirestore(app);
  const uid = `test-${randomBytes(8).toString("hex")}`;
  const ref = db.collection("users").doc(uid);
  let reference;
  const session = { id: "cs_test_1", livemode: false, status: "open", url: "https://checkout.stripe.com/test" };
  let subscription;
  const stripe = {
    prices: { async retrieve() { return { livemode: false, active: true, currency: "usd", unit_amount: 999,
      billing_scheme: "per_unit", recurring: { interval: "month", interval_count: 1 } }; } },
    checkout: { sessions: {
      async create(params) { reference = params.subscription_data.metadata.wiselybetReference; return session; },
      async retrieve() { return session; },
      async expire() { session.status = "expired"; return session; }
    } },
    subscriptions: {
      async retrieve() { return subscription; },
      async cancel() { subscription.status = "canceled"; }
    },
    webhooks: { constructEvent(raw, signature) {
      if (signature !== "valid") throw new Error("invalid");
      return JSON.parse(raw.toString());
    } }
  };
  const billing = createStripeBilling({ db, stripe, prices: { monthly: "price_month" }, webhookSecret: "whsec_test",
    baseUrl: "http://127.0.0.1:3000", liveMode: false });
  try {
    await ref.set({});
    await billing.checkout(uid, "monthly", {});
    session.status = "complete";
    session.subscription = "sub_1";
    subscription = { id: "sub_1", customer: "cus_1", livemode: false, status: "active",
      metadata: { wiselybetReference: reference },
      items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } };
    const event = Buffer.from(JSON.stringify({ type: "customer.subscription.updated", livemode: false,
      data: { object: { id: "sub_1", metadata: { wiselybetReference: reference } } } }));
    await billing.webhook(event, "valid");
    assert.equal((await billing.entitlement(uid)).status, "active");
    await billing.deleteAccount(uid, async () => {
      assert.equal(subscription.status, "canceled");
      await ref.delete();
    });
    assert.equal((await db.collection("stripeBillingReferences").doc(reference).get()).exists, false);
    reference = undefined;
  } finally {
    if (reference) await db.collection("stripeBillingReferences").doc(reference).delete();
    await ref.delete();
    await deleteApp(app);
  }
});
