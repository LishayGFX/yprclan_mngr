import { DateTime } from "luxon";
import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelType,
  UserSelectMenuBuilder,
  type Guild,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import {
  db,
  cfg,
  members,
  officer,
  type UI,
  card,
  row,
  btn,
  modal,
  reply,
  publish,
  dm,
  audit,
  mainCode,
  messageLink,
} from "./core.ts";

type Seat = "starter" | "sub";
type Player = {
  choice: "available" | "bench" | "out";
  seat?: Seat;
  here?: boolean;
  reminders?: string[];
};
type War = {
  id: string;
  revision: number;
  opponent: string;
  size: number;
  open: number;
  start: number;
  end: number;
  vc: string;
  code: string;
  copy: boolean;
  players: Record<string, Player>;
  locked: boolean;
  state: "active" | "cancelled" | "finished";
  score?: string;
  attendanceSent?: boolean;
  votes: Record<string, string>;
};
db.exec(
  "CREATE TABLE IF NOT EXISTS wars(id TEXT PRIMARY KEY,data TEXT NOT NULL,dirty INTEGER DEFAULT 1)",
);
const drafts = new Map<string, { war: War; expires: number }>();
function all(): War[] {
  return db
    .prepare("SELECT data FROM wars")
    .all()
    .map((r) => JSON.parse(String(r.data)) as War)
    .sort((a, b) => a.start - b.start);
}
function save(w: War) {
  db.prepare("INSERT OR REPLACE INTO wars(id,data) VALUES(?,?)").run(
    w.id,
    JSON.stringify(w),
  );
}
const local = (ms: number) =>
  DateTime.fromMillis(ms, { zone: "Asia/Jerusalem" }).toFormat(
    "yyyy-MM-dd HH:mm",
  );
function time(s: string) {
  const t = DateTime.fromFormat(s.trim(), "yyyy-MM-dd HH:mm", {
    zone: "Asia/Jerusalem",
  });
  if (
    !t.isValid ||
    local(t.toMillis()) !== s.trim() ||
    t.getPossibleOffsets().length > 1
  )
    throw Error("Enter an unambiguous Israel time as YYYY-MM-DD HH:mm.");
  return t.toMillis();
}
export function schedule(start: string, end: string, open = "") {
  const s = time(start),
    e = time(end),
    o = open.trim() ? time(open) : s - 900000;
  if (!(o < s && s < e))
    throw Error(
      "Check-in must precede start and end must follow start. Include the full date for overnight wars.",
    );
  return { start: s, end: e, open: o };
}
const seats = (w: War, seat: Seat) =>
  Object.keys(w.players).filter((id) => w.players[id].seat === seat);
const tag = (id: string) => "<@" + id + ">";
const title = (w: War) =>
  "YPR vs " + w.opponent + " • " + w.size + "v" + w.size;
const overlaps = (a: War, b: War) =>
  a.id !== b.id && b.state === "active" && a.open < b.end && b.open < a.end;
