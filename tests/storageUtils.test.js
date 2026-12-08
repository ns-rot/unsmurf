import test from "node:test";
import assert from "node:assert/strict";
import { createVersionedStorage } from "../src/storageUtils.js";

function stubLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  return map;
}

test("versioned storage stamps version after repair so migrations run only once", () => {
  stubLocalStorage({ k: JSON.stringify({ version: 1, plotScaleNation: "log" }) });
  let migrations = 0;
  const storage = createVersionedStorage("k", {
    defaults: { plotScaleNation: "log", plotScaleCard: "linear" },
    currentVersion: 2,
    migrations: {
      2: (s) => {
        migrations++;
        if (s.plotScaleCard !== "log" && s.plotScaleCard !== "linear") s.plotScaleCard = "linear";
        s.version = 2;
        return s;
      },
    },
    // Mirrors settings repair: rebuilds from schema keys, dropping `version`.
    repair: (s) => ({ plotScaleNation: s.plotScaleNation, plotScaleCard: s.plotScaleCard }),
  });

  const first = storage.read();
  assert.equal(first.version, 2);
  assert.equal(first.plotScaleCard, "linear");
  assert.equal(migrations, 1);

  storage.save(first);
  const second = storage.read();
  assert.equal(second.version, 2);
  assert.equal(migrations, 1); // saved state carries version 2, no re-migration
});

test("versioned storage returns stamped defaults when nothing is stored", () => {
  stubLocalStorage();
  const storage = createVersionedStorage("k", {
    defaults: { flag: true },
    currentVersion: 2,
    migrations: {},
  });
  assert.deepEqual(storage.read(), { flag: true, version: 2 });
});
