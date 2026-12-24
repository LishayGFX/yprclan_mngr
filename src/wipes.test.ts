import { test } from "node:test";
import assert from "node:assert/strict";
import { Collection, type Guild } from "discord.js";
import { DateTime } from "luxon";
import { save, mainCode, day, db, publish, invalidate } from "./core.ts";
import { cycleInfo, mark, panels } from "./wipes.ts";
import { matches } from "./scan.ts";
import { snapshot, totals } from "./deposits.ts";
save({
  clan: "a",
  officer: "b",
  board: "c",
  ops: "d",
  proof: "e",
  logs: "f",
  wars: "g",
  elite: "h",
  teams: [],
  fixed: [],
  warVC: "i",
  cutoff: "00:00",
  amount: 100000,
});
test("new wipe clears code, refuses stale confirmations and preserves daily credits", () => {
  snapshot("2025-03-26", ["one"], 100000);
  db.exec("UPDATE dues SET status='paid'");
  mark("", "2025-03-20", "eu-0007", false);
  assert.equal(mainCode(), "EU-0007");
  mark("2025-03-20", "2025-03-26", "", false);
  assert.equal(mainCode(), "");
  assert.throws(() => mark("2025-03-20", "2025-03-27", "EU-9999", false));
  assert.throws(() => mark("2025-03-26", "2025-03-20", "", true));
  assert.match(totals("2025-03-26", "2025-03-26"), /100,000.*Outstanding 0/);
});
test("Jerusalem daylight saving uses local calendar days", () => {
  assert.equal(
    cycleInfo("2025-03-26", "2025-04-01"),
    "Day 7 of 7 · Next wipe expected 2025-04-02",
  );
  assert.equal(
    day(DateTime.fromISO("2025-04-02T21:00:00Z", { zone: "Asia/Jerusalem" })),
    "2025-04-03",
  );
});
test("officer desk and member header serialize separately", () => {
  const [header, desk] = panels({
    members: { cache: new Collection() },
  } as unknown as Guild);
  assert.doesNotMatch(JSON.stringify(header), /Correct|Mark wipe/);
  assert.match(JSON.stringify(desk), /Mark wipe/);
});
test("unchanged board skips edit and deleted message is replaced", async () => {
  let sent = 0,
    edits = 0;
  const ch = {
    isTextBased: () => true,
    isThread: () => false,
    send: async () => ({ id: String(++sent) }),
    messages: { edit: async () => edits++ },
  };
  const g = {
    channels: { cache: new Map([["c", ch]]) },
    members: { cache: new Collection() },
  } as unknown as Guild;
  const [a, b] = panels(g);
  for (const panel of [a, a, b]) await publish(g, "c", "test", [panel]);
  invalidate("1");
  await publish(g, "c", "test", [a]);
  assert.deepEqual([sent, edits], [2, 1]);
});
test("OCR matches the entire deposit amount only", () => {
  assert.ok(matches("Paid 100,000", 100000));
  assert.ok(matches("100000", 100000));
  assert.ok(!matches("1100000", 100000));
});
