import { createStripeBillingStore } from "./stripe-billing-store.mjs";

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const plans = {
  monthly: { amount: 999, interval: "month" },
  yearly: { amount: 7999, interval: "year" }
};
const ended = new Set(["canceled", "incomplete_expired"]);
const entitled = new Set(["active", "trialing", "past_due"]);
const reservationLimitMs = 23 * 60 * 60_000;

export const stripeAccessIsActive = status => entitled.has(status);

export function createStripeBilling({ db, stripe, prices, webhookSecret, baseUrl, liveMode, now = Date.now }) {
  const store = createStripeBillingStore({ db, now });
  const origin = new URL(baseUrl);
  if ((liveMode && origin.protocol !== "https:") || (!liveMode && !["https:", "http:"].includes(origin.protocol)) ||
      origin.pathname !== "/" || origin.search || origin.hash || origin.username || origin.password) {
    throw new Error("Invalid Stripe billing return URL.");
  }
  const publicOrigin = origin.origin;

  async function verifyPrice(plan) {
    const expected = plans[plan];
    if (!expected) throw failure(400, "Choose a valid plan.");
    const id = prices[plan];
    if (typeof id !== "string" || !id.startsWith("price_")) throw failure(503, "Billing prices are not configured.");
    const price = await stripe.prices.retrieve(id);
    if (price.livemode !== liveMode || !price.active || price.currency !== "usd" ||
        price.unit_amount !== expected.amount || price.billing_scheme !== "per_unit" ||
        price.recurring?.interval !== expected.interval || price.recurring?.interval_count !== 1) {
      throw failure(503, "Billing pricing does not match the advertised plan.");
    }
    return id;
  }

  function checkoutParams(checkout) {
    const params = {
      mode: "subscription",
      line_items: [{ price: checkout.priceId, quantity: 1 }],
      subscription_data: { metadata: { wiselybetReference: checkout.reference } },
      success_url: `${publicOrigin}/subscribe?checkout=success`,
      cancel_url: `${publicOrigin}/subscribe?checkout=cancelled`
    };
    if (checkout.customerId) params.customer = checkout.customerId;
    if (checkout.trialEnd) params.subscription_data.trial_end = checkout.trialEnd;
    return params;
  }

  async function obtainSession(checkout) {
    if (checkout.sessionId) return stripe.checkout.sessions.retrieve(checkout.sessionId);
    if (now() - checkout.createdAt >= reservationLimitMs) {
      throw failure(409, "The previous checkout needs review before continuing.");
    }
    return stripe.checkout.sessions.create(checkoutParams(checkout), { idempotencyKey: checkout.key });
  }

  function subscriptionId(session) {
    return typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  }

  function subscriptionRecord(subscription, reference) {
    if (subscription.livemode !== liveMode || subscription.metadata?.wiselybetReference !== reference) {
      throw failure(409, "Subscription ownership or environment does not match.");
    }
    const items = subscription.items?.data;
    if (!Array.isArray(items) || items.length !== 1) throw failure(409, "Unexpected subscription items require review.");
    const item = items[0];
    const priceId = typeof item.price === "string" ? item.price : item.price?.id;
    const plan = Object.keys(plans).find(name => prices[name] === priceId);
    if (!plan) throw failure(409, "Subscription price requires review.");
    const periodEnd = Number(item.current_period_end || subscription.current_period_end || 0);
    const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer?.id;
    if (!subscription.id || !customerId || !Number.isSafeInteger(periodEnd) || periodEnd < 0) {
      throw failure(409, "Subscription details require review.");
    }
    return {
      id: subscription.id, customerId, status: subscription.status, plan, periodEnd: periodEnd * 1000,
      cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end || (periodEnd && subscription.cancel_at === periodEnd))
    };
  }

  async function synchronize(uid, reference, id) {
    const generation = await store.beginReconcile(uid, reference);
    const subscription = await stripe.subscriptions.retrieve(id);
    const record = subscriptionRecord(subscription, reference);
    await store.finishReconcile(uid, reference, generation, record);
  }

  async function checkout(uid, plan, existing) {
    const priceId = await verifyPrice(plan);
    const end = Math.max(Number(existing.trialEndsAt) || 0, Number(existing.planUntil) || 0);
    if (end > now() && end <= now() + 48 * 60 * 60_000) {
      throw failure(409, "Current access ends soon. Start checkout after it expires to avoid an early charge.");
    }
    const reserved = await store.reserveCheckout(uid, {
      plan, priceId, trialEnd: end > now() ? Math.ceil(end / 1000) : 0
    });
    const session = await obtainSession(reserved);
    if (session.livemode !== liveMode || !session.id) throw failure(502, "Stripe returned an invalid checkout session.");
    const saved = await store.recordCheckout(uid, reserved.key, session.id);
    if (saved.deleting) throw failure(409, "Account deletion is in progress.");
    if (session.status === "complete") {
      const id = subscriptionId(session);
      if (id) {
        await synchronize(uid, reserved.reference, id);
        const billing = await store.getBilling(uid);
        if (ended.has(billing.status)) {
          await store.clearCheckout(uid, reserved.key);
          throw failure(409, "Your previous subscription has ended. Please start checkout again.");
        }
      }
      throw failure(409, "Checkout is complete. Refresh your plan to see its status.");
    }
    if (session.status === "expired") {
      await store.clearCheckout(uid, reserved.key);
      throw failure(409, "Checkout expired. Please start again.");
    }
    if (session.status !== "open" || !session.url) throw failure(502, "Stripe did not return an open checkout.");
    return { url: session.url };
  }

  async function entitlement(uid) {
    let billing = await store.getBilling(uid);
    if (billing.reference && (billing.subscriptionId || billing.checkout?.sessionId) &&
        now() - (billing.checkedAt || 0) >= 60_000) {
      let id = billing.subscriptionId;
      if ((!id || ended.has(billing.status)) && billing.checkout?.sessionId) {
        const session = await stripe.checkout.sessions.retrieve(billing.checkout.sessionId);
        id = subscriptionId(session) || id;
      }
      if (id) {
        await synchronize(uid, billing.reference, id);
        billing = await store.getBilling(uid);
      }
    }
    if (!stripeAccessIsActive(billing.status)) return null;
    return { status: "active", plan: billing.plan, planUntil: billing.periodEnd,
      billingStatus: billing.status, cancelAtPeriodEnd: billing.cancelAtPeriodEnd, billingProvider: "stripe" };
  }

  async function portal(uid) {
    const billing = await store.getBilling(uid);
    if (!billing.customerId) throw failure(400, "No Stripe billing account is linked yet.");
    const session = await stripe.billingPortal.sessions.create({ customer: billing.customerId, return_url: `${publicOrigin}/subscribe` });
    if (!session.url) throw failure(502, "Stripe did not return a billing portal link.");
    return { url: session.url };
  }

  async function prepareAdminPlanChange(uid) {
    let billing = await store.getBilling(uid);
    if (billing.subscriptionId) {
      await synchronize(uid, billing.reference, billing.subscriptionId);
      billing = await store.getBilling(uid);
    }
    if (!billing.checkout) return;
    const checkout = billing.checkout;
    if (!checkout.sessionId) throw failure(409, "A Stripe checkout is being prepared. Try again after it is resolved.");
    const session = await stripe.checkout.sessions.retrieve(checkout.sessionId);
    if (session.livemode !== liveMode) throw failure(409, "Checkout environment does not match.");
    if (session.status === "complete") {
      const id = subscriptionId(session);
      if (!id) throw failure(409, "The completed Stripe checkout needs review.");
      await synchronize(uid, billing.reference, id);
      billing = await store.getBilling(uid);
      if (billing.subscriptionId !== id || !ended.has(billing.status)) {
        throw failure(409, "Cancel the Stripe subscription before changing this plan.");
      }
    } else if (session.status !== "expired") {
      throw failure(409, "Resolve the open Stripe checkout before changing this plan.");
    }
    await store.clearCheckout(uid, checkout.key);
  }

  async function webhook(rawBody, signature) {
    let event;
    try { event = stripe.webhooks.constructEvent(rawBody, signature || "", webhookSecret); }
    catch { throw failure(400, "Invalid Stripe webhook signature."); }
    if (event.livemode !== liveMode) throw failure(400, "Wrong Stripe event environment.");
    if (!event.type.startsWith("customer.subscription.")) return;
    const reference = event.data?.object?.metadata?.wiselybetReference;
    const id = event.data?.object?.id;
    if (!reference || !id) return;
    const uid = await store.findUser(reference);
    if (!uid) return;
    const billing = await store.getBilling(uid, true);
    let checkoutSubscription;
    if (billing.checkout?.sessionId) {
      const session = await stripe.checkout.sessions.retrieve(billing.checkout.sessionId);
      if (session.livemode !== liveMode) throw failure(409, "Checkout environment does not match.");
      checkoutSubscription = subscriptionId(session);
    }
    if (checkoutSubscription && checkoutSubscription !== id) return;
    if (billing.subscriptionId && billing.subscriptionId !== id && checkoutSubscription !== id) return;
    await synchronize(uid, reference, id);
  }

  async function deleteAccount(uid, finalize) {
    const billing = await store.markDeleting(uid);
    const subscriptions = new Set(billing.subscriptionId ? [billing.subscriptionId] : []);
    if (billing.checkout) {
      let session = await obtainSession(billing.checkout);
      if (session.livemode !== liveMode || !session.id) throw failure(502, "Stripe returned an invalid checkout session.");
      await store.recordCheckout(uid, billing.checkout.key, session.id);
      if (session.status === "open") {
        try { session = await stripe.checkout.sessions.expire(session.id); }
        catch (error) {
          session = await stripe.checkout.sessions.retrieve(session.id);
          if (session.status === "open") throw error;
        }
      }
      const id = subscriptionId(session);
      if (id) subscriptions.add(id);
      if (!["expired", "complete"].includes(session.status)) throw failure(409, "Checkout could not be closed safely.");
    }
    for (const id of subscriptions) {
      const subscription = await stripe.subscriptions.retrieve(id);
      if (subscription.livemode !== liveMode || subscription.metadata?.wiselybetReference !== billing.reference) {
        throw failure(409, "Subscription ownership or environment does not match.");
      }
      if (!ended.has(subscription.status)) await stripe.subscriptions.cancel(id);
    }
    if (billing.reference) await store.removeReference(billing.reference, uid);
    await finalize();
  }

  return { checkout, entitlement, portal, webhook, deleteAccount, prepareAdminPlanChange };
}
