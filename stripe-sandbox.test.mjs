import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createStripeSandbox } from "./stripe-sandbox.mjs";

test("sandbox checkout deduplicates sessions, applies authoritative webhooks, and cancels on deletion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wiselybet-stripe-test-"));
  const calls = [], sessions = new Map(), subscriptions = new Map();
  let latestParams;
  const client = {
    prices: { async create(params) { calls.push("price"); return { id: `price_${params.recurring.interval}` }; } },
    checkout: { sessions: {
      async create(params) {
        calls.push("checkout"); latestParams = params;
        const session = { id: "cs_test_1", url: "https://checkout.stripe.com/test", status: "open" };
        sessions.set(session.id, session); return session;
      },
      async retrieve(id) { return sessions.get(id); },
      async expire(id) { calls.push("expire"); sessions.get(id).status = "expired"; }
    } },
    subscriptions: {
      async retrieve(id) { return subscriptions.get(id); },
      async cancel(id) { calls.push("cancel"); subscriptions.get(id).status = "canceled"; }
    },
    billingPortal: { sessions: { async create() { return { url: "https://billing.stripe.com/test" }; } } },
    webhooks: { constructEvent(raw, signature) {
      if (signature !== "valid") throw new Error("bad signature");
      return JSON.parse(raw.toString());
    } }
  };
  const billing = createStripeSandbox({ client, dataDir: dir, secret: "whsec_test", port: 3000 });
  try {
    const trialEndsAt = Date.now() + 7 * 86400_000;
    const [first, second] = await Promise.all([
      billing.sandboxCheckout("tester", "monthly", { trialEndsAt }),
      billing.sandboxCheckout("tester", "monthly", { trialEndsAt })
    ]);
    assert.equal(first.url, second.url);
    assert.deepEqual(calls, ["price", "checkout"]);
    assert.equal(latestParams.subscription_data.trial_end, Math.ceil(trialEndsAt / 1000));
    const reference = latestParams.subscription_data.metadata.sandboxReference;
    sessions.get("cs_test_1").status = "complete";
    sessions.get("cs_test_1").subscription = "sub_1";
    subscriptions.set("sub_1", { id: "sub_1", customer: "cus_1", status: "active",
      metadata: { sandboxReference: reference }, items: { data: [{ price: { id: "price_month" }, current_period_end: 2000000000 }] } });
    const event = Buffer.from(JSON.stringify({ type: "customer.subscription.updated", livemode: false, data: { object: { id: "sub_1" } } }));
    await assert.rejects(billing.sandboxWebhook(event, "invalid"), /signature/);
    assert.equal((await billing.sandboxEntitlement("tester")).status, "active", "completed checkout recovers without a webhook");
    await billing.sandboxWebhook(event, "valid");
    assert.equal((await billing.sandboxEntitlement("tester")).status, "active");
    await assert.rejects(billing.sandboxCheckout("tester", "yearly", {}), /already exists/);
    subscriptions.get("sub_1").status = "past_due";
    await billing.sandboxWebhook(event, "valid");
    assert.equal((await billing.sandboxEntitlement("tester")).billingStatus, "past_due");
    subscriptions.get("sub_1").cancel_at = 2000000000;
    await billing.sandboxWebhook(event, "valid");
    assert.equal((await billing.sandboxEntitlement("tester")).cancelAtPeriodEnd, true);
    subscriptions.get("sub_1").cancel_at = 1900000000;
    await billing.sandboxWebhook(event, "valid");
    assert.equal((await billing.sandboxEntitlement("tester")).cancelAtPeriodEnd, false);
    await billing.sandboxDelete("tester");
    assert.ok(calls.includes("cancel"));
    assert.equal(await billing.sandboxEntitlement("tester"), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("sandbox reconciles a missed cancellation instead of keeping stale access", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wiselybet-stripe-test-"));
  const file = join(dir, "stripe-sandbox.json");
  const state = { prices: { monthly: "price_month" }, users: {
    tester: { reference: "ref", subscriptionId: "sub_1", status: "past_due", plan: "monthly", checkedAt: 1 }
  } };
  await writeFile(file, JSON.stringify(state));
  const subscription = { id: "sub_1", customer: "cus_1", status: "canceled",
    metadata: { sandboxReference: "ref" }, items: { data: [{ price: { id: "price_month" } }] } };
  const billing = createStripeSandbox({ client: { subscriptions: { async retrieve() { return subscription; } } }, dataDir: dir });
  try {
    assert.equal(await billing.sandboxEntitlement("tester"), null);
    assert.equal(JSON.parse(await readFile(file, "utf8")).users.tester.status, "canceled");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("sandbox does not charge before an existing short trial ends", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wiselybet-stripe-test-"));
  const billing = createStripeSandbox({ client: {}, dataDir: dir });
  try {
    await assert.rejects(billing.sandboxCheckout("tester", "monthly", { trialEndsAt: Date.now() + 3600_000 }), /after it expires/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("sandbox deletion invalidates queued checkout before it can create a session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wiselybet-stripe-test-"));
  let releaseDeletion;
  let deletionStarted;
  const started = new Promise(resolve => { deletionStarted = resolve; });
  const gate = new Promise(resolve => { releaseDeletion = resolve; });
  let signedIn = true;
  const billing = createStripeSandbox({ client: {}, dataDir: dir });
  try {
    const deletion = billing.sandboxDelete("tester", async () => {
      deletionStarted();
      await gate;
      signedIn = false;
    });
    await started;
    const checkout = billing.sandboxCheckout("tester", "monthly", {}, async () => signedIn);
    releaseDeletion();
    await deletion;
    await assert.rejects(checkout, /sign in again/);
  } finally {
    releaseDeletion();
    await rm(dir, { recursive: true, force: true });
  }
});
