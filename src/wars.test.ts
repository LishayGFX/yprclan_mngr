import { test } from "node:test";
import assert from "node:assert/strict";
import { schedule, assign, reminder, render } from "./wars.ts";
type War = Parameters<typeof assign>[0];
function war(size = 4): War {
  return {
    id: "war",
    revision: 1,
    opponent: "XYZ",
    size,
    ...schedule("2030-01-01 23:50", "2030-01-02 00:30"),
    vc: "123",
    code: "EU-1234",
    copy: false,
    players: {},
    locked: false,
    state: "active",
    votes: {},
  };
}
for (const size of [4, 6, 12])
  test("starter limit and substitute promotion " + size, () => {
    const w = war(size);
    for (let j = 0; j <= size; j++)
      w.players[String(j)] = { choice: "available" };
    for (let j = 0; j < size; j++) assign(w, String(j), "starter", []);
    assert.throws(() => assign(w, String(size), "starter", []), /full/);
    assign(w, String(size), "sub", []);
    assign(w, "0", undefined, []);
    assign(w, String(size), "starter", []);
    assert.equal(w.players[size].seat, "starter");
    assert.equal(render(w).toJSON().type, 17);
  });
test("overlapping assignments and bench preference", () => {
  const w = war(),
    other = war();
  other.id = "other";
  w.players["1"] = { choice: "bench" };
  other.players["1"] = { choice: "available", seat: "starter" };
  assert.throws(() => assign(w, "1", "starter", []), /substitute/);
  assert.throws(() => assign(w, "1", "sub", [other]), /already/);
});
test("overnight Jerusalem schedule, invalid dates, cancelled reminders", () => {
  const w = war();
  assert.equal(w.end - w.start, 40 * 60000);
  assert.equal(w.start - w.open, 15 * 60000);
  assert.equal(reminder(w, w.open), "Check-in open");
  assert.equal(reminder(w, w.start - 3600000), "Starting within an hour");
  assert.equal(reminder(w, w.start), "");
  w.state = "cancelled";
  assert.equal(reminder(w, w.open), "");
  assert.throws(() => schedule("2030-01-01 13:30", "2030-01-01 13:00"));
  assert.throws(() => schedule("2030-02-30 13:30", "2030-03-01 13:00"));
});
import { db, save, type UI } from "./core.ts";
import { handle } from "./wars.ts";
import {
  Collection,
  type Guild,
  type InteractionReplyOptions,
} from "discord.js";
test("officers publish once and reschedule with a fresh signup list", async () => {
  save({
    clan: "1",
    officer: "2",
    board: "3",
    ops: "4",
    proof: "5",
    logs: "6",
    wars: "7",
    elite: "8",
    teams: [],
    fixed: [],
    warVC: "9",
    cutoff: "00:00",
    amount: 100000,
  });
  const deliveries: string[] = [];
  const guild = {
    client: { users: { send: (id: string) => deliveries.push(id) } },
    members: { cache: new Collection() },
  } as unknown as Guild;
  const values: Record<string, string> = {
    name: "Alpha",
    size: "12",
    start: "2099-04-10 20:00",
    end: "2099-04-10 21:00",
    open: "",
  };
  let confirm = "";
  const act = (customId: string, admin = true) =>
    handle(
      {
        customId,
        user: { id: "42" },
        inCachedGuild: () => true,
        memberPermissions: { has: () => admin },
        member: { roles: { cache: new Collection() } },
        isModalSubmit: () => customId.startsWith("w:preview"),
        isUserSelectMenu: () => false,
        fields: { getTextInputValue: (s: string) => values[s] },
        reply: (options: InteractionReplyOptions) => {
          const payload = JSON.stringify(options);
          confirm = payload.match(/w:confirm:[\w-]+/)?.[0] || confirm;
        },
      } as unknown as UI,
      guild,
    );
  await assert.rejects(act("w:preview", false), /Clan/);
  await act("w:preview");
  await act(confirm);
  await assert.rejects(act(confirm), /Expired/);
  const read = () =>
    JSON.parse(String(db.prepare("SELECT data FROM wars").get()?.data)) as War;
  const initial = read();
  assert.equal(initial.size, 12);
  initial.players["42"] = { choice: "available", seat: "starter" };
  db.prepare("UPDATE wars SET data=?").run(JSON.stringify(initial));
  values.start = "2099-04-10 19:00";
  await act("w:preview:" + initial.id + ":1");
  await act(confirm);
  assert.deepEqual(deliveries, ["42"]);
  assert.deepEqual(read().players, {});
  assert.equal(read().revision, 2);
  await assert.rejects(act("w:yes:" + initial.id + ":1"), /latest/);
  await act("w:yes:" + initial.id + ":2");
  assert.equal(read().state, "cancelled");
});
