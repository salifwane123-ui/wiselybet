import { createHash } from "node:crypto";
import football from "./football.js";

const bucketMs = 15 * 60_000;
const retentionMs = 90 * 24 * 60 * 60_000;
const limit = 2000;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function marketQuotes(event, market) {
  const best = new Map();
  for (const book of event.bookmakers || []) {
    const bookmaker = book.title || book.key;
    if (typeof bookmaker !== "string" || !bookmaker || bookmaker.length > 120) continue;
    for (const entry of book.markets || []) {
      for (const raw of entry.outcomes || []) {
        const quote = market === football.anytimeMarket ? football.anytimeOutcome(raw) : raw;
        const player = quote?.description || quote?.name;
        const side = String(quote?.name || "").toLowerCase();
        const point = quote?.point == null ? null : Number(quote.point);
        const price = Number(raw?.price);
        if (typeof player !== "string" || !player || player.length > 150 ||
            !["over", "under"].includes(side) || (point !== null && !Number.isFinite(point)) ||
            !Number.isFinite(price) || price <= 1) continue;
        const key = JSON.stringify([player, point, side]);
        if (!best.has(key) || price > best.get(key).price) {
          best.set(key, { player, point, side, bookmaker, price });
        }
      }
    }
  }
  const quotes = [...best.values()];
  if (Buffer.byteLength(JSON.stringify(quotes)) > 700_000) {
    throw new Error("Too many odds quotes to store safely in one snapshot.");
  }
  return quotes;
}

export function createPropOddsHistory(db) {
  const snapshots = db.collection("propOddsSnapshots");
  const daily = db.collection("propOddsDaily");
  const recorded = new Map();
  const reads = new Map();

  async function record({ sport, eventId, market, book, event }) {
    const time = Date.parse(event.oddsFetchedAt);
    if (!Number.isFinite(time) || time > Date.now() + 60_000 || time < Date.now() - 24 * 60 * 60_000) {
      throw new Error("The odds provider did not return a valid recent fetch time.");
    }
    const quotes = marketQuotes(event, market);
    if (!quotes.length) return;
    const series = digest([sport, eventId, market, book || "all"]);
    const bucket = Math.floor(time / bucketMs);
    const timestamp = new Date(time).toISOString();
    const day = timestamp.slice(0, 10);
    const snapshotRef = snapshots.doc(digest([series, bucket]));
    const dailyRef = daily.doc(digest([series, day]));
    const key = `${series}:${bucket}`;
    if (recorded.has(key)) return recorded.get(key);
    if (recorded.size >= 1000) recorded.delete(recorded.keys().next().value);
    const pending = db.runTransaction(async tx => {
      const sample = await tx.get(snapshotRef);
      if (sample.exists) return false;
      const summary = await tx.get(dailyRef);
      const record = { series, sport, eventId, market, book: book || "", source: "the-odds-api", observedAt: timestamp, quotes };
      tx.set(snapshotRef, { ...record, expiresAt: new Date(time + retentionMs) });
      if (!summary.exists || summary.data().observedAt < timestamp) {
        tx.set(dailyRef, { ...record, day });
      }
      return true;
    });
    recorded.set(key, pending);
    try {
      if (await pending) reads.delete(series);
    } catch (error) {
      recorded.delete(key);
      throw error;
    }
  }

  async function read({ sport, eventId, market, book, players }) {
    const series = digest([sport, eventId, market, book || "all"]);
    let cached = reads.get(series);
    if (!cached || cached.expires <= Date.now()) {
      if (reads.size >= 200) reads.delete(reads.keys().next().value);
      cached = { expires: Date.now() + 60_000, promise: snapshots.where("series", "==", series).limit(limit + 1).get() };
      reads.set(series, cached);
    }
    let result;
    try {
      result = await cached.promise;
    } catch (error) {
      if (reads.get(series) === cached) reads.delete(series);
      throw error;
    }
    const now = Date.now();
    const visible = new Set(players);
    const samples = result.docs.map(doc => doc.data())
      .filter(item => typeof item.observedAt === "string" && Date.parse(item.observedAt) > now - retentionMs)
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
      .slice(-limit)
      .map(item => ({ observedAt: item.observedAt, quotes: (item.quotes || []).filter(quote => visible.has(quote.player)) }));
    return { available: true, truncated: result.docs.length > limit, samples };
  }

  async function prune() {
    for (let i = 0; i < 4; i += 1) {
      const expired = await snapshots.where("expiresAt", "<=", new Date()).limit(400).get();
      if (expired.empty) return;
      const batch = db.batch();
      for (const doc of expired.docs) batch.delete(doc.ref);
      await batch.commit();
      if (expired.docs.length < 400) return;
    }
  }

  return { record, read, prune };
}
