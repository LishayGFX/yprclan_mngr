import { DateTime } from "luxon";
import { type Guild, ButtonStyle } from "discord.js";
import {
  db,
  cfg,
  day,
  now,
  mainCode,
  btn,
  row,
  reply,
  modal,
  officer,
  audit,
  ign,
  card,
  publish,
  members,
  type UI,
} from "./core.ts";
import * as teams from "./teams.ts";
import * as wars from "./wars.ts";
import * as deposits from "./deposits.ts";
function date(s: string) {
  const t = DateTime.fromISO(s, { zone: "Asia/Jerusalem" });
  if (!t.isValid || t.toISODate() !== s) throw Error("Use YYYY-MM-DD.");
  return t;
}
function latest() {
  return String(db.prepare("SELECT max(start) s FROM cycles").get()?.s ?? "");
}
export function normalize(s: string) {
  const code = s.trim().toUpperCase();
  if (code && !/^[A-Z]{2,5}-[0-9]{4}$/.test(code))
    throw Error("Use a code like EU-0007.");
  return code;
}
export function mark(
  previous: string,
  start: string,
  code: string,
  edit: boolean,
) {
  date(start);
  if (previous !== latest() || start > day())
    throw Error("Check the current wipe and date.");
  const valid = normalize(code);
  if (edit) {
    const prior = db
      .prepare("SELECT max(start) s FROM cycles WHERE start<?")
      .get(previous)?.s;
    if (!previous || (prior && String(prior) >= start))
      throw Error("Choose a date after the previous wipe.");
    db.prepare("UPDATE cycles SET start=?,alerted=0 WHERE start=?").run(
      start,
      previous,
    );
  } else {
    if (start <= previous)
      throw Error(
        "This date already belongs to an earlier wipe. Edit the current one instead.",
      );
    db.prepare("INSERT INTO cycles(start,code) VALUES(?,?)").run(start, valid);
  }
}
export function cycleInfo(start: string, today: string) {
  if (!start) return "Waiting for the first wipe";
  const n = date(today).diff(date(start), "days").days + 1;
  return `Day ${n} of 7 · ${n > 7 ? "Wipe due since" : "Next wipe expected"} ${date(start).plus({ days: 7 }).toISODate()}`;
}
function history() {
  const list = db
    .prepare("SELECT * FROM cycles ORDER BY start DESC LIMIT 12")
    .all();
  return (
    list
      .map(
        (c, j) =>
          `**${c.start} · ${c.code || "No code"}**\n${deposits.totals(
            String(c.start),
            j
              ? date(String(list[j - 1].start))
                  .minus({ days: 1 })
                  .toISODate()!
              : day(),
          )}`,
      )
      .join("\n") || "No wipes yet."
  );
}
export async function handle(i: UI) {
  const [, action, a, b, c, d] = i.customId.split(":");
  const start = latest(),
    actor = i.user.id;
  const field = (k: string) =>
    i.isModalSubmit() ? i.fields.getTextInputValue(k).trim() : "";
  if (action === "ign")
    return modal(i, "c:name", "Register game name", [
      "name",
      "In-game name",
      "Letters, digits, spaces, _ or -",
      ign(actor),
    ]);
  if (action === "name") {
    const name = field("name");
    if (!/^[\p{L}\p{N} _-]{1,32}$/u.test(name))
      throw Error("Choose a valid game name (1–32 characters).");
    db.prepare("INSERT OR REPLACE INTO profiles VALUES(?,?)").run(actor, name);
    audit(actor, "Updated game name to " + name);
    return reply(i, "Saved **" + name + "**");
  }
  if (!officer(i)) throw Error("Officers only.");
  if (action === "stats") return reply(i, history());
  if (action === "new" || action === "edit") {
    const edit = action === "edit";
    if (edit && !start) throw Error("Mark a wipe first.");
    return modal(
      i,
      "c:preview:" + action + ":" + start,
      edit ? "Edit wipe date" : "Mark wipe",
      ["date", "Start date in Israel", "YYYY-MM-DD", edit ? start : day()],
      [
        "code",
        edit
          ? "Code retained (use Set code to edit)"
          : "New server code (optional)",
        "EU-0000",
        edit ? mainCode() : "",
        true,
      ],
    );
  }
  if (action === "preview") {
    const when = field("date"),
      code = normalize(field("code"));
    date(when);
    if (a === "edit" && code !== mainCode())
      throw Error("Use Set code to change the code.");
    return reply(
      i,
      `Confirm ${a} wipe beginning **${when}** · ${code || "Awaiting server code"}? Daily deposits are preserved.`,
      [
        row(
          btn(
            ["c", "confirm", a, b, when, code].join(":"),
            "Confirm wipe",
            ButtonStyle.Primary,
          ),
        ),
      ],
    );
  }
  if (action === "confirm") {
    mark(b, c, d, a === "edit");
    audit(actor, "Wipe " + a + " · " + c);
    return reply(i, "Wipe saved. " + cycleInfo(c, day()));
  }
  if (action === "code") {
    if (!start) throw Error("Mark a wipe first.");
    return modal(i, "c:set:" + start + ":" + mainCode(), "Set server code", [
      "code",
      "Main server",
      "EU-0000",
      mainCode(),
    ]);
  }
  if (action === "set") {
    if (a !== start) throw Error("The wipe changed. Open the current panel.");
    const code = normalize(field("code"));
    if (
      !code ||
      !db
        .prepare("UPDATE cycles SET code=? WHERE start=? AND code=?")
        .run(code, a, b).changes
    )
      throw Error("Reopen the current wipe and enter its code.");
    audit(actor, "Main server updated to " + code);
    return reply(i, "Main server set to " + code);
  }
  throw Error("Open the current panel.");
}
export function panels(g: Guild) {
  const s = latest(),
    info = cycleInfo(s, day()),
    code = mainCode() || "Awaiting server code";
  return [
    card(
      "YPRClan  /  Rob Run",
      `**Main server**  ·  ${code}\n${info}\n**Next war**  ·  ${wars.nextWar()}`,
      [
        row(
          btn("d:mine", "My deposit", ButtonStyle.Primary),
          btn("c:ign", "Game name"),
          btn("w:calendar", "War calendar"),
          btn("w:stats", "War stats"),
        ),
      ],
      0x6386ff,
    ),
    card(
      "YPRClan  /  Officer desk",
      `**${code}** · ${info}\n${members(g).length} clan members · ${cfg().amount.toLocaleString("en-US")} daily · ${cfg().cutoff} Israel\n${s ? deposits.totals(s, day()) : "Mark the first wipe to begin cycle reporting."}\n-# Use /setup to change channels, roles and daily settings.`,
      [
        row(
          btn("c:new", "Mark wipe", ButtonStyle.Primary),
          btn("c:edit", "Edit date"),
          btn("c:code", "Set code"),
          btn("c:stats", "Wipe history"),
        ),
        row(...teams.controls()),
        row(...deposits.controls()),
        row(...wars.controls()),
      ],
      0xf5ad53,
    ),
  ];
}
export async function tick(g: Guild) {
  const s = latest();
  if (
    s &&
    date(s).plus({ days: 7 }).toISODate()! <= day() &&
    db.prepare("UPDATE cycles SET alerted=1 WHERE start=? AND alerted=0").run(s)
      .changes
  )
    audit(
      g.client.user.id,
      "Wipe due. Confirm the new cycle in the officer panel.",
    );
  const [header, desk] = panels(g);
  await publish(g, cfg().board, "header", [header]);
  await publish(g, cfg().ops, "desk", [desk]);
}
