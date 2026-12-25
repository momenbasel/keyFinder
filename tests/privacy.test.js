const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

function background(ids) {
  const state = {
    rows: ids.map((id) => ({ id, match: "synthetic" })),
    badge: null,
    failWrites: false,
  };
  const event = { addListener() {} };
  let message;
  const chrome = {
    tabs: { onUpdated: event, onRemoved: event },
    runtime: {
      onInstalled: event,
      onMessage: { addListener(handler) { message = handler; } },
    },
    storage: {
      local: {
        async get() { return { kf_findings: structuredClone(state.rows) }; },
        async set(data) {
          if (state.failWrites) throw new Error("Write failed");
          state.rows = data.kf_findings;
        },
      },
    },
    action: { setBadgeText({ text }) { state.badge = text; } },
  };
  vm.runInNewContext(readFileSync(join(__dirname, "../js/background.js"), "utf8"), { chrome });
  state.send = (request) => new Promise((resolve) => {
    assert.equal(message(request, {}, (response) => resolve(structuredClone(response))), true);
  });
  state.remove = (ids) => state.send({ type: "removeFindings", ids });
  return state;
}

test("the popup count contains no finding data", async () => {
  const db = background(["first", "second"]);
  assert.deepEqual(await db.send({ type: "getFindingCount" }), { count: 2 });
});

test("deletion preserves later arrivals and tolerates previously removed rows", async () => {
  const db = background(["reviewed", "arrival"]);
  assert.deepEqual(await db.remove(["reviewed", "gone"]), { ok: true, removed: 1 });
  assert.deepEqual(db.rows.map((row) => row.id), ["arrival"]);
  assert.equal(db.badge, "1");
});

test("malformed requests and ambiguous identifiers leave storage untouched", async () => {
  const db = background(["duplicate", "duplicate"]);
  for (const ids of [null, [], [""], [1], ["duplicate", "gone"]]) {
    assert.deepEqual(await db.remove(ids), { ok: false });
  }
  assert.equal(db.rows.length, 2);
  assert.equal(db.badge, null);
});

test("a failed write does not clear the badge or block later deletions", async () => {
  const db = background(["first", "second"]);
  db.failWrites = true;
  assert.deepEqual(await db.remove(["first"]), { ok: false });
  assert.equal(db.rows.length, 2);
  assert.equal(db.badge, null);
  db.failWrites = false;
  await Promise.all([db.remove(["first"]), db.remove(["second"])]);
  assert.equal(db.rows.length, 0);
  assert.equal(db.badge, "");
});
