import Stripe from "stripe";
import {
  getStripeBillingRecord,
  getSubscription,
  subscriptionPlans,
  syncStripeSubscription
} from "./auth.mjs";

let stripeClient;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function stripe() {
  const key = String(process.env.STRIPE_SECRET_KEY || "").trim();
  if (!key) throw httpError(503, "Stripe billing is not configured yet. Please try again later.");
  return stripeClient ||= new Stripe(key);
}

function configuredPrice(plan) {
  const variable = plan === "monthly" ? "STRIPE_MONTHLY_PRICE_ID" : "STRIPE_YEARLY_PRICE_ID";
  const price = String(process.env[variable] || "").trim();
  if (!price.startsWith("price_")) {
    throw httpError(503, `Stripe ${plan} pricing is not configured yet. Please try again later.`);
  }
  return price;
}

function publicBaseUrl() {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim();
  const fallback = process.env.NODE_ENV === "production"
    ? ""
    : `http://localhost:${Number(process.env.PORT || 3000)}`;
  let url;
  try {
    url = new URL(configured || fallback);
  } catch {
    throw httpError(503, "The billing return URL is not configured correctly.");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password ||
    (process.env.NODE_ENV === "production" && url.protocol !== "https:")) {
    throw httpError(503, "The billing return URL is not configured correctly.");
  }
  return url.origin;
}

export async function createCheckoutSession(userKey, planKey) {
  if (!Object.hasOwn(subscriptionPlans, planKey)) throw httpError(400, "Choose a valid plan.");
  const price = configuredPrice(planKey);
  const origin = publicBaseUrl();
  const client = stripe();
  let details;
  try {
    details = await client.prices.retrieve(price);
  } catch {
    throw httpError(503, `Stripe ${planKey} pricing could not be verified. Please check its Price ID.`);
  }
  const expected = planKey === "monthly"
    ? { amount: 999, interval: "month" }
    : { amount: 7999, interval: "year" };
  if (!details.active || details.currency !== "usd" || details.unit_amount !== expected.amount ||
    details.recurring?.interval !== expected.interval || details.recurring?.interval_count !== 1) {
    throw httpError(503, `Stripe ${planKey} pricing must be active at the displayed USD amount and billing interval.`);
  }
  const current = await getSubscription(userKey);
  if (current.status === "active" && current.billingProvider === "stripe") {
    throw httpError(409, "You already have an active subscription. Use Manage billing to make changes.");
  }
  const record = await getStripeBillingRecord(userKey);
  const params = {
    mode: "subscription",
    line_items: [{ price, quantity: 1 }],
    client_reference_id: userKey,
    metadata: { wiselybetUserKey: userKey, plan: planKey },
    subscription_data: { metadata: { wiselybetUserKey: userKey, plan: planKey } },
    success_url: `${origin}/subscribe?checkout=success`,
    cancel_url: `${origin}/subscribe?checkout=cancelled`
  };
  if (record.customerId) params.customer = record.customerId;
  const session = await client.checkout.sessions.create(params);
  if (!session.url) throw httpError(502, "Stripe did not return a checkout link. Please try again.");
  return { url: session.url };
}

export async function createBillingPortalSession(userKey) {
  const { customerId } = await getStripeBillingRecord(userKey);
  if (!customerId) throw httpError(400, "No Stripe billing account is linked to this account yet.");
  const origin = publicBaseUrl();
  const session = await stripe().billingPortal.sessions.create({ customer: customerId, return_url: `${origin}/subscribe` });
  if (!session.url) throw httpError(502, "Stripe did not return a billing link. Please try again.");
  return { url: session.url };
}

async function cancelStripeSubscription(subscriptionId) {
  if (!subscriptionId) return;
  const client = stripe();
  const current = await client.subscriptions.retrieve(subscriptionId);
  if (["canceled", "incomplete_expired"].includes(current.status)) return;
  await client.subscriptions.cancel(subscriptionId);
}

export async function cancelStripeSubscriptionForUser(userKey) {
  const { subscriptionId } = await getStripeBillingRecord(userKey);
  await cancelStripeSubscription(subscriptionId);
}

function planForPrice(priceId) {
  if (priceId && priceId === process.env.STRIPE_MONTHLY_PRICE_ID) return "monthly";
  if (priceId && priceId === process.env.STRIPE_YEARLY_PRICE_ID) return "yearly";
  return "";
}

export async function handleStripeWebhook(rawBody, signature) {
  const secret = String(process.env.STRIPE_WEBHOOK_SECRET || "").trim();
  if (!secret) throw httpError(503, "Stripe webhook signing is not configured.");
  const client = stripe();
  let event;
  try {
    event = client.webhooks.constructEvent(rawBody, signature || "", secret);
  } catch {
    throw httpError(400, "Invalid Stripe webhook signature.");
  }

  if (!event.type.startsWith("customer.subscription.")) return { received: true, ignored: true };
  const subscription = event.data?.object;
  const userKey = subscription?.metadata?.wiselybetUserKey;
  if (!userKey || subscription?.object !== "subscription") return { received: true, ignored: true };

  const item = subscription.items?.data?.[0];
  const priceId = typeof item?.price === "string" ? item.price : item?.price?.id;
  const periodEnd = Number(subscription.current_period_end || item?.current_period_end || 0) * 1000;
  const saved = await syncStripeSubscription(userKey, {
    billingProvider: "stripe",
    billingStatus: String(subscription.status || "unknown"),
    plan: planForPrice(priceId),
    planUntil: Number.isFinite(periodEnd) ? periodEnd : 0,
    stripeCustomerId: typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id || "",
    stripeSubscriptionId: subscription.id || "",
    stripePriceId: priceId || "",
    stripeEventCreated: Number(event.created) || 0,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end)
  });
  if (saved === "missing" && ["active", "trialing"].includes(subscription.status) && subscription.id) {
    await cancelStripeSubscription(subscription.id);
  }
  return { received: true };
}