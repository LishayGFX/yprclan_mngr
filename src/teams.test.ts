// Exercise team limits and activity accounting against an isolated database.
import test from "node:test";
import assert from "node:assert/strict";
process.env.DB_PATH = ":memory:";
const { lineup, reserveAlert, recordActivity } = await import("./teams.ts");
const { db } = await import("./core.ts");

const ids = new Set(["a", "b", "c", "d", "e", "f", "g"]);
const elite = ["a", "b", "c"];

test("Elite stays assigned through disconnects and ignores extra players", () => {
  assert.deepEqual(
    lineup(["a", "b", "c", "d"], ids, elite, true, []).spectators,
    ["d"],
  );
  assert.deepEqual(lineup(["b", "g"], ids, elite, true, []).assigned, elite);
  assert.deepEqual(lineup(["b", "g"], ids, ["a", "b"], true, []).assigned, [
    "a",
    "b",
  ]);
});

test("Regular lineup preserves three eligible assignments when a fourth joins", () => {
  const result = lineup(["d", "a", "guest", "g", "e", "f"], ids, elite, false, [
    "g",
    "e",
    "f",
  ]);
  assert.deepEqual(result.assigned, ["g", "e", "f"]);
  assert.deepEqual(result.spectators, ["d", "a", "guest"]);
});

test("Leaving frees a regular slot and a moved player appears on the new team", () => {
  assert.deepEqual(
    lineup(["g", "f", "d"], ids, elite, false, ["g", "e", "f"]).assigned,
    ["g", "f", "d"],
  );
  assert.deepEqual(lineup(["e"], ids, elite, false, []).assigned, ["e"]);
  assert.deepEqual(lineup([], ids, elite, false, ["e"]).assigned, []);
});

test("Recruitment cooldown is enforced per channel", () => {
  assert.ok(reserveAlert("a", 1000));
  assert.ok(!reserveAlert("a", 600999));
  assert.ok(reserveAlert("b", 600999));
  assert.ok(reserveAlert("a", 601000));
});

test("Time in voice credits consecutive samples and ignores downtime", () => {
  recordActivity(new Set(["a", "b"]), 100000);
  recordActivity(new Set(["b", "c"]), 130000);
  recordActivity(new Set(["b", "c"]), 160000);
  recordActivity(new Set(["b", "c"]), 400000);
  assert.equal(
    db.prepare("SELECT seconds FROM team_time WHERE player=?").get("b")
      ?.seconds,
    60,
  );
  assert.equal(
    db.prepare("SELECT seconds FROM team_time WHERE player=?").get("c")
      ?.seconds,
    30,
  );
  assert.equal(
    db.prepare("SELECT seconds FROM team_time WHERE player=?").get("a"),
    undefined,
  );
});

import { Collection, ChannelType, type Guild } from "discord.js";
test("Team panel publishes once, refreshes moves and hides private rooms", async () => {
  const { save } = await import("./core.ts");
  const { tick } = await import("./teams.ts");
  save({
    clan: "clan",
    officer: "officer",
    board: "board",
    ops: "ops",
    proof: "proof",
    logs: "logs",
    wars: "wars",
    elite: "101",
    teams: ["102", "103", "104", "105"],
    fixed: ["a", "b"],
    warVC: "106",
    cutoff: "00:00",
    amount: 100000,
  });
  const roster = new Collection(
    [...ids].map((id) => [
      id,
      { id, user: { bot: false }, roles: { cache: new Set(["clan"]) } },
    ]),
  );
  const channels = new Map<string, unknown>();
  const sent: string[] = [];
  const edits: string[] = [];
  channels.set("board", {
    isTextBased: () => true,
    isThread: () => false,
    send: (message: unknown) => {
      sent.push(JSON.stringify(message));
      return { id: "123" };
    },
    messages: {
      edit: (_id: string, message: unknown) =>
        edits.push(JSON.stringify(message)),
    },
  });
  function room(id: string, players: string[], visible = true) {
    channels.set(id, {
      type: ChannelType.GuildVoice,
      viewable: true,
      permissionsFor: () => ({ has: () => visible }),
      members: roster.filter((m) => players.includes(m.id)),
    });
  }
  room("101", ["a", "b", "c", "d"]);
  room("102", ["e"]);
  room("103", []);
  room("104", []);
  room("105", ["g"], false);
  const g = {
    id: "1",
    members: { cache: roster },
    channels: { cache: channels },
  } as unknown as Guild;
  await tick(g);
  await tick(g);
  assert.equal(sent.length, 1);
  assert.equal(edits.length, 0);
  assert.match(sent[0], /Spectating • <@c> <@d>/);
  assert.doesNotMatch(sent[0], /<@g>|<#105>/);
  room("102", []);
  room("103", ["e"]);
  await tick(g);
  assert.equal(edits.length, 1);
  assert.match(edits[0], /<#103> · 1\/3/);
  assert.equal(edits[0].split("<@e>").length, 2);
});