export function assign(
  w: War,
  id: string,
  seat: Seat | undefined,
  others: War[],
) {
  const p = w.players[id];
  if (!p || p.choice === "out")
    throw Error("Choose someone who has signed up.");
  if (seat && others.some((b) => overlaps(w, b) && b.players[id]?.seat))
    throw Error("This player already has a match at that time.");
  if (seat === "starter") {
    if (p.choice === "bench")
      throw Error("This player selected substitute only.");
    if (seats(w, seat).length >= w.size && p.seat !== seat)
      throw Error("Starting roster full. Move someone to the bench first.");
  }
  if (seat === "sub" && seats(w, seat).length >= 12 && p.seat !== seat)
    throw Error("Bench full.");
  p.seat = seat;
  if (!seat) p.here = false;
  w.locked = false;
}
export function reminder(w: War, ms: number) {
  if (w.state !== "active" || ms >= w.start) return "";
  if (ms >= w.open) return "Check-in open";
  return ms >= w.start - 3600000 ? "Starting within an hour" : "";
}
function details(w: War) {
  const code =
    w.copy && w.code !== mainCode()
      ? "⚠ Reconfirm server"
      : w.code || "Pending";
  return [
    "Israel time • <t:" + Math.floor(w.start / 1000) + ":R>",
    "Check-in " + local(w.open),
    "Start " + local(w.start) + " → " + local(w.end),
    "<#" + w.vc + "> • Server **" + code + "**",
  ].join("\n");
}
function summary(w: War) {
  const tally: Record<string, number> = {};
  for (const vote of Object.values(w.votes))
    tally[vote] = (tally[vote] || 0) + 1;
  const leaders = Object.keys(tally).filter(
    (id) => tally[id] === Math.max(...Object.values(tally)),
  );
  return (
    (w.score || "Unscored") +
    " • MVP " +
    (leaders.map(tag).join(", ") || "Voting open")
  );
}
const button = (w: War, a: string, l: string, s = ButtonStyle.Secondary) =>
  btn("w:" + a + ":" + w.id + ":" + w.revision, l, s);
export function render(w: War) {
  const b = (a: string, l: string, s?: ButtonStyle) => button(w, a, l, s);
  const ms = Date.now();
  const list = (seat: Seat) =>
    seats(w, seat)
      .map(
        (id) =>
          (w.players[id].here ? "✅ " : ms >= w.start ? "❌ " : "⏳ ") +
          tag(id),
      )
      .join(" · ") || "—";
  const starters = seats(w, "starter").length;
  const body = [
    details(w),
    "**Starters " +
      starters +
      "/" +
      w.size +
      " • " +
      (w.size - starters) +
      " open**",
    list("starter"),
    "**Substitutes**",
    list("sub"),
  ];
  const actions = [];
  if (w.state === "active") {
    body.push(w.locked ? "🔒 Locked" : "Roster open");
    if (ms < w.start)
      actions.push(
        row(
          ...(w.locked
            ? []
            : [
                b("available", "Available", ButtonStyle.Success),
                b("bench", "Sub only"),
              ]),
          b("out", "Unavailable", ButtonStyle.Danger),
        ),
      );
    actions.push(
      row(
        ...(ms >= w.open && ms < w.start
          ? [b("here", "Check in", ButtonStyle.Success)]
          : []),
        b("manage", "Manage"),
        b("stats", "War stats"),
      ),
    );
  } else if (w.state === "finished") {
    body.push(summary(w));
    actions.push(row(b("vote", "Vote MVP"), b("stats", "War stats")));
  } else body.push("Cancelled");
  return card(
    title(w),
    body.join("\n"),
    actions,
    w.state === "cancelled" ? 0x777777 : 0x5067ed,
  );
}
export function controls() {
  return [
    btn("w:create", "Create war"),
    btn("w:calendar", "War calendar"),
    btn("w:stats", "War stats"),
  ];
}
const upcoming = () =>
  all().filter((w) => w.state === "active" && Date.now() < w.end);
