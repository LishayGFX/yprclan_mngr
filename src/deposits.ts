import { DateTime } from "luxon";
import {
  ButtonStyle,
  MessageFlags,
  type ChatInputCommandInteraction,
  type Guild,
  type Message,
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
  now,
  day,
  ign,
} from "./core.ts";

db.exec(`
CREATE TABLE IF NOT EXISTS deposit_days(d TEXT PRIMARY KEY,dirty INTEGER DEFAULT 1,estimated INTEGER,amount INTEGER);
CREATE TABLE IF NOT EXISTS dues(d TEXT,uid TEXT,status TEXT DEFAULT 'missing',receipt TEXT UNIQUE,link TEXT,submitted INTEGER,reminded INTEGER DEFAULT 0,strike INTEGER DEFAULT 0,PRIMARY KEY(d,uid));
CREATE INDEX IF NOT EXISTS dues_status ON dues(status);
CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,uid TEXT,d TEXT,link TEXT,time INTEGER);
CREATE TABLE IF NOT EXISTS leaves(id INTEGER PRIMARY KEY,uid TEXT,start TEXT,finish TEXT,reason TEXT,state TEXT DEFAULT 'pending');
CREATE TABLE IF NOT EXISTS exemption_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,d TEXT,actor TEXT,reason TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS proof_cursor(channel TEXT PRIMARY KEY,id TEXT);
CREATE TRIGGER IF NOT EXISTS dues_update AFTER UPDATE ON dues BEGIN UPDATE deposit_days SET dirty=1 WHERE d=NEW.d; END;
CREATE TRIGGER IF NOT EXISTS dues_insert AFTER INSERT ON dues BEGIN UPDATE deposit_days SET dirty=1 WHERE d=NEW.d; END;
`);
type Due = {
  d: string;
  uid: string;
  status: string;
  receipt: string | null;
  link: string | null;
  submitted: number;
  strike: number;
};
type Leave = {
  id: number;
  uid: string;
  start: string;
  finish: string;
  reason: string;
  state: string;
};
function date(s: string) {
  const t = DateTime.fromISO(s, { zone: "Asia/Jerusalem" });
  if (!t.isValid || t.toISODate() !== s) throw Error("Use YYYY-MM-DD.");
  return t;
}
function atomic<T>(f: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const v = f();
    db.exec("COMMIT");
    return v;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function clanDate(ms: number, cutoff: string) {
  const t = DateTime.fromMillis(ms, { zone: "Asia/Jerusalem" });
  return (t.toFormat("HH:mm") < cutoff ? t.minus({ days: 1 }) : t).toISODate()!;
}
export function snapshot(
  d: string,
  ids: string[],
  amount: number,
  estimated = false,
) {
  atomic(() => {
    if (
      !db
        .prepare(
          "INSERT OR IGNORE INTO deposit_days(d,estimated,amount) VALUES(?,?,?)",
        )
        .run(d, +estimated, amount).changes
    )
      return;
    const insert = db.prepare(
      "INSERT INTO dues(d,uid,status) VALUES(?,?,CASE WHEN EXISTS(SELECT 1 FROM leaves WHERE uid=? AND state='approved' AND ? BETWEEN start AND finish) THEN 'exempt' ELSE 'missing' END)",
    );
    for (const uid of ids) insert.run(d, uid, uid, d);
  });
}
export function submit(
  d: string,
  uid: string,
  id: string,
  link: string,
  time: number,
) {
  return atomic(() => {
    if (!db.prepare("SELECT 1 FROM dues WHERE d=? AND uid=?").get(d, uid))
      return false;
    if (
      !db
        .prepare("INSERT OR IGNORE INTO receipts VALUES(?,?,?,?,?)")
        .run(id, uid, d, link, time).changes
    )
      return false;
    return !!db
      .prepare(
        "UPDATE dues SET receipt=?,link=?,submitted=?,status='pending' WHERE d=? AND uid=? AND status IN ('missing','replacement','changed','pending') AND (submitted IS NULL OR submitted<?)",
      )
      .run(id, link, time, d, uid, time).changes;
  });
}
export function changed(id: string) {
  db.prepare(
    "UPDATE dues SET status=CASE status WHEN 'paid' THEN 'paid (check proof)' ELSE 'changed' END WHERE receipt=? AND status IN ('pending','paid')",
  ).run(id);
}
export function decide(id: string, approve: boolean) {
  const due = db
    .prepare(
      "UPDATE dues SET status=? WHERE receipt=? AND status='pending' RETURNING *",
    )
    .get(approve ? "paid" : "replacement", id) as Due | undefined;
  if (!due)
    throw Error("Proof already reviewed or replaced. Refresh the queue.");
  return due;
}
export function totals(from: string, to: string) {
  const t = db
    .prepare(
      "SELECT COALESCE(sum(amount),0) target, COALESCE(sum(CASE WHEN status LIKE 'paid%' THEN amount ELSE 0 END),0) paid FROM dues JOIN deposit_days USING(d) WHERE d BETWEEN ? AND ? AND status!='exempt'",
    )
    .get(from, to)!;
  return `Collected **${Number(t.paid).toLocaleString("en-US")}** / ${Number(t.target).toLocaleString("en-US")} · Outstanding ${(Number(t.target) - Number(t.paid)).toLocaleString("en-US")}`;
}
export function report(d: string) {
  const meta = db.prepare("SELECT * FROM deposit_days WHERE d=?").get(d);
  if (!meta) throw Error("No roster for that day.");
  const list = db
    .prepare("SELECT * FROM dues WHERE d=? ORDER BY status,uid")
    .all(d) as Due[];
  const parts = [
    totals(d, d) +
      (meta.estimated
        ? "\n⚠ Reconstructed from current roles after downtime. Verify the roster."
        : ""),
  ];
  for (const s of new Set(list.map((r) => r.status))) {
    const group = list.filter((r) => r.status === s);
    for (let k = 0; k < group.length; k += 40) {
      const line =
        `\n**${s} (${group.length})**\n` +
        group
          .slice(k, k + 40)
          .map((r) => `<@${r.uid}>${r.strike ? " ⚠" : ""}`)
          .join(" ");
      if (parts.at(-1)!.length + line.length > 1800) parts.push("");
      parts[parts.length - 1] += line;
    }
  }
  return parts;
}
function ensureRoster(g: Guild) {
  const today = day();
  const last = db.prepare("SELECT max(d) d FROM deposit_days").get()!.d as
    string | null;
  if (last && last >= today) return;
  if (g.members.cache.size < g.memberCount)
    throw Error("Fetch the complete guild roster before snapshotting.");
  const ids = members(g).map((m) => m.id);
  if (!ids.length)
    throw Error("Empty clan roster. Check the role and GuildMembers intent.");
  let d = last ? date(last).plus({ days: 1 }).toISODate()! : today;
  while (d <= today) {
    snapshot(
      d,
      ids,
      cfg().amount,
      d < today ||
        Boolean(
          last &&
          now().diff(
            DateTime.fromISO(d + "T" + cfg().cutoff, {
              zone: "Asia/Jerusalem",
            }),
            "minutes",
          ).minutes > 5,
        ),
    );
    d = date(d).plus({ days: 1 }).toISODate()!;
  }
}
export async function proof(m: Message) {
  if (
    !m.guild ||
    m.channelId !== cfg().proof ||
    m.author.bot ||
    !m.attachments.some((a) => a.contentType?.startsWith("image/"))
  )
    return;
  ensureRoster(m.guild);
  const d = clanDate(m.createdTimestamp, cfg().cutoff);
  if (
    submit(d, m.author.id, m.id, m.url, m.createdTimestamp) &&
    m.editedTimestamp
  )
    changed(m.id);
}
export async function upload(i: ChatInputCommandInteraction, g: Guild) {
  const a = i.options.getAttachment("proof", true);
  if (i.channelId !== cfg().proof || !a.contentType?.startsWith("image/"))
    throw Error("Use /deposit with a screenshot in <#" + cfg().proof + ">.");
  if (a.size > i.attachmentSizeLimit)
    throw Error(
      "Screenshot too large. Crop or compress the image to under " +
        (i.attachmentSizeLimit / 1048576).toFixed(1) +
        " MB.",
    );
  ensureRoster(g);
  const d = clanDate(i.createdTimestamp, cfg().cutoff);
  if (!db.prepare("SELECT 1 FROM dues WHERE d=? AND uid=?").get(d, i.user.id))
    throw Error("No deposit due today. New members start next day.");
  await i.deferReply();
  const msg = await i
    .editReply({
      content: `Deposit • <@${i.user.id}> • ${d}`,
      allowedMentions: { parse: [] },
      files: [
        { attachment: a.url, name: "receipt." + a.name.split(".").pop() },
      ],
    })
    .catch(async (err: unknown) => {
      if (
        typeof err === "object" &&
        err &&
        (("code" in err && err.code === 40005) ||
          ("status" in err && err.status === 413))
      ) {
        await i.editReply(
          "Screenshot too large. Crop or compress the image and try again.",
        );
        return null;
      }
      throw err;
    });
  if (!msg) return;
  if (!submit(d, i.user.id, msg.id, msg.url, i.createdTimestamp))
    await i.followUp({
      content: "Already credited or newer proof on file.",
      flags: MessageFlags.Ephemeral,
    });
}
let scanned = 0;
let scanDay = "";
async function backfill(g: Guild) {
  const currentDay = day();
  if (currentDay === scanDay && Date.now() - scanned < 120000) return;
  const channel = g.channels.cache.get(cfg().proof);
  if (!channel?.isTextBased()) throw Error("Cannot read deposit channel.");
  const start = db.prepare("SELECT min(d) d FROM deposit_days").get()!
    .d as string;
  let after = String(
    db.prepare("SELECT id FROM proof_cursor WHERE channel=?").get(channel.id)
      ?.id ?? (BigInt(date(start).toMillis()) - 1420070400000n) << 22n,
  );
  for (;;) {
    const batch = await channel.messages.fetch({
      after,
      limit: 100,
      cache: false,
    });
    for (const m of [...batch.values()].sort(
      (a, b) => a.createdTimestamp - b.createdTimestamp,
    )) {
      await proof(m);
      if (BigInt(m.id) > BigInt(after)) after = m.id;
    }
    db.prepare("INSERT OR REPLACE INTO proof_cursor VALUES(?,?)").run(
      channel.id,
      after,
    );
    if (batch.size < 100) break;
  }
  scanned = Date.now();
  scanDay = currentDay;
}
export function review(index = 0) {
  const count = Number(
    db.prepare("SELECT count(*) n FROM dues WHERE status='pending'").get()!.n,
  );
  const offset = Number.isSafeInteger(index)
    ? Math.max(0, Math.min(count - 1, index))
    : 0;
  const due = db
    .prepare(
      "SELECT * FROM dues WHERE status='pending' ORDER BY submitted, receipt LIMIT 1 OFFSET ?",
    )
    .get(offset) as Due | undefined;
  const leave = db
    .prepare("SELECT * FROM leaves WHERE state='pending' ORDER BY id LIMIT 1")
    .get() as Leave | undefined;
  const amount = due
    ? db.prepare("SELECT amount FROM deposit_days WHERE d=?").get(due.d)?.amount
    : 0;
  const text = [
    due
      ? `**Pending proof ${offset + 1} of ${count}** · <@${due.uid}> · ${ign(due.uid) || "IGN unknown"} · ${due.d}\n[View screenshot](${due.link}) · <t:${Math.floor(due.submitted / 1000)}:t> · Verify name, ${amount} and date`
      : "No pending proofs.",
  ];
  const rows = [];
  if (due)
    rows.push(
      row(
        btn("d:approve:" + due.receipt, "Approve", ButtonStyle.Success),
        btn(
          "d:reject:" + due.receipt,
          "Request replacement",
          ButtonStyle.Danger,
        ),
        ...(process.env.TESSERACT_PATH
          ? [btn("ocr:" + due.receipt, "Scan amount")]
          : []),
      ),
    );
  if (count > 1)
    rows.push(
      row(
        ...(offset > 0
          ? [btn("d:queue:" + (offset - 1), "Previous proof")]
          : []),
        ...(offset + 1 < count
          ? [btn("d:queue:" + (offset + 1), "Next proof")]
          : []),
      ),
    );
  if (leave) {
    text.push(
      `Leave • <@${leave.uid}> • ${leave.start} through ${leave.finish}\n${leave.reason}`,
    );
    rows.push(
      row(
        btn("d:grant:" + leave.id, "Grant leave"),
        btn("d:deny:" + leave.id, "Decline leave"),
      ),
    );
  }
  return { body: text.join("\n\n"), rows };
}
export async function tick(g: Guild) {
  ensureRoster(g);
  await backfill(g);
  const today = day();
  const q = review();
  await publish(g, cfg().ops, "deposit-queue", [
    card("Deposit and leave review", q.body, q.rows),
  ]);
  for (const r of db
    .prepare("SELECT d FROM deposit_days WHERE d<? AND dirty=1 ORDER BY d")
    .all(today)) {
    const d = String(r.d);
    const parts = report(d);
    for (let j = 0; j < parts.length; j++)
      await publish(g, cfg().logs, `deposits-${d}-${j}`, [
        card(
          "Treasury • " + d + (j ? " (page " + (j + 1) + ")" : ""),
          parts[j],
        ),
      ]);
    for (
      let j = parts.length;
      db.prepare("SELECT 1 FROM panels WHERE k=?").get(`deposits-${d}-${j}`);
      j++
    )
      await publish(g, cfg().logs, `deposits-${d}-${j}`, [
        card("Treasury • " + d, "Consolidated into previous pages."),
      ]);
    if (JSON.stringify(parts) === JSON.stringify(report(d)))
      db.prepare("UPDATE deposit_days SET dirty=0 WHERE d=?").run(d);
  }
  const left = DateTime.fromISO(
    date(today).plus({ days: 1 }).toISODate() + "T" + cfg().cutoff,
    { zone: "Asia/Jerusalem" },
  ).diff(now(), "minutes").minutes;
  if (left > 0 && left <= 60) await remind(g, today);
}
async function remind(g: Guild, d: string) {
  for (const { uid } of db
    .prepare(
      "SELECT uid FROM dues JOIN deposit_days USING(d) WHERE d=? AND estimated=0 AND reminded=0 AND status IN ('missing','replacement','changed')",
    )
    .all(d)) {
    if (day() !== d) break;
    if (
      db
        .prepare(
          "UPDATE dues SET reminded=1 WHERE d=? AND uid=? AND reminded=0 AND status IN ('missing','replacement','changed')",
        )
        .run(d, uid).changes
    )
      await dm(
        g,
        String(uid),
        `Deposit proof needed for ${d} before ${cfg().cutoff} Israel time. Please post in <#${cfg().proof}>.`,
      );
  }
}
export function controls() {
  return [
    btn("d:queue", "Review proofs"),
    btn("d:report", "Daily report"),
    btn("d:fix", "Correct / strike"),
    btn("d:history", "History"),
    btn("d:remind", "Remind unpaid"),
  ];
}
function history(uid: string) {
  const list = db
    .prepare("SELECT * FROM dues WHERE uid=? ORDER BY d DESC LIMIT 10")
    .all(uid) as Due[];
  return (
    `**<@${uid}> · Last 10 entries**\n` +
    (list
      .map(
        (r) =>
          `${r.d} · ${r.status}${r.strike ? " • strike" : ""}${r.link ? ` · [proof](${r.link})` : ""}`,
      )
      .join("\n") || "No entries. New members start next day.")
  );
}
export async function handle(i: UI, g: Guild) {
  const [, action, id] = i.customId.split(":");
  const actor = i.user.id;
  function field(key: string) {
    if (!i.isModalSubmit()) throw Error("Invalid submission.");
    return i.fields.getTextInputValue(key).trim();
  }
  if (["mine", "leave", "request"].includes(action)) {
    if (!members(g).some((m) => m.id === actor))
      throw Error("Clan members only.");
    if (action === "mine")
      return reply(i, history(actor), [row(btn("d:leave", "Request leave"))]);
    if (action === "leave")
      return modal(
        i,
        "d:request",
        "Request leave",
        ["start", "First day", "YYYY-MM-DD", day()],
        ["end", "Last day inclusive", "YYYY-MM-DD"],
        ["reason", "Reason for officers"],
      );
    const start = field("start"),
      finish = field("end"),
      reason = field("reason");
    if (
      date(finish).diff(date(start), "days").days > 90 ||
      start < day() ||
      finish < start ||
      !reason ||
      reason.length > 250
    )
      throw Error(
        "Use today or later, up to 90 days, and a reason under 250 characters.",
      );
    if (
      db
        .prepare("SELECT 1 FROM leaves WHERE uid=? AND state='pending'")
        .get(actor)
    )
      throw Error("You already have a pending request.");
    db.prepare(
      "INSERT INTO leaves(uid,start,finish,reason) VALUES(?,?,?,?)",
    ).run(actor, start, finish, reason);
    return reply(
      i,
      "Leave sent to officers. Deposits remain due until approved.",
    );
  }
  if (!officer(i)) throw Error("Officer access required.");
  if (action === "queue") {
    const q = review(Number(id || 0));
    return reply(i, q.body, q.rows);
  }
  if (action === "report")
    return modal(i, "d:show", "Daily report", [
      "date",
      "Clan day",
      "YYYY-MM-DD",
      day(),
    ]);
  if (action === "show" || action === "page") {
    const d = action === "show" ? field("date") : id;
    date(d);
    const list = report(d),
      n = Math.min(list.length - 1, Number(i.customId.split(":")[3] || 0));
    return reply(
      i,
      d + "\n" + list[n],
      n + 1 < list.length ? [row(btn(`d:page:${d}:${n + 1}`, "Next"))] : [],
    );
  }
  if (action === "history")
    return modal(i, "d:lookup", "Player history", ["uid", "Discord user ID"]);
  if (action === "lookup") {
    if (!/^\d{16,20}$/.test(field("uid")))
      throw Error("Enter a Discord user ID.");
    return reply(i, history(field("uid")));
  }
  if (action === "remind") {
    if (
      db.prepare("SELECT estimated FROM deposit_days WHERE d=?").get(day())
        ?.estimated
    )
      return reply(
        i,
        "This roster was rebuilt after downtime. Check today's Daily report and make any corrections before confirming.",
        [
          row(
            btn(
              "d:verified:" + day(),
              "Roster verified · send reminders",
              ButtonStyle.Primary,
            ),
          ),
        ],
      );
    await reply(i, "Sending reminders once per member today.");
    return remind(g, day());
  }
  if (action === "verified") {
    if (day() !== id) throw Error("That day has already ended.");
    if (
      !db
        .prepare(
          "UPDATE deposit_days SET estimated=0 WHERE d=? AND estimated=1",
        )
        .run(id).changes
    )
      return reply(i, "Roster already confirmed.");
    audit(actor, "Confirmed reconstructed roster for " + id);
    await reply(i, "Roster confirmed. Sending reminders.");
    return remind(g, id);
  }
  if (action === "fix")
    return modal(
      i,
      "d:correct",
      "Officer correction",
      ["uid", "Discord ID or ALL for day exemption"],
      ["date", "Clan day", "YYYY-MM-DD", day()],
      ["change", "paid, missing, exempt, strike, clear or add"],
      ["reason", "Reason"],
    );
  if (action === "correct") {
    const uid = field("uid"),
      d = field("date"),
      change = field("change").toLowerCase(),
      reason = field("reason");
    date(d);
    if (!reason || reason.length > 250) throw Error("Provide a brief reason.");
    if (uid === "ALL" && change === "exempt") {
      const req = db
        .prepare(
          "INSERT INTO exemption_requests(d,actor,reason,expires) VALUES(?,?,?,?)",
        )
        .run(d, actor, reason, Date.now() + 120000);
      return reply(
        i,
        `Exempt all unpaid members for ${d}? Existing credits stay intact.\nReason: ${reason}`,
        [
          row(
            btn(
              "d:all:" + req.lastInsertRowid,
              "Confirm day exemption",
              ButtonStyle.Danger,
            ),
          ),
        ],
      );
    }
    if (!/^\d{16,20}$/.test(uid)) throw Error("Enter a Discord user ID.");
    let n;
    if (change === "add" && members(g).some((m) => m.id === uid))
      n = db
        .prepare(
          "INSERT OR IGNORE INTO dues(d,uid) SELECT d,? FROM deposit_days WHERE d=?",
        )
        .run(uid, d).changes;
    else if (["paid", "missing", "exempt"].includes(change))
      n = db
        .prepare("UPDATE dues SET status=? WHERE d=? AND uid=?")
        .run(change, d, uid).changes;
    else if (["strike", "clear"].includes(change))
      n = db
        .prepare("UPDATE dues SET strike=? WHERE d=? AND uid=?")
        .run(+(change === "strike"), d, uid).changes;
    if (!n)
      throw Error("Check the member, date and action. No record changed.");
    audit(actor, `Deposit ${d} • <@${uid}> • ${change} • ${reason}`);
    return reply(i, history(uid));
  }
  if (action === "all") {
    const req = db
      .prepare(
        "DELETE FROM exemption_requests WHERE id=? AND actor=? AND expires>? RETURNING *",
      )
      .get(id, actor, Date.now());
    if (!req) throw Error("Repeat the exemption with a reason.");
    const n = db
      .prepare(
        "UPDATE dues SET status='exempt' WHERE d=? AND status NOT LIKE 'paid%' AND status!='exempt'",
      )
      .run(req.d).changes;
    audit(actor, `Day exemption ${req.d} • ${n} members • ${req.reason}`);
    return reply(i, `Exempted ${n} members for ${req.d}.`);
  }
  if (action === "grant" || action === "deny") {
    const state = action === "grant" ? "approved" : "declined";
    const l = atomic(() => {
      const request = db
        .prepare(
          "UPDATE leaves SET state=? WHERE id=? AND state='pending' RETURNING *",
        )
        .get(state, id) as Leave | undefined;
      if (!request) throw Error("Already reviewed.");
      if (state === "approved")
        db.prepare(
          "UPDATE dues SET status='exempt' WHERE uid=? AND d BETWEEN ? AND ? AND status NOT LIKE 'paid%'",
        ).run(request.uid, request.start, request.finish);
      return request;
    });
    const msg = `Leave ${l.start} through ${l.finish} • ${state}`;
    audit(actor, `<@${l.uid}> • ${msg}`);
    await reply(i, msg);
    return dm(g, l.uid, msg);
  }
  if (action === "reject")
    return modal(i, "d:replacement:" + id, "Request replacement", [
      "reason",
      "Reason",
    ]);
  if (action === "approve" || action === "replacement") {
    const approve = action === "approve";
    const reason = approve ? "Verified by officer" : field("reason");
    if (!reason || reason.length > 250) throw Error("Provide a brief reason.");
    if (approve) {
      const due = db
        .prepare("SELECT link FROM dues WHERE receipt=? AND status='pending'")
        .get(id);
      if (!due) throw Error("Already reviewed.");
      const channel = g.channels.cache.get(String(due.link).split("/").at(-2)!);
      if (!channel?.isTextBased()) throw Error("Proof channel unavailable.");
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const m = await channel.messages
        .fetch({ message: id, force: true })
        .catch((e) => {
          if (e.code === 10008) return null;
          throw e;
        });
      if (!m || (!m.author.bot && m.editedTimestamp)) {
        changed(id);
        throw Error("Missing or edited proof. Request a fresh screenshot.");
      }
    }
    const r = decide(id, approve);
    const msg = `Deposit ${r.d} • ${r.status} • ${reason}`;
    audit(actor, `<@${r.uid}> • ${msg}`);
    await reply(i, msg);
    return dm(g, r.uid, msg);
  }
  throw Error("Unknown deposit action.");
}
