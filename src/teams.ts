// Reconcile visible voice channels with the team board without moving or disconnecting members.
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  UserSelectMenuBuilder,
  type Guild,
  type MessageActionRowComponentBuilder,
} from "discord.js";
import {
  db,
  cfg,
  btn,
  row,
  card,
  reply,
  publish,
  dm,
  audit,
  officer,
  members,
  type UI,
} from "./core.ts";

db.exec(`
CREATE TABLE IF NOT EXISTS team_rotation (seq INTEGER PRIMARY KEY, player TEXT, actor TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS team_lineups (vc TEXT PRIMARY KEY, lineup TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_alerts (player TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS team_cooldowns (vc TEXT PRIMARY KEY, until_ms INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS team_time (player TEXT PRIMARY KEY, seconds REAL NOT NULL);
`);

export function lineup(
  voice: string[],
  clan: Set<string>,
  elite: string[],
  isElite: boolean,
  previous: string[],
) {
  const reserved = new Set(elite);
  const eligible = voice.filter((id) => clan.has(id) && !reserved.has(id));
  const present = new Set(eligible);
  const continuing = previous.filter((id) => present.has(id));
  const assigned = isElite
    ? elite
    : [...new Set([...continuing, ...eligible])].slice(0, 3);
  return {
    assigned,
    spectators: voice.filter((id) => !assigned.includes(id)),
    eligible,
  };
}

function rotation() {
  return db
    .prepare("SELECT seq, player FROM team_rotation ORDER BY seq DESC LIMIT 1")
    .get() as { seq: number; player: string | null } | undefined;
}

function snapshot(g: Guild) {
  const { elite, teams, fixed, clan } = cfg();
  const ids = new Set(members(g).map((m) => m.id));
  const third = rotation()?.player;
  const reserved =
    third && ids.has(third) && !fixed.includes(third)
      ? [...fixed, third]
      : fixed;
  const previous = new Map(
    (
      db.prepare("SELECT vc,lineup FROM team_lineups").all() as {
        vc: string;
        lineup: string;
      }[]
    ).map((r) => [r.vc, JSON.parse(r.lineup) as string[]]),
  );
  const rooms = [elite, ...teams].map((vc) => {
    const channel = g.channels.cache.get(vc);
    if (
      channel?.type !== ChannelType.GuildVoice ||
      !channel.viewable ||
      !channel.permissionsFor(clan)?.has("ViewChannel")
    )
      return null;
    const voice = channel.members.filter((m) => !m.user.bot).map((m) => m.id);
    return {
      vc,
      voice,
      isElite: vc === elite,
      ...lineup(voice, ids, reserved, vc === elite, previous.get(vc) ?? []),
    };
  });
  return { ids, rooms };
}
type Room = NonNullable<ReturnType<typeof snapshot>["rooms"][number]>;

const mention = (id: string) => `<@${id}>`;
function render(guild: string, room: Room) {
  const { vc, isElite, assigned, spectators, eligible, voice } = room;
  const full = assigned.length === 3;
  const slots = assigned.map(
    (id, index) =>
      `${voice.includes(id) ? "🟢" : "⚪"} ${mention(id)}${isElite ? (index === 2 ? " · Rotation" : " · Reserved") : ""}`,
  );
  if (!full)
    slots.push(
      isElite
        ? "Third slot awaits officer selection"
        : `${3 - assigned.length} open • Join voice to play`,
    );
  if (spectators.length)
    slots.push(
      `Spectating • ${spectators.slice(0, 6).map(mention).join(" ")}${spectators.length > 6 ? ` +${spectators.length - 6}` : ""}`,
    );
  const buttons = [
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setURL(`https://discord.com/channels/${guild}/${vc}`)
      .setLabel("Join voice"),
  ];
  if (!full) buttons.push(btn("t:recruit:" + vc, "Find players"));
  if (!isElite && eligible.length > 3)
    buttons.push(btn("t:resolve:" + vc, "Choose lineup"));
  if (isElite)
    buttons.push(
      btn("t:alerts", "Recruitment alerts"),
      btn("t:activity", "Voice leaders"),
    );
  return card(
    `<#${vc}> · ${assigned.length}/3`,
    slots.join("\n"),
    [row(...buttons)],
    isElite ? 0xf2ba53 : full ? 0x8494af : 0x39b997,
  );
}