export function nextWar() {
  const w = upcoming()[0];
  return w
    ? title(w) + " <t:" + Math.floor(w.start / 1000) + ":R>"
    : "None scheduled";
}
function calendar(g: Guild, wars: War[]) {
  return (
    wars
      .map(
        (w) =>
          "[" +
          title(w) +
          "](" +
          messageLink(g, "war-" + w.id) +
          ") • " +
          local(w.start),
      )
      .join("\n") || "No wars scheduled."
  );
}
function editor(i: UI, w?: War) {
  return modal(
    i,
    "w:preview" + (w ? ":" + w.id + ":" + w.revision : ""),
    "Schedule • Israel time",
    ["name", "Opponent", "Clan name", w?.opponent],
    ["size", "Players per side", "4, 6 or 12", w?.size.toString()],
    ["start", "Start date and time", "YYYY-MM-DD HH:mm", w && local(w.start)],
    ["end", "End date and time", "YYYY-MM-DD HH:mm", w && local(w.end)],
    [
      "open",
      "Check-in date and time",
      "Blank = 15 minutes early",
      w && local(w.open),
      true,
    ],
  );
}
function picker(w: War, action: string) {
  const menu = new UserSelectMenuBuilder()
    .setCustomId("w:" + action + ":" + w.id + ":" + w.revision)
    .setPlaceholder(
      action === "mvp" ? "Choose MVP" : "Choose player • " + action,
    );
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    menu,
  );
}
function notify(g: Guild, w: War, ids: string[], message: string) {
  for (const id of ids)
    void dm(
      g,
      id,
      title(w) +
        " • " +
        local(w.start) +
        " Israel • " +
        message +
        " " +
        messageLink(g, "war-" + w.id),
    );
}

