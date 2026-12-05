import { test } from "node:test";
import assert from "node:assert/strict";
import { createPropOddsHistory, marketQuotes } from "./prop-odds-history.mjs";

function fakeDatabase() {
  const collections = new Map();
  const db = {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const store = collections.get(name);
      return {
        doc(id) { return { store, id }; },
        where(field, operation, value) {
          return {
            limit(count) {
              return {
                async get() {
                  const docs = [...store].filter(([, item]) => operation === "=="
                    ? item[field] === value : item[field] <= value)
                    .slice(0, count).map(([id, item]) => ({ ref: { store, id }, data: () => item }));
                  return { docs, empty: !docs.length };
                }
              };
            }
          };
        }
      };
    },
    async runTransaction(fn) {
      const writes = [];
      const result = await fn({
        async get(ref) {
          const item = ref.store.get(ref.id);
          return { exists: item !== undefined, data: () => item };
        },
        set(ref, item) { writes.push([ref, item]); }
      });
      for (const [ref, item] of writes) ref.store.set(ref.id, item);
      return result;
    },
    batch() {
      const deletes = [];
      return {
        delete(ref) { deletes.push(ref); },
        async commit() { for (const ref of deletes) ref.store.delete(ref.id); }
      };
    }
  };
  return { db, collections };
}

test("records best actual quotes without merging lines or bookmakers", () => {
  const event = { bookmakers: [
    { title: "A", markets: [{ outcomes: [
      { description: "Player", name: "Over", point: 20.5, price: 1.8 },
      { description: "Player", name: "Under", point: 20.5, price: 2 },
      { description: "Player", name: "Over", point: 21.5, price: 2.2 }
    ] }] },
    { title: "B", markets: [{ outcomes: [
      { description: "Player", name: "Over", point: 20.5, price: 1.9 },
      { description: "Player", name: "Under", point: 20.5, price: 1.5 }
    ] }] }
  ] };
  assert.deepEqual(marketQuotes(event, "player_points"), [
    { player: "Player", point: 20.5, side: "over", bookmaker: "B", price: 1.9 },
    { player: "Player", point: 20.5, side: "under", bookmaker: "A", price: 2 },
    { player: "Player", point: 21.5, side: "over", bookmaker: "A", price: 2.2 }
  ]);
  assert.deepEqual(marketQuotes({ bookmakers: [{ title: "A", markets: [{ outcomes: [
    { description: "Player", name: "Yes", price: 2 }
  ] }] }] }, "player_anytime_td"), [
    { player: "Player", point: 0.5, side: "over", bookmaker: "A", price: 2 }
  ]);
});

test("samples once per bucket, filters viewers, retains daily summaries and prunes old snapshots", async () => {
  const { db, collections } = fakeDatabase();
  const history = createPropOddsHistory(db);
  const args = { sport: "basketball_nba", eventId: "game", market: "player_points", book: "" };
  const event = time => ({
    oddsFetchedAt: new Date(time).toISOString(),
    bookmakers: [{ title: "A", markets: [{ outcomes: [
      { description: "Allowed", name: "Over", point: 10.5, price: 1.8 },
      { description: "Hidden", name: "Over", point: 12.5, price: 2 }
    ] }] }]
  });
  const now = Date.now();
  await history.record({ ...args, event: event(now - 20 * 60_000) });
  await history.record({ ...args, event: event(now) });
  await history.record({ ...args, event: event(now) });
  assert.equal(collections.get("propOddsSnapshots").size, 2);
  const response = await history.read({ ...args, players: new Set(["Allowed"]) });
  assert.equal(response.samples.length, 2);
  assert.ok(response.samples.every(sample => sample.quotes.length === 1 && sample.quotes[0].player === "Allowed"));
  const summaryCount = collections.get("propOddsDaily").size;
  assert.ok(summaryCount >= 1);
  const snapshots = collections.get("propOddsSnapshots");
  for (const item of snapshots.values()) item.expiresAt = new Date(now - 1);
  await history.prune();
  assert.equal(snapshots.size, 0);
  assert.equal(collections.get("propOddsDaily").size, summaryCount);
  await assert.rejects(history.record({ ...args, event: event(now - 25 * 60 * 60_000) }), /valid recent fetch time/);
});