function saveLineups(lineups: Record<string, string[]>) {
  db.prepare(
    `INSERT INTO team_lineups(vc,lineup)
    SELECT key,value FROM json_each(?) WHERE true
    ON CONFLICT(vc) DO UPDATE SET lineup=excluded.lineup
    WHERE lineup<>excluded.lineup`,
  ).run(JSON.stringify(lineups));
}

let last = 0;
let previousVoice = new Set<string>();
export function recordActivity(active: Set<string>, time: number) {
  // only credit continuous presence between consecutive samples, excluding downtime
  const seconds = (time - last) / 1000;
  if (seconds > 0 && seconds <= 90) {
    const continuous = [...active].filter((id) => previousVoice.has(id));
    db.prepare(
      `INSERT INTO team_time(player,seconds)
 SELECT value,? FROM json_each(?) WHERE true
 ON CONFLICT(player) DO UPDATE SET seconds=seconds+excluded.seconds`,
    ).run(seconds, JSON.stringify(continuous));
  }
  previousVoice = active;
  last = time;
}

export async function tick(g: Guild) {
  const { ids, rooms } = snapshot(g);
  const active = new Set<string>();
  const lineups: Record<string, string[]> = {};
  const cards = rooms.map((room) => {
    if (!room)
      return card(
        "Team unavailable",
        "Ask an admin to check channel visibility.",
      );
    if (!room.isElite) lineups[room.vc] = room.assigned;
    for (const id of room.voice) if (ids.has(id)) active.add(id);
    return render(g.id, room);
  });
  saveLineups(lineups);
  recordActivity(active, Date.now());
  await publish(g, cfg().board, "teams:0", cards);
}

export function controls() {
  return [
    btn("t:choose", "Choose third"),
    btn("t:clear", "Clear third"),
    btn("t:history", "Rotation history"),
  ];
}

function choose(id: string, title: string, count = 1) {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(id)
      .setPlaceholder(title)
      .setMinValues(count)
      .setMaxValues(count),
  );
}

function history() {
  const records = db
    .prepare("SELECT player,at FROM team_rotation ORDER BY seq DESC LIMIT 15")
    .all() as { player: string | null; at: number }[];
  return (
    records
      .map((r) => `<t:${r.at}:d> · ${r.player ? mention(r.player) : "Cleared"}`)
      .join("\n") || "No rotations recorded yet."
  );
}

function leaderboard(ids: Set<string>) {
  const top = db
    .prepare(
      "SELECT player,seconds FROM team_time WHERE player IN (SELECT value FROM json_each(?)) ORDER BY seconds DESC LIMIT 10",
    )
    .all(JSON.stringify([...ids])) as { player: string; seconds: number }[];
  return (
    "### Time in team voice channels\n" +
    (top
      .map(
        ({ player, seconds }, idx) =>
          `${idx + 1}. ${mention(player)} · ${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`,
      )
      .join("\n") || "No activity recorded yet.")
  );
}

function toggleAlerts(player: string) {
  if (db.prepare("DELETE FROM team_alerts WHERE player=?").run(player).changes)
    return "Recruitment DMs turned off.";
  db.prepare("INSERT INTO team_alerts VALUES (?)").run(player);
  return "Recruitment DMs turned on. Press again to unsubscribe.";
}

export function reserveAlert(vc: string, time: number) {
  return !!db
    .prepare(
      `INSERT INTO team_cooldowns VALUES (?,?)
 ON CONFLICT(vc) DO UPDATE SET until_ms=excluded.until_ms WHERE until_ms<=?`,
    )
    .run(vc, time + 600000, time).changes;
}

