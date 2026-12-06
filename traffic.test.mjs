import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrafficService, trafficCountry } from "./traffic.mjs";

function fakeDatabase() {
  const collections = new Map();
  const snapshot = ref => ({ exists: ref.store.has(ref.id), data: () => ref.store.get(ref.id) });
  const db = {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const store = collections.get(name);
      return {
        doc(id) { return { id, store }; },
        where(field, operation, value) {
          assert.equal(operation, "<=");
          return { limit(count) { return { async get() {
            const docs = [...store].filter(([, data]) => data[field] <= value).slice(0, count)
              .map(([id]) => ({ ref: { id, store } }));
            return { docs, empty: docs.length === 0 };
          } }; } };
        }
      };
    },
    async getAll(...refs) { return refs.map(snapshot); },
    async runTransaction(fn) {
      const writes = [];
      await fn({ get: async ref => snapshot(ref), set: (ref, data) => writes.push([ref, data]) });
      for (const [ref, data] of writes) ref.store.set(ref.id, data);
    },
    batch() {
      const refs = [];
      return { delete: ref => refs.push(ref), commit: async () => refs.forEach(ref => ref.store.delete(ref.id)) };
    }
  };
  return { db, collections };
}

test("counts page opens and daily unique browsers with unknown country and no cross-day ID", async () => {
  let time = Date.parse("2026-01-02T12:00:00Z");
  const { db, collections } = fakeDatabase();
  const traffic = createTrafficService(db, () => time);
  const first = "a".repeat(32), second = "b".repeat(32);
  await traffic.record(first, "us");
  await traffic.record(first, "CA");
  await traffic.record(second, "XX");
  assert.deepEqual((await traffic.summary()).days[0], {
    day: "2026-01-02", views: 3, unique: 2, countries: { US: 1, unknown: 1 }
  });
  time += 24 * 60 * 60_000;
  await traffic.record(first, "CA");
  const days = (await traffic.summary()).days;
  assert.equal(days[0].unique, 1);
  assert.equal(days[1].unique, 2);
  const ids = [...collections.get("trafficVisitors").keys()];
  assert.equal(ids.length, 3);
  assert.notEqual(ids[0].slice(11), ids[2].slice(11));
  assert.ok(ids.every(id => !id.includes(first) && !id.includes(second)));
  await assert.rejects(traffic.record("not-an-id", "US"), /Invalid visitor/);
});

test("country validation and actual cleanup of expired records", async () => {
  assert.equal(trafficCountry("ca"), "CA");
  for (const value of ["XX", "T1", "USA", "US, CA", undefined]) assert.equal(trafficCountry(value), "unknown");
  let time = Date.parse("2026-01-01T10:00:00Z");
  const { db, collections } = fakeDatabase();
  const traffic = createTrafficService(db, () => time);
  await traffic.record("a".repeat(32), "US");
  time = Date.parse("2026-01-30T23:59:59Z");
  await traffic.prune();
  assert.equal(collections.get("trafficVisitors").size, 1);
  time = Date.parse("2026-01-31T00:00:00Z");
  await traffic.prune();
  assert.equal(collections.get("trafficVisitors").size, 0);
  assert.equal(collections.get("trafficDays").size, 0);
});
