import Stripe from "stripe";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createStripeSandbox({ key, secret, dataDir, port, client: initialClient } = {}) {
let client = initialClient;
let records;
let queue = Promise.resolve();
const baseUrl = `http://127.0.0.1:${Number(port || 3000)}`;
function stripe() { return client ||= new Stripe(key, { maxNetworkRetries: 2 }); }

async function load() {
  if (records) return records;
  try { records = JSON.parse(await readFile(join(dataDir, "stripe-sandbox.json"), "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    records = { users: {}, prices: {} };
  }
  return records;
}

async function save() {
  await mkdir(dataDir, { recursive: true });
  const file = join(dataDir, "stripe-sandbox.json");
  await writeFile(`${file}.tmp`, JSON.stringify(records), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

function serialized(action) {
  const pending = queue.then(async () => action(await load()));
  queue = pending.then(() => undefined, () => undefined);
  return pending;
}

async function priceFor(state, plan) {
  if (state.prices[plan]) return state.prices[plan];
  const price = await stripe().prices.create({
    currency: "usd",
    unit_amount: plan === "monthly" ? 999 : 7999,
    recurring: { interval: plan === "monthly" ? "month" : "year" },
    product_data: { name: `WiselyBet ${plan} (sandbox)` }
  }, { idempotencyKey: `wiselybet-sandbox-price-${plan}` });
  state.prices[plan] = price.id;
  await save();
  return price.id;
}

async function applySubscription(state, user, subscription) {
  if (subscription.metadata?.sandboxReference !== user.reference) throw failure(409, "Test subscription ownership does not match.");
  if (user.subscriptionId && user.subscriptionId !== subscription.id && !["canceled", "incomplete_expired"].includes(user.status)) {
    throw failure(409, "Conflicting test subscriptions require review.");
  }
  const item = subscription.items?.data?.[0];
  const priceId = typeof item?.price === "string" ? item.price : item?.price?.id;
  const plan = Object.keys(state.prices).find(name => state.prices[name] === priceId);
  if (!plan) throw failure(400, "Test subscription has an unexpected price.");
  const periodEnd = Number(item?.current_period_end || subscription.current_period_end || 0);
  user.subscriptionId = subscription.id;
  user.customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id;
  user.status = subscription.status;
  user.plan = plan;
  user.periodEnd = periodEnd * 1000;
  user.cancelAtPeriodEnd = Boolean(subscription.cancel_at_period_end ||
    (periodEnd && subscription.cancel_at === periodEnd));
  user.checkedAt = Date.now();
  await save();
}

async function sandboxEntitlement(userKey) {
  return serialized(async state => {
    const user = state.users[userKey];
    if (user && (user.subscriptionId || user.checkoutId) && Date.now() - (user.checkedAt || 0) >= 60_000) {
      let id = user.subscriptionId;
      if (!id && user.checkoutId) {
        const session = await stripe().checkout.sessions.retrieve(user.checkoutId);
        id = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      }
      if (id) await applySubscription(state, user, await stripe().subscriptions.retrieve(id));
      else { user.checkedAt = Date.now(); await save(); }
    }
    if (!user || !["active", "trialing", "past_due"].includes(user.status)) return null;
    return { status: "active", plan: user.plan, planUntil: user.periodEnd || 0,
      billingStatus: user.status, cancelAtPeriodEnd: !!user.cancelAtPeriodEnd, sandbox: true };
  });
}

async function sandboxCheckout(userKey, plan, existing, stillSignedIn = async () => true) {
  if (!["monthly", "yearly"].includes(plan)) throw failure(400, "Choose a valid plan.");
  return serialized(async state => {
    if (!(await stillSignedIn())) throw failure(401, "Please sign in again.");
    let user = state.users[userKey];
    if (!user) {
      user = state.users[userKey] = { reference: randomBytes(16).toString("hex") };
      await save();
    }
    if (user.subscriptionId && !["canceled", "incomplete_expired"].includes(user.status)) {
      throw failure(409, "A test subscription already exists. Manage it before subscribing again.");
    }
    if (user.checkoutId) {
      const current = await stripe().checkout.sessions.retrieve(user.checkoutId);
      if (current.status === "open" && current.url) return { url: current.url };
      if (current.status === "complete") throw failure(409, "Your test checkout completed; wait for its webhook before retrying.");
      delete user.checkoutId;
      delete user.checkoutKey;
      await save();
    }
    if (!user.checkoutKey) {
      const end = Math.max(existing.trialEndsAt || 0, existing.planUntil || 0);
      if (end > Date.now() && end <= Date.now() + 48 * 60 * 60_000) {
        throw failure(409, "Your current access ends soon. Please start checkout after it expires to avoid an early charge.");
      }
      user.checkoutKey = randomBytes(16).toString("hex");
      user.checkoutPlan = plan;
      user.checkoutTrialEnd = end > Date.now() ? Math.ceil(end / 1000) : 0;
      await save();
    }
    if (user.checkoutPlan !== plan) throw failure(409, "A different test checkout is being prepared. Retry that plan first.");
    const price = await priceFor(state, plan);
    const params = {
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata: { sandboxReference: user.reference, plan } },
      success_url: `${baseUrl}/subscribe?checkout=success`,
      cancel_url: `${baseUrl}/subscribe?checkout=cancelled`
    };
    if (user.customerId) params.customer = user.customerId;
    if (user.checkoutTrialEnd) params.subscription_data.trial_end = user.checkoutTrialEnd;
    const session = await stripe().checkout.sessions.create(params, { idempotencyKey: user.checkoutKey });
    if (!session.url) throw failure(502, "Stripe did not return a test checkout URL.");
    user.checkoutId = session.id;
    await save();
    return { url: session.url };
  });
}

async function sandboxPortal(userKey) {
  return serialized(async state => {
    const customer = state.users[userKey]?.customerId;
    if (!customer) throw failure(400, "No test billing account exists yet.");
    const session = await stripe().billingPortal.sessions.create({ customer, return_url: `${baseUrl}/subscribe` });
    if (!session.url) throw failure(502, "Stripe did not return a test billing URL.");
    return { url: session.url };
  });
}

async function sandboxWebhook(rawBody, signature) {
  let event;
  try { event = stripe().webhooks.constructEvent(rawBody, signature || "", secret); }
  catch { throw failure(400, "Invalid Stripe webhook signature."); }
  if (event.livemode) throw failure(400, "Live Stripe events are not accepted.");
  if (!event.type.startsWith("customer.subscription.")) return;
  const id = event.data?.object?.id;
  if (!id) throw failure(400, "Missing subscription ID.");
  await serialized(async state => {
    const subscription = await stripe().subscriptions.retrieve(id);
    const reference = subscription.metadata?.sandboxReference;
    const user = Object.values(state.users).find(record => record.reference === reference);
    if (!user) return;
    await applySubscription(state, user, subscription);
  });
}

async function sandboxDelete(userKey, finalize = async () => {}) {
  return serialized(async state => {
    const user = state.users[userKey];
    if (!user) { await finalize(); return; }
    if (user.checkoutId) {
      const session = await stripe().checkout.sessions.retrieve(user.checkoutId);
      if (session.status === "open") await stripe().checkout.sessions.expire(user.checkoutId);
      const id = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
      if (id && !user.subscriptionId) user.subscriptionId = id;
    } else if (user.checkoutKey) {
      throw failure(409, "The test checkout is still being prepared. Complete or retry it before deleting this account.");
    }
    if (user.subscriptionId) {
      const subscription = await stripe().subscriptions.retrieve(user.subscriptionId);
      if (!["canceled", "incomplete_expired"].includes(subscription.status)) await stripe().subscriptions.cancel(user.subscriptionId);
    }
    await finalize();
    delete state.users[userKey];
    await save();
  });
}
return { sandboxEntitlement, sandboxCheckout, sandboxPortal, sandboxWebhook, sandboxDelete };
}

export function validateSandboxConfig({ firebaseEnabled, host }) {
  const key = String(process.env.STRIPE_TEST_SECRET_KEY || "");
  const secret = String(process.env.STRIPE_TEST_WEBHOOK_SECRET || "");
  if (process.env.NODE_ENV === "production" || firebaseEnabled || host !== "127.0.0.1" ||
      !process.env.DATA_DIR || !/^(sk|rk)_test_/.test(key) || !secret.startsWith("whsec_")) {
    throw new Error("Stripe sandbox requires a local-only host, isolated DATA_DIR, test key, webhook secret, and Firebase disabled.");
  }
}

const sandbox = createStripeSandbox({
  key: process.env.STRIPE_TEST_SECRET_KEY,
  secret: process.env.STRIPE_TEST_WEBHOOK_SECRET,
  dataDir: process.env.DATA_DIR,
  port: process.env.PORT
});
export const sandboxEntitlement = (...args) => sandbox.sandboxEntitlement(...args);
export const sandboxCheckout = (...args) => sandbox.sandboxCheckout(...args);
export const sandboxPortal = (...args) => sandbox.sandboxPortal(...args);
export const sandboxWebhook = (...args) => sandbox.sandboxWebhook(...args);
export const sandboxDelete = (...args) => sandbox.sandboxDelete(...args);
