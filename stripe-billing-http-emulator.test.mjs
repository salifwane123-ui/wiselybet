import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import Stripe from "stripe";

test("billing HTTP routes work with isolated Firebase emulators and optional Stripe test checkout", async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8187" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9197") {
    throw new Error("This test requires the isolated Firebase emulators.");
  }
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const projectId = "demo-wiselybet-test";
  const app = initializeApp({ projectId }, `http-billing-${randomBytes(8).toString("hex")}`);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const email = `test-${randomBytes(8).toString("hex")}@example.test`;
  const password = randomBytes(18).toString("hex");
  const testKey = process.env.STRIPE_TEST_SECRET_KEY || "";
  if (testKey && !/^(sk|rk)_test_/.test(testKey)) throw new Error("Only a Stripe test key is allowed.");
  const stripe = testKey ? new Stripe(testKey) : null;
  const monthlyPrice = stripe
    ? JSON.parse(await readFile(process.env.STRIPE_SANDBOX_STATE_FILE, "utf8")).prices.monthly
    : "price_month";
  if (!/^price_/.test(monthlyPrice)) throw new Error("The Stripe test monthly price is missing.");
  const paymentFailure = process.env.STRIPE_TEST_PAYMENT_FAILURE === "1";
  if (paymentFailure && !stripe) throw new Error("Payment failure testing requires a Stripe test key.");
  const checkoutLinkFile = process.env.STRIPE_TEST_CHECKOUT_LINK_FILE;
  if (checkoutLinkFile && !stripe) throw new Error("Checkout testing requires a Stripe test key.");
  const stripeCli = process.env.STRIPE_TEST_CLI_PATH;
  if (stripeCli && !stripe) throw new Error("Webhook forwarding requires a Stripe test key.");
  let uid, server, listener, checkoutId, reference, customerId, subscriptionId, clockId, checkoutBridge;
  try {
    uid = (await auth.createUser({ email, password, emailVerified: true })).uid;
    const login = await fetch("http://127.0.0.1:9197/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    assert.equal(login.status, 200);
    const { idToken } = await login.json();
    let webhookSecret = "whsec_placeholder";
    if (stripeCli) {
      listener = spawn(stripeCli, ["listen", "--config", join(dirname(stripeCli), "config.toml"),
        "--events", "customer.subscription.created,customer.subscription.updated,customer.subscription.deleted",
        "--forward-to", `${base}/api/stripe/webhook`],
      { env: { ...process.env, STRIPE_API_KEY: testKey, STRIPE_CLI_TELEMETRY_OPTOUT: "1" }, stdio: ["ignore", "pipe", "pipe"] });
      let listenerOutput = "";
      listener.stdout.on("data", chunk => { listenerOutput += chunk; });
      listener.stderr.on("data", chunk => { listenerOutput += chunk; });
      let secret;
      for (let i = 0; i < 300; i++) {
        if (listener.exitCode !== null) throw new Error("Stripe test webhook listener exited before starting.");
        secret = listenerOutput.match(/whsec_[A-Za-z0-9]+/)?.[0];
        if (secret) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!secret) throw new Error("Stripe test webhook listener did not become ready.");
      webhookSecret = secret;
    }
    const env = {
      ...process.env, HOST: "127.0.0.1", PORT: String(port), NODE_ENV: "test",
      FIREBASE_KEY_JSON: "{}", FIREBASE_WEB_JSON: JSON.stringify({ apiKey: "demo", projectId, authDomain: "localhost", appId: "demo" }),
      STRIPE_SANDBOX: "", STRIPE_BILLING_MODE: "test", STRIPE_SECRET_KEY: testKey || "sk_test_placeholder",
      STRIPE_WEBHOOK_SECRET: webhookSecret, STRIPE_MONTHLY_PRICE_ID: monthlyPrice,
      STRIPE_YEARLY_PRICE_ID: "price_year", STRIPE_TRIAL_CUTOFF: new Date(Date.now() - 60_000).toISOString(),
      PUBLIC_BASE_URL: base, ADMIN_CONSOLE_ENABLED: "0", SMTP_USER: "", SMTP_PASS: "", VAPID_PUBLIC: "", VAPID_PRIVATE: ""
    };
    server = spawn(process.execPath, ["server.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    server.stdout.on("data", chunk => { output += chunk; });
    server.stderr.on("data", chunk => { output += chunk; });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error(`Test server exited before starting: ${output}`);
      if (await fetch(`${base}/healthz`).then(response => response.ok, () => false)) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "isolated server started");
    const signIn = await fetch(`${base}/api/auth/firebase`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken })
    });
    assert.equal(signIn.status, 200, await signIn.clone().text());
    const cookie = (signIn.headers.get("set-cookie") || "").split(";")[0];
    assert.ok(cookie.startsWith("wb_session="));
    const subscription = await fetch(`${base}/api/subscription`, { headers: { Cookie: cookie } });
    assert.equal(subscription.status, 200);
    const trial = await subscription.json();
    assert.equal(trial.status, "trial");
    assert.equal(trial.billingProvider, "stripe");
    assert.ok(trial.remainingMs > 6 * 86400_000 && trial.remainingMs <= 7 * 86400_000);
    const portalWithoutOrigin = await fetch(`${base}/api/stripe/portal`, {
      method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: "{}"
    });
    assert.equal(portalWithoutOrigin.status, 403);
    const portal = await fetch(`${base}/api/stripe/portal`, {
      method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" }, body: "{}"
    });
    assert.equal(portal.status, 400);
    assert.match((await portal.json()).error, /No Stripe billing account/);
    const webhook = await fetch(`${base}/api/stripe/webhook`, { method: "POST", body: "{}" });
    assert.equal(webhook.status, 400);
    const verifyNotification = async expectedStatus => {
      if (listener) {
        let recorded;
        for (let i = 0; i < 60; i++) {
          recorded = (await db.collection("users").doc(uid).get()).data()?.stripeBilling;
          if (recorded?.subscriptionId === subscriptionId && recorded.status === expectedStatus) return;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        throw new Error(`Stripe did not deliver the expected ${expectedStatus} webhook.`);
      }
      const payload = JSON.stringify({ id: "evt_local_test", object: "event", livemode: false,
        type: "customer.subscription.updated", data: { object: { id: subscriptionId, metadata: { wiselybetReference: reference } } } });
      const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
      const notification = await fetch(`${base}/api/stripe/webhook`, {
        method: "POST", headers: { "Stripe-Signature": signature, "Content-Type": "application/json" }, body: payload
      });
      assert.equal(notification.status, 200, await notification.clone().text());
    };
    if (stripe) {
      const startCheckout = () => fetch(`${base}/api/subscription/subscribe`, {
        method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "monthly" })
      });
      const [first, second] = await Promise.all([startCheckout(), startCheckout()]);
      assert.equal(first.status, 200, await first.clone().text());
      assert.equal(second.status, 200, await second.clone().text());
      const firstUrl = (await first.json()).url;
      assert.equal(new URL(firstUrl).hostname, "checkout.stripe.com");
      assert.equal((await second.json()).url, firstUrl);
      const billing = (await db.collection("users").doc(uid).get()).data().stripeBilling;
      checkoutId = billing.checkout.sessionId;
      reference = billing.reference;
      assert.ok(checkoutId.startsWith("cs_test_"));
      assert.equal((await stripe.checkout.sessions.retrieve(checkoutId)).status, "open");
      if (checkoutLinkFile) {
        checkoutBridge = createHttpServer((request, response) => {
          response.writeHead(302, { Location: firstUrl });
          response.end();
        });
        await new Promise(resolve => checkoutBridge.listen(0, "127.0.0.1", resolve));
        await writeFile(checkoutLinkFile, `http://127.0.0.1:${checkoutBridge.address().port}/`);
        let session;
        for (let i = 0; i < 180; i++) {
          session = await stripe.checkout.sessions.retrieve(checkoutId);
          if (session.status !== "open") break;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        assert.equal(session.status, "complete", "test Checkout was completed");
        subscriptionId = session.subscription;
        customerId = session.customer;
        const completed = await stripe.subscriptions.retrieve(subscriptionId);
        assert.equal(completed.status, "trialing");
        assert.equal(completed.metadata.wiselybetReference, reference);
        await verifyNotification("trialing");
        const current = await (await fetch(`${base}/api/subscription`, { headers: { Cookie: cookie } })).json();
        assert.equal(current.billingStatus, "trialing");
      } else if (process.env.STRIPE_TEST_SUBSCRIPTION === "1") {
        await stripe.checkout.sessions.expire(checkoutId);
        const clock = paymentFailure
          ? await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000), name: "WiselyBet isolated payment failure test" })
          : null;
        clockId = clock?.id;
        const paymentMethod = paymentFailure ? "pm_card_chargeCustomerFail" : "pm_card_visa";
        const customer = await stripe.customers.create({
          email, payment_method: paymentMethod, invoice_settings: { default_payment_method: paymentMethod },
          ...(clock ? { test_clock: clock.id } : {})
        });
        customerId = customer.id;
        const paid = await stripe.subscriptions.create({
          customer: customerId, items: [{ price: monthlyPrice }], trial_period_days: 7,
          metadata: { wiselybetReference: reference }
        });
        subscriptionId = paid.id;
        if (!paymentFailure) await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
        await verifyNotification("trialing");
        let current = await (await fetch(`${base}/api/subscription`, { headers: { Cookie: cookie } })).json();
        assert.equal(current.billingStatus, "trialing");
        if (paymentFailure) {
          await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: clock.frozen_time + 7 * 86400 + 7200 });
          let clockState;
          for (let i = 0; i < 90; i++) {
            clockState = await stripe.testHelpers.testClocks.retrieve(clockId);
            if (clockState.status !== "advancing") break;
            await new Promise(resolve => setTimeout(resolve, 1000));
          }
          assert.equal(clockState.status, "ready", "Stripe test clock finished advancing");
          const failed = await stripe.subscriptions.retrieve(subscriptionId);
          assert.equal(failed.status, "past_due");
          const invoice = await stripe.invoices.retrieve(failed.latest_invoice);
          assert.equal(invoice.status, "open");
          assert.ok(invoice.attempt_count > 0);
          await verifyNotification("past_due");
          current = await (await fetch(`${base}/api/subscription`, { headers: { Cookie: cookie } })).json();
          assert.equal(current.status, "active");
          assert.equal(current.billingStatus, "past_due");
        } else {
          assert.equal(current.cancelAtPeriodEnd, true);
        }
        const manage = await fetch(`${base}/api/stripe/portal`, {
          method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" }, body: "{}"
        });
        assert.equal(manage.status, 200, await manage.clone().text());
        assert.equal(new URL((await manage.json()).url).hostname, "billing.stripe.com");
      }
    }
    await db.collection("users").doc(uid).set({ deleting: true }, { merge: true });
    const retryPage = await fetch(`${base}/subscribe`, { headers: { Cookie: cookie } });
    assert.equal(retryPage.status, 200);
    assert.match(await retryPage.text(), /delete-form/);
    const lockedSubscription = await fetch(`${base}/api/subscription`, { headers: { Cookie: cookie } });
    assert.equal(lockedSubscription.status, 409);
    assert.match((await lockedSubscription.json()).error, /deletion is in progress/);
    const deletion = await fetch(`${base}/api/account/delete`, {
      method: "POST", headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" })
    });
    assert.equal(deletion.status, 200, await deletion.clone().text());
    assert.deepEqual((await db.collection("users").doc(uid).get()).data(), { deleting: true });
    if (stripe) {
      assert.equal((await stripe.checkout.sessions.retrieve(checkoutId)).status, checkoutLinkFile ? "complete" : "expired");
      checkoutId = undefined;
      if (subscriptionId) {
        assert.equal((await stripe.subscriptions.retrieve(subscriptionId)).status, "canceled");
        subscriptionId = undefined;
      }
      assert.equal((await db.collection("stripeBillingReferences").doc(reference).get()).exists, false);
      reference = undefined;
    }
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    if (listener && listener.exitCode === null && listener.signalCode === null) {
      const exited = once(listener, "exit");
      listener.kill();
      await exited;
    }
    if (checkoutBridge) await new Promise((resolve, reject) => checkoutBridge.close(error => error ? reject(error) : resolve()));
    if (checkoutLinkFile) await unlink(checkoutLinkFile).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (stripe && checkoutId) {
      const session = await stripe.checkout.sessions.retrieve(checkoutId);
      if (session.status === "open") await stripe.checkout.sessions.expire(checkoutId);
      if (session.status === "complete") {
        subscriptionId ||= session.subscription;
        customerId ||= session.customer;
      }
    }
    if (stripe && subscriptionId) {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);
      if (!["canceled", "incomplete_expired"].includes(subscription.status)) await stripe.subscriptions.cancel(subscriptionId);
    }
    if (stripe && customerId) await stripe.customers.del(customerId);
    if (stripe && clockId) await stripe.testHelpers.testClocks.del(clockId);
    if (reference) await db.collection("stripeBillingReferences").doc(reference).delete();
    if (uid) {
      await db.collection("users").doc(uid).delete();
      await auth.deleteUser(uid).catch(error => { if (error.code !== "auth/user-not-found") throw error; });
    }
    await deleteApp(app);
  }
});