async function recruit(i: UI, g: Guild, room: Room, ids: Set<string>) {
  if (
    room.assigned.length >= 3 ||
    !room.assigned.includes(i.user.id) ||
    !room.voice.includes(i.user.id)
  )
    throw new Error(
      "Join your assigned voice channel with an open roster slot first.",
    );
  const subscribers = db.prepare("SELECT player FROM team_alerts").all() as {
    player: string;
  }[];
  const targets = subscribers.filter(
    ({ player }) =>
      ids.has(player) && !g.voiceStates.cache.get(player)?.channelId,
  );
  if (!targets.length)
    return reply(i, "No subscribed players are outside voice right now.");
  if (!reserveAlert(room.vc, Date.now()))
    throw new Error(
      "Recruitment is limited to once every 10 minutes per team.",
    );
  await reply(i, `Requesting players from ${targets.length} subscribers.`);
  const link = `https://discord.com/channels/${g.id}/${room.vc}`;
  for (const { player } of targets)
    await dm(
      g,
      player,
      `YPRClan • Open team slot${room.isElite ? " (officer selection)" : ""}. Join voice at ${link}`,
    );
}

async function rotate(
  i: UI,
  action: string,
  version: string,
  ids: Set<string>,
) {
  const current = rotation();
  const seq = current?.seq ?? 0;
  if (action === "choose")
    return reply(i, "Select a clan member for the rotating slot.", [
      choose("t:set:" + seq, "Choose third"),
    ]);
  if (action === "clear")
    return reply(i, "Release the current rotating slot?", [
      row(btn("t:release:" + seq, "Confirm release")),
    ]);
  if (String(seq) !== version)
    throw new Error("The rotation has changed. Reopen the controls.");
  const player = i.isUserSelectMenu() ? i.values[0] : null;
  if (
    action === "set" &&
    (!player || !ids.has(player) || cfg().fixed.includes(player))
  )
    throw new Error(
      "Choose an eligible clan member outside the two reserved slots.",
    );
  if ((current?.player ?? null) === player)
    return reply(i, "No change to the current lineup.");
  db.prepare(
    "INSERT INTO team_rotation(player,actor,at) VALUES (?,?,unixepoch())",
  ).run(player, i.user.id);
  const text = player
    ? `Elite third assigned to ${mention(player)}.`
    : "Elite third cleared.";
  audit(i.user.id, text);
  await reply(i, text);
}

export async function handle(i: UI, g: Guild) {
  const [, action, key] = i.customId.split(":");
  const { ids, rooms } = snapshot(g);
  const room = rooms.find((r) => r?.vc === key);
  if (!ids.has(i.user.id) && !officer(i))
    throw new Error("Clan access required.");
  if (action === "activity") return reply(i, leaderboard(ids));
  if (action === "alerts" && ids.has(i.user.id))
    return reply(i, toggleAlerts(i.user.id));
  if (action === "recruit" && room && ids.has(i.user.id))
    return recruit(i, g, room, ids);
  if (!officer(i)) throw new Error("Officer access required.");
  if (action === "history") return reply(i, history());
  if (["choose", "clear", "set", "release"].includes(action))
    return rotate(i, action, key, ids);
  if (!room || room.isElite || room.eligible.length <= 3)
    throw new Error("This team no longer has overflow.");
  if (action === "resolve")
    return reply(i, "Select three eligible players currently in voice.", [
      choose("t:assign:" + key, "Select three starters", 3),
    ]);
  if (
    action !== "assign" ||
    !i.isUserSelectMenu() ||
    new Set(i.values).size !== 3 ||
    i.values.some((id) => !room.eligible.includes(id))
  )
    throw new Error(
      "Choose three distinct eligible players in this voice channel.",
    );
  saveLineups({ [key]: i.values });
  audit(i.user.id, `Lineup for <#${key}> • ${i.values.map(mention).join(" ")}`);
  await reply(i, "Lineup updated.");
}
