import { DatabaseSync } from "node:sqlite";
import { DateTime } from "luxon";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  TextDisplayBuilder,
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  PermissionFlagsBits,
  DiscordAPIError,
  type Guild,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type UserSelectMenuInteraction,
  type StringSelectMenuInteraction,
  type MessageActionRowComponentBuilder,
} from "discord.js";
export type UI =
  | ButtonInteraction
  | ModalSubmitInteraction
  | UserSelectMenuInteraction
  | StringSelectMenuInteraction;
export type Config = {
  clan: string;
  officer: string;
  board: string;
  ops: string;
  proof: string;
  logs: string;
  wars: string;
  elite: string;
  teams: string[];
  fixed: string[];
  warVC: string;
  cutoff: string;
  amount: number;
};
export const db = new DatabaseSync(
  process.env.NODE_TEST_CONTEXT
    ? ":memory:"
    : process.env.DB_PATH || "clan.sqlite",
);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, data TEXT, guild TEXT);
CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS panels(k TEXT PRIMARY KEY,ch TEXT,mid TEXT);
CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY,actor TEXT,detail TEXT,stamp INTEGER,sent INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS cycles(start TEXT PRIMARY KEY,code TEXT, alerted INTEGER DEFAULT 0);`);
export function config(): Config | undefined {
  const saved = db.prepare("SELECT * FROM settings WHERE id=1").get();
  if (saved && saved.guild !== (process.env.GUILD_ID ?? null))
    throw Error("Database belongs to another guild");
  return saved ? JSON.parse(String(saved.data)) : undefined;
}
export function cfg() {
  const c = config();
  if (!c) throw Error("Run /setup first");
  return c;
}
export function save(c: Config) {
  db.prepare("INSERT OR REPLACE INTO settings VALUES(1,?,?)").run(
    JSON.stringify(c),
    process.env.GUILD_ID ?? null,
  );
}
export function members(g: Guild) {
  const id = cfg().clan;
  return [
    ...g.members.cache
      .filter((m) => !m.user.bot && m.roles.cache.has(id))
      .values(),
  ];
}
export function officer(i: UI) {
  return !!(
    i.inCachedGuild() &&
    (i.memberPermissions.has(PermissionFlagsBits.ManageGuild) ||
      i.member.roles.cache.has(cfg().officer))
  );
}
export function now() {
  return DateTime.now().setZone("Asia/Jerusalem");
}
export function day(t = now()) {
  return (
    t.toFormat("HH:mm") < cfg().cutoff ? t.minus({ days: 1 }) : t
  ).toISODate()!;
}
export function mainCode() {
  return String(
    db.prepare("SELECT code FROM cycles ORDER BY start DESC LIMIT 1").get()
      ?.code ?? "",
  );
}
export function ign(id: string) {
  return String(
    db.prepare("SELECT name FROM profiles WHERE uid=?").get(id)?.name ?? "",
  );
}
export function audit(actor: string, action: string) {
  db.prepare("INSERT INTO changes(actor,detail,stamp) VALUES(?,?,?)").run(
    actor,
    action,
    Date.now(),
  );
}
export async function dm(g: Guild, id: string, text: string) {
  try {
    await g.client.users.send(id, {
      content: text,
      allowedMentions: { parse: [] },
    });
  } catch {
    console.warn("Could not deliver DM", id);
  }
}
type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;
export function btn(
  id: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}
export function row(...b: ButtonBuilder[]): Row {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    b,
  );
}
export function card(
  title: string,
  body: string,
  rows: Row[] = [],
  color = 0x38bda0,
) {
  return new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        [title ? "## " + title : "", body].filter(Boolean).join("\n"),
      ),
    )
    .addActionRowComponents(...rows);
}
export async function reply(i: UI, body: string, rows: Row[] = []) {
  const payload = {
    content: body,
    components: rows,
    allowedMentions: { parse: [] as never[] },
  };
  if (i.deferred && !i.replied) await i.editReply(payload);
  else if (i.replied)
    await i.followUp({ ...payload, flags: MessageFlags.Ephemeral });
  else await i.reply({ ...payload, flags: MessageFlags.Ephemeral });
}
export async function modal(
  i: UI,
  id: string,
  title: string,
  ...fields: [string, string, string?, string?, boolean?][]
) {
  if (i.isModalSubmit()) throw Error("Open the panel again");
  const form = new ModalBuilder().setCustomId(id).setTitle(title);
  for (const [key, label, hint, value, optional] of fields) {
    const input = new TextInputBuilder()
      .setCustomId(key)
      .setStyle(TextInputStyle.Short)
      .setRequired(!optional);
    if (hint) input.setPlaceholder(hint);
    if (value) input.setValue(value);
    form.addLabelComponents(
      new LabelBuilder().setLabel(label).setTextInputComponent(input),
    );
  }
  await i.showModal(form);
}
function panel(key: string) {
  return db.prepare("SELECT * FROM panels WHERE k=?").get(key);
}
export function messageLink(g: Guild, key: string) {
  const p = panel(key);
  return p ? `https://discord.com/channels/${g.id}/${p.ch}/${p.mid}` : "";
}
const sent = new Map<string, string>();
export function invalidate(mid?: string) {
  if (!mid) sent.clear();
  else db.prepare("DELETE FROM panels WHERE mid=?").run(mid);
}
export async function publish(
  g: Guild,
  ch: string,
  key: string,
  cards: ContainerBuilder[],
) {
  const c = g.channels.cache.get(ch);
  if (!c?.isTextBased() || c.isThread()) throw Error("Invalid panel channel");
  const p = panel(key),
    data = JSON.stringify(cards);
  if (p?.ch === ch && sent.get(key) === data) return;
  const payload = {
    components: cards,
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] as never[] },
  };
  // Recover a report sent immediately before a crash between Discord and SQLite.
  if (!p && key.startsWith("deposits-")) {
    const heading = cards[0].toJSON().components[0];
    if ("content" in heading) {
      const title = heading.content.split("\n")[0];
      const recent = await c.messages.fetch({ limit: 50, cache: false });
      const report = recent.find((m) => {
        if (m.author.id !== g.client.user.id) return false;
        const container = m.components[0]?.toJSON();
        if (!container || container.type !== 17) return false;
        const first = container.components[0];
        return (
          first && "content" in first && first.content.split("\n")[0] === title
        );
      });
      if (report) {
        await c.messages.edit(report.id, payload);
        db.prepare("INSERT OR REPLACE INTO panels VALUES(?,?,?)").run(
          key,
          ch,
          report.id,
        );
        sent.set(key, data);
        return;
      }
    }
  }
  if (p?.ch === ch) {
    try {
      await c.messages.edit(String(p.mid), payload);
      sent.set(key, data);
      return;
    } catch (e) {
      if (!(e instanceof DiscordAPIError && e.code === 10008)) throw e;
    }
  }
  const message = await c.send(payload);
  db.prepare("INSERT OR REPLACE INTO panels VALUES(?,?,?)").run(
    key,
    ch,
    message.id,
  );
  sent.set(key, data);
}
export async function flush(g: Guild) {
  const c = g.channels.cache.get(cfg().logs);
  if (!c?.isTextBased() || c.isThread()) return;
  for (const a of db
    .prepare("SELECT * FROM changes WHERE sent=0 ORDER BY seq LIMIT 10")
    .all()) {
    await c.send({
      content:
        `<t:${Math.floor(Number(a.stamp) / 1000)}:f> · ${a.actor} · ${a.detail}`.slice(
          0,
          1999,
        ),
      allowedMentions: { parse: [] },
    });
    db.prepare("UPDATE changes SET sent=1 WHERE seq=?").run(a.seq);
  }
}
