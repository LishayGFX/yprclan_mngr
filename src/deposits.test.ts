import { test } from "node:test";
import assert from "node:assert/strict";
process.env.DB_PATH = ":memory:";
const { snapshot, submit, decide, totals, changed, clanDate } =
  await import("./deposits.ts");
const { db } = await import("./core.ts");
test("daily roster includes offline members and cannot duplicate credit", () => {
  const d = "2026-10-02";
  snapshot(d, ["offline", "online"], 100000);
  snapshot(d, ["late"], 200000);
  assert.equal(submit(d, "offline", "100", "link", 100), true);
  assert.equal(submit(d, "offline", "100", "link", 100), false);
  assert.equal(submit(d, "late", "101", "link", 101), false);
  assert.equal(decide("100", true).d, d);
  assert.throws(() => decide("100", true));
  assert.equal(submit(d, "offline", "102", "link", 102), false);
  assert.match(totals(d, d), /100,000\*\* \/ 200,000/);
});
test("replacement, stale buttons, edited proof and late confirmation", () => {
  const d = "2026-11-02";
  snapshot(d, ["online"], 100000);
  submit(d, "online", "200", "link", 200);
  decide("200", false);
  submit(d, "online", "201", "link", 201);
  changed("201");
  assert.throws(() => decide("201", true));
  submit(d, "online", "202", "link", 202);
  submit(d, "online", "203", "link", 203);
  assert.throws(() => decide("202", true));
  snapshot("2026-11-03", ["online"], 100000);
  assert.equal(decide("203", true).d, d);
  assert.match(totals(d, d), /Outstanding 0/);
});
test("leave automatically ends and seven days of dues total 700k", () => {
  db.prepare(
    "INSERT INTO leaves(uid,start,finish,reason,state) VALUES(?,?,?,?,?)",
  ).run("away", "2026-12-01", "2026-12-06", "holiday", "approved");
  for (let n = 1; n <= 7; n++) snapshot("2026-12-0" + n, ["a", "away"], 100000);
  assert.match(totals("2026-12-01", "2026-12-07"), /800,000/);
  assert.equal(
    db.prepare("SELECT count(*) n FROM dues WHERE uid='a'").get()?.n,
    7,
  );
});
test("Israel civil day boundaries in winter and daylight saving", () => {
  assert.equal(
    clanDate(Date.parse("2026-01-01T21:59:00Z"), "00:00"),
    "2026-01-01",
  );
  assert.equal(
    clanDate(Date.parse("2026-01-01T22:00:00Z"), "00:00"),
    "2026-01-02",
  );
  assert.equal(
    clanDate(Date.parse("2026-06-01T21:00:00Z"), "00:00"),
    "2026-06-02",
  );
  assert.equal(
    clanDate(Date.parse("2026-06-01T21:00:00Z"), "01:00"),
    "2026-06-01",
  );
});
import type { ChatInputCommandInteraction, Guild } from "discord.js";
import type { UI, Config } from "./core.ts";
const { upload, report, review, handle } = await import("./deposits.ts");
const { day, save } = await import("./core.ts");
save({ cutoff: "00:00", proof: "proof-channel" } as Config);
test("large slash proof rejected before transfer", async () => {
  const i = {
    channelId: "proof-channel",
    options: {
      getAttachment: () => ({ size: 12_000_000, contentType: "image/png" }),
    },
    attachmentSizeLimit: 10_000_000,
  } as unknown as ChatInputCommandInteraction;
  await assert.rejects(upload(i, {} as Guild), /too large/);
});
test("queue navigates 150 entries and clamps stale offsets, reports fit Discord", () => {
  const d = "2024-10-07";
  const ids = Array.from({ length: 150 }, (_, n) =>
    String(n).padStart(20, "0"),
  );
  snapshot(d, ids, 100000);
  for (const uid of ids) submit(d, uid, uid, "link", Number(uid.slice(-2)));
  assert.match(review(120).body, /121 of 150/);
  assert.match(review(500).body, /150 of 150/);
  assert.equal(review(120).rows[1].toJSON().components.length, 2);
  const pages = report(d);
  assert.ok(pages.length > 1);
  assert.ok(pages.every((p) => p.length <= 1800));
});
test("explicit verification gates reminders and stale clicks never duplicate them", async () => {
  const d = day();
  db.prepare("DELETE FROM deposit_days WHERE d=?").run(d);
  db.prepare("DELETE FROM dues WHERE d=?").run(d);
  snapshot(d, ["test-member"], 100000, true);
  const sent: string[] = [];
  const g = {
    client: { users: { send: (id: string) => sent.push(id) } },
  } as unknown as Guild;
  const run = (customId: string) =>
    handle(
      {
        customId,
        user: { id: "officer" },
        inCachedGuild: () => true,
        memberPermissions: { has: () => true },
        reply: async () => {},
      } as unknown as UI,
      g,
    );
  await run("d:remind");
  assert.deepEqual(sent, []);
  await run("d:verified:" + d);
  await run("d:verified:" + d);
  assert.deepEqual(sent, ["test-member"]);
});