export async function handle(i: UI, g: Guild) {
  const [, a, id, rev] = i.customId.split(":");
  const uid = i.user.id,
    admin = officer(i),
    clan = members(g).some((m) => m.id === uid);
  const ms = Date.now();
  if (!admin && !clan) throw Error("Clan members only.");
  const wars = all(),
    old = wars.find((x) => x.id === id);
  if (a === "calendar") return reply(i, calendar(g, upcoming().slice(0, 10)));
  if (a === "stats") {
    const history = wars.filter((w) => w.state === "finished");
    const lines = [4, 6, 12].map((n) => {
      const scored = history.filter((w) => w.size === n && w.score);
      const wins = scored.filter((w) => {
        const [us, them] = w.score!.split("-").map(Number);
        return us > them;
      }).length;
      return (
        n +
        "v" +
        n +
        " • " +
        wins +
        "/" +
        scored.length +
        " wins" +
        (scored.length
          ? " (" + Math.round((wins / scored.length) * 100) + "%)"
          : "")
      );
    });
    const played = history.filter((w) => w.players[uid]?.seat === "starter");
    return reply(
      i,
      [
        ...lines,
        "Your starter check-ins " +
          played.filter((w) => w.players[uid].here).length +
          "/" +
          played.length,
        ...history
          .slice(-8)
          .reverse()
          .map((w) => title(w) + " • " + local(w.start) + " • " + summary(w)),
      ]
        .join("\n")
        .slice(0, 1800),
    );
  }
  if (
    !admin &&
    !["available", "bench", "out", "here", "vote", "mvp"].includes(a)
  )
    throw Error("Officer access required.");
  if (a === "create") return editor(i);
  if (a === "preview" && i.isModalSubmit()) {
    if (id && (!old || old.revision !== Number(rev) || old.state !== "active"))
      throw Error("Expired edit.");
    const field = (name: string) => i.fields.getTextInputValue(name).trim();
    const size = Number(field("size")),
      opponent = field("name");
    if (
      ![4, 6, 12].includes(size) ||
      !/^[-\p{L}\p{N} ._]{1,32}$/u.test(opponent)
    )
      throw Error("Use a short plain clan name and 4, 6 or 12 players.");
    const times = schedule(field("start"), field("end"), field("open"));
    if (times.start <= ms) throw Error("Start must be in the future.");
    const draft: War = {
      id: id || crypto.randomUUID(),
      revision: Number(rev || 0) + 1,
      ...times,
      size,
      opponent,
      vc: old?.vc || cfg().warVC,
      code: old?.code || "",
      copy: old?.copy || false,
      players: {},
      locked: false,
      state: "active",
      votes: {},
    };
    const confirmation = crypto.randomUUID();
    drafts.set(uid + confirmation, { war: draft, expires: ms + 300000 });
    return reply(
      i,
      title(draft) +
        "\n" +
        details(draft) +
        (old
          ? "\nRescheduling clears signups and requests reconfirmation."
          : "") +
        (wars.some((b) => overlaps(draft, b) && b.vc === draft.vc)
          ? "\n⚠ Voice channel conflict. Change venue after publishing."
          : ""),
      [row(btn("w:confirm:" + confirmation, "Confirm schedule"))],
    );
  }
  if (a === "confirm") {
    const d = drafts.get(uid + id);
    const previous = wars.find((x) => x.id === d?.war.id);
    if (
      !d ||
      d.expires < ms ||
      d.war.start <= ms ||
      d.war.revision !== (previous?.revision || 0) + 1 ||
      (previous && previous.state !== "active")
    )
      throw Error("Expired preview. Start again.");
    drafts.delete(uid + id);
    save(d.war);
    audit(uid, "Scheduled " + title(d.war) + " " + local(d.war.start));
    if (previous)
      notify(
        g,
        d.war,
        Object.keys(previous.players),
        "Schedule changed. Please sign up again.",
      );
    return reply(
      i,
      "Scheduled. Use Manage on the war card to set the server or VC.",
    );
  }
  if (!old || old.revision !== Number(rev))
    throw Error("Use the latest war card.");
  const w = old,
    p = w.players[uid];
  const b = (a: string, l: string) => button(w, a, l);
  const selected = i.isUserSelectMenu() ? i.values[0] : "";
  if (a === "vote" || a === "mvp") {
    if (w.state !== "finished" || !p?.seat)
      throw Error("Only the final lineup can vote.");
    if (a === "vote")
      return reply(i, "Choose another player on the final roster.", [
        picker(w, "mvp"),
      ]);
    if (!w.players[selected]?.seat || selected === uid)
      throw Error("Choose another roster member.");
    w.votes[uid] = selected;
    save(w);
    return reply(i, "MVP vote saved.");
  }
  if (w.state !== "active") throw Error("War closed.");
  const roster = () => Object.keys(w.players).filter((x) => w.players[x].seat);
  if (a === "manage") {
    const choices = Object.entries(w.players)
      .filter(([, v]) => !v.seat && v.choice !== "out")
      .map(([x, v]) => tag(x) + " " + v.choice);
    return reply(
      i,
      ("Unassigned signups\n" + (choices.join("\n") || "None")).slice(0, 1700),
      [
        picker(w, "starter"),
        picker(w, "sub"),
        picker(w, "remove"),
        row(
          b("lock", w.locked ? "Unlock" : "Lock"),
          b("venue", "Server / VC"),
          b("ping", "Remind"),
        ),
        row(
          b("edit", "Reschedule"),
          b("finish", "Record result"),
          b("cancel", "Cancel war"),
        ),
      ],
    );
  }
  if (a === "edit") return editor(i, w);
  if (a === "venue")
    return modal(
      i,
      "w:set:" + id + ":" + rev,
      "War location",
      ["code", "Server code, MAIN to copy, or blank", "EU-0000", w.code, true],
      ["vc", "Voice channel ID", "Voice ID", w.vc],
    );
  if (a === "set" && i.isModalSubmit()) {
    const code = i.fields.getTextInputValue("code").trim().toUpperCase(),
      vc = i.fields.getTextInputValue("vc").trim();
    if (
      !/^[A-Z0-9-]{0,24}$/.test(code) ||
      g.channels.cache.get(vc)?.type !== ChannelType.GuildVoice
    )
      throw Error("Invalid code or voice channel ID.");
    if (wars.some((b) => overlaps(w, b) && b.vc === vc))
      throw Error("Voice channel already booked.");
    w.copy = code === "MAIN";
    w.code = w.copy ? mainCode() : code;
    w.vc = vc;
    if (w.copy && !w.code) throw Error("Main code pending.");
    notify(g, w, roster(), "Location updated.");
  } else if (["starter", "sub", "remove"].includes(a)) {
    if (!members(g).some((m) => m.id === selected) && a !== "remove")
      throw Error("Choose a clan member.");
    assign(
      w,
      selected,
      a === "starter" ? "starter" : a === "sub" ? "sub" : undefined,
      wars,
    );
    notify(
      g,
      w,
      [selected],
      "Roster update • " + (w.players[selected].seat || "unassigned"),
    );
  } else if (["available", "bench", "out"].includes(a)) {
    if (ms >= w.start || !clan || (w.locked && a !== "out"))
      throw Error("Registration closed.");
    if (p?.seat && a !== "out")
      throw Error("Withdraw first to change your preference.");
    w.players[uid] = { choice: a as Player["choice"] };
    if (p?.seat) w.locked = false;
  } else if (a === "here") {
    if (!p?.seat || ms < w.open || ms >= w.start)
      throw Error("Check-in unavailable.");
    p.here = true;
  } else if (a === "lock") {
    if (!w.locked && seats(w, "starter").length < w.size)
      throw Error("Fill all starting places before locking.");
    w.locked = !w.locked;
  } else if (a === "ping") notify(g, w, roster(), "Match reminder");
  else if (a === "cancel")
    return reply(i, "Cancel " + title(w) + "?", [
      row(b("yes", "Confirm cancellation")),
    ]);
  else if (a === "yes") {
    w.state = "cancelled";
    notify(g, w, roster(), "Cancelled");
  } else if (a === "finish")
    return modal(i, "w:score:" + id + ":" + rev, "Archive war", [
      "score",
      "Score • YPR first",
      "3-1 or blank",
      "",
      true,
    ]);
  else if (a === "score" && i.isModalSubmit()) {
    if (ms < w.start) throw Error("Match has not started.");
    const score = i.fields.getTextInputValue("score").trim();
    if (score && !/^\d{1,3}-\d{1,3}$/.test(score))
      throw Error("Example score 3-1.");
    w.score = score;
    w.state = "finished";
  } else throw Error("Unknown war action.");
  save(w);
  audit(uid, "War " + a + " " + title(w) + (selected ? " " + selected : ""));
  return reply(i, "Updated • " + title(w));
}
export async function tick(g: Guild) {
  for (const [uid, d] of drafts) if (d.expires < Date.now()) drafts.delete(uid);
  for (const r of db
    .prepare(
      "SELECT id FROM wars WHERE dirty=1 OR json_extract(data,'$.state')='active'",
    )
    .all()) {
    const fresh = db
      .prepare("SELECT data FROM wars WHERE id=?")
      .get(String(r.id));
    if (!fresh) continue;
    const w = JSON.parse(String(fresh.data)) as War;
    const text = reminder(w, Date.now());
    if (w.state === "active" && Date.now() >= w.start && !w.attendanceSent) {
      const starters = seats(w, "starter");
      const missing = starters.filter((id) => !w.players[id].here);
      if (missing.length || starters.length < w.size) {
        audit(
          g.client.user.id,
          title(w) +
            " • " +
            (w.size - starters.length) +
            " open • Missing check-ins " +
            (missing.map(tag).join(", ") || "none"),
        );
      }
      w.attendanceSent = true;
      save(w);
    }
    if (text)
      for (const [id, p] of Object.entries(w.players)) {
        if (!p.seat || p.here || p.reminders?.includes(text)) continue;
        (p.reminders ??= []).push(text);
        save(w);
        notify(g, w, [id], text);
      }
    const data = JSON.stringify(w);
    await publish(g, cfg().wars, "war-" + w.id, [render(w)]);
    db.prepare("UPDATE wars SET dirty=0 WHERE id=? AND data=?").run(w.id, data);
  }
  await publish(g, cfg().wars, "war-calendar", [
    card("War calendar • Israel time", calendar(g, upcoming().slice(0, 12)), [
      row(btn("w:stats", "War history")),
    ]),
  ]);
}
