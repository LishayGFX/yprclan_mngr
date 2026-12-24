import { existsSync, readFileSync } from "node:fs";
import {
  ChannelType,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
  type Guild,
} from "discord.js";
import {
  save,
  db,
  config,
  day,
  audit,
  reply,
  type Config,
  type UI,
  btn,
  row,
} from "./core.ts";
const text = {
  board: "Live team board",
  wars: "War schedule",
  proof: "Deposit screenshots",
  ops: "Private officer panel",
  logs: "Private officer reports",
};
const voice = {
  elite: "Elite team",
  team1: "Regular team 1",
  team2: "Regular team 2",
  team3: "Regular team 3",
  team4: "Regular team 4",
  warvc: "War room",
};
const path = new URL("../clan.local.json", import.meta.url);
const defaults: {
  category?: string;
  role?: string;
  officer?: string;
  elitePlayers?: string[];
} = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const reserved = defaults.elitePlayers ?? [];
if (
  reserved.length &&
  (reserved.length !== 2 ||
    new Set(reserved).size !== 2 ||
    !reserved.every((id) => typeof id === "string" && /^\d{16,20}$/.test(id)))
)
  throw Error(
    "Set elitePlayers to two distinct quoted Discord user IDs in clan.local.json.",
  );
const names: Record<string, string> = {
  board: "teammap",
  wars: "wars",
  ops: "clanops",
  logs: "clanlogs",
  proof: "depositproof",
  elite: "eliteteam",
  team1: "robrunteam1",
  team2: "robrunteam2",
  team3: "robrunteam3",
  team4: "robrunteam4",
  warvc: "rrwar1",
};
const labels: Record<string, string> = {
  board: "team-map",
  wars: "wars",
  ops: "clan-ops",
  logs: "clan-logs",
  proof: "deposit-proof",
  elite: "Elite Team",
  team1: "RobRun Team #1",
  team2: "RobRun Team #2",
  team3: "RobRun Team #3",
  team4: "RobRun Team #4",
  warvc: "RRWar #1",
};
export function discover(
  g: Guild,
  key: string,
  category = defaults.category,
  allowCreate = false,
) {
  const type = key in text ? ChannelType.GuildText : ChannelType.GuildVoice;
  const matches = [...g.channels.cache.values()].filter(
    (ch) =>
      category &&
      ch.parentId === category &&
      ch.type === type &&
      ch.name.toLowerCase().replace(/[^a-z0-9]/g, "") === names[key],
  );
  if (
    !matches.length &&
    allowCreate &&
    category &&
    g.channels.cache.get(category)?.type === ChannelType.GuildCategory
  )
    return "new:" + key;
  if (matches.length !== 1)
    throw Error(
      "Select " +
        key +
        " explicitly in /setup. Found " +
        matches.length +
        " matches in the clan category.",
    );
  return matches[0].id;
}
const setup = new SlashCommandBuilder()
  .setName("setup")
  .setDescription("Preview and configure YPRClan")
  .setDefaultMemberPermissions(P.ManageGuild);
function channelOption(k: string, v: string, required: boolean) {
  setup.addChannelOption((o) =>
    o
      .setName(k)
      .setDescription(v)
      .addChannelTypes(
        k in text ? ChannelType.GuildText : ChannelType.GuildVoice,
      )
      .setRequired(required),
  );
}
const options = Object.entries({ ...text, ...voice });
for (const [k, v] of options)
  if (!defaults.category || !names[k]) channelOption(k, v, true);
for (const k of defaults.role ? [] : ["clan", "officer"])
  setup.addRoleOption((o) =>
    o
      .setName(k)
      .setDescription(k + " role")
      .setRequired(true),
  );
for (const k of ["first", "second"])
  setup.addUserOption((o) =>
    o
      .setName(k)
      .setDescription("Reserved Elite player")
      .setRequired(!reserved.length),
  );
if (defaults.role)
  setup.addRoleOption((o) =>
    o
      .setName("officer")
      .setDescription(
        defaults.officer
          ? "Override the preset officer role"
          : "Officer role, or leave blank to create one",
      )
      .setRequired(false),
  );
if (defaults.role)
  setup.addRoleOption((o) =>
    o
      .setName("clan")
      .setDescription("Override preset clan role")
      .setRequired(false),
  );
if (defaults.category)
  for (const [k, v] of options) if (names[k]) channelOption(k, v, false);
setup
  .addStringOption((o) =>
    o.setName("cutoff").setDescription("Israel time HH:mm, default 00:00"),
  )
  .addIntegerOption((o) =>
    o
      .setName("amount")
      .setDescription("Daily amount from next roster")
      .setMinValue(1)
      .setMaxValue(1000000000),
  );
export const commands = [
  setup.toJSON(),
  new SlashCommandBuilder()
    .setName("deposit")
    .setDescription("Submit a screenshot in the proof channel")
    .addAttachmentOption((o) =>
      o.setName("proof").setDescription("Screenshot").setRequired(true),
    )
    .toJSON(),
];
const drafts = new Map<string, { c: Config; actor: string; time: number }>();
export function validate(g: Guild, c: Config) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.cutoff))
    throw Error("Use HH:mm in Israel time.");
  if (
    c.clan === c.officer ||
    [c.clan, c.officer].some((id) => id === g.id || !g.roles.cache.has(id))
  )
    throw Error("Choose distinct clan and officer roles.");
  const channels = [
    c.ops,
    c.logs,
    c.board,
    c.wars,
    c.proof,
    c.elite,
    ...c.teams,
    c.warVC,
  ];
  if (new Set(channels).size !== channels.length)
    throw Error("Select separate channels.");
  for (const id of channels) {
    const channel = g.channels.cache.get(id);
    if (
      !channel ||
      !g.members.me ||
      !channel.permissionsFor(g.members.me)?.has(P.ViewChannel)
    )
      throw Error("Check bot visibility for <#" + id + ">.");
    const restricted = id === c.ops || id === c.logs;
    const role = g.roles.cache.get(restricted ? c.officer : c.clan)!;
    if (channel.type !== ChannelType.GuildText) {
      if (!channel.permissionsFor(role)?.has(P.ViewChannel))
        throw Error("Allow the clan role to view <#" + id + ">.");
      continue;
    }
    if (
      !channel
        .permissionsFor(g.members.me)
        .has([
          P.ReadMessageHistory,
          P.SendMessages,
          ...(id === c.proof ? [P.AttachFiles] : []),
        ])
    )
      throw Error(
        "Check bot write, attachment and history permissions for <#" +
          id +
          ">.",
      );
    if (
      !channel
        .permissionsFor(role)
        .has([
          P.ViewChannel,
          P.ReadMessageHistory,
          ...(id === c.proof ? [P.SendMessages, P.AttachFiles] : []),
        ])
    )
      throw Error(
        "Check access for the " +
          (restricted ? "officer" : "clan") +
          " role in <#" +
          id +
          ">. Allow viewing and history, plus posting and attachments for proofs.",
      );
    if (
      channel.permissionsFor(g.roles.everyone).has(P.ViewChannel) ||
      g.members.cache.some(
        (m) =>
          !m.user.bot &&
          !m.permissions.has(P.ManageGuild) &&
          !m.roles.cache.has(c.officer) &&
          (restricted || !m.roles.cache.has(c.clan)) &&
          channel.permissionsFor(m).has(P.ViewChannel),
      )
    )
      throw Error(
        "Restrict <#" +
          id +
          "> to " +
          (restricted ? "officers" : "clan members and officers") +
          " before publishing.",
      );
  }
}
function checkedRoster(g: Guild, c: Config) {
  const roster = g.members.cache.filter(
    (m) => !m.user.bot && m.roles.cache.has(c.clan),
  );
  if (new Set(c.fixed).size !== 2 || !c.fixed.every((id) => roster.has(id)))
    throw Error("Choose two distinct Elite players with the clan role.");
  return roster;
}
db.exec(
  "CREATE TABLE IF NOT EXISTS setup_roles(guild TEXT PRIMARY KEY,role TEXT)",
);
function rememberedOfficer(g: Guild) {
  const role = String(
    db.prepare("SELECT role FROM setup_roles WHERE guild=?").get(g.id)?.role ??
      "",
  );
  return g.roles.cache.has(role) ? role : "new:officer";
}
let provisioning = false;
export async function provision(g: Guild, c: Config, category = defaults.category) {
  if (
    !category ||
    g.channels.cache.get(category)?.type !== ChannelType.GuildCategory
  )
    throw Error("Check the clan category ID.");
  const me = g.members.me;
  if (!me?.permissions.has([P.ManageChannels, P.ManageRoles]))
    throw Error(
      "Give the bot Manage Channels and Manage Roles for initial setup.",
    );
  if (!g.roles.cache.has(c.clan) || c.clan === g.id || c.clan === c.officer)
    throw Error("Check the clan and officer roles.");
  if (c.officer === "new:officer") {
    c.officer = rememberedOfficer(g);
    if (c.officer === "new:officer") {
      const role = await g.roles.create({
        name: "YPR Officers",
        permissions: [],
        reason: "YPRClan setup",
      });
      c.officer = role.id;
      db.prepare("INSERT OR REPLACE INTO setup_roles VALUES (?,?)").run(
        g.id,
        role.id,
      );
    }
  }
  if (
    !g.roles.cache.has(c.officer) ||
    c.officer === g.id ||
    c.officer === c.clan
  )
    throw Error("Choose a separate officer role.");
  const resolve = async (id: string) => {
    if (!id.startsWith("new:")) return id;
    const k = id.slice(4);
    if (discover(g, k, category, true) !== id)
      throw Error("Channels changed. Run /setup again.");
    const restricted = k === "ops" || k === "logs",
      voiceRoom = k in voice;
    const access = voiceRoom
      ? [P.ViewChannel, P.Connect, P.Speak]
      : [
          P.ViewChannel,
          P.ReadMessageHistory,
          ...(k === "proof" ? [P.SendMessages, P.AttachFiles] : []),
        ];
    const channel = await g.channels.create({
      name: labels[k],
      parent: category,
      reason: "YPRClan setup",
      ...(voiceRoom
        ? {
            type: ChannelType.GuildVoice as const,
            userLimit: k === "warvc" ? 0 : 3,
          }
        : { type: ChannelType.GuildText as const }),
      permissionOverwrites: [
        { id: g.id, deny: [P.ViewChannel] },
        {
          id: me.id,
          allow: [
            P.ViewChannel,
            P.SendMessages,
            P.ReadMessageHistory,
            P.AttachFiles,
          ],
        },
        { id: c.officer, allow: access },
        ...(restricted ? [] : [{ id: c.clan, allow: access }]),
      ],
    });
    return channel.id;
  };
  for (const k of [
    "board",
    "wars",
    "ops",
    "logs",
    "proof",
    "elite",
    "warVC",
  ] as const)
    c[k] = await resolve(c[k]);
  for (let n = 0; n < c.teams.length; n++)
    c.teams[n] = await resolve(c.teams[n]);
}
export async function preview(i: ChatInputCommandInteraction, g: Guild) {
  if (!i.memberPermissions?.has(P.ManageGuild))
    throw Error("Manage Server required.");
  const o = i.options,
    old = config();
  const prior: Record<string, string> = old
    ? {
        board: old.board,
        ops: old.ops,
        logs: old.logs,
        wars: old.wars,
        proof: old.proof,
        elite: old.elite,
        warvc: old.warVC,
        ...Object.fromEntries(old.teams.map((id, n) => ["team" + (n + 1), id])),
      }
    : {};
  const ch = (k: string) =>
    o.getChannel(k)?.id ??
    (g.channels.cache.has(prior[k])
      ? prior[k]
      : discover(g, k, defaults.category, true));
  const c: Config = {
    board: ch("board"),
    ops: ch("ops"),
    logs: ch("logs"),
    proof: ch("proof"),
    wars: ch("wars"),
    elite: ch("elite"),
    teams: [1, 2, 3, 4].map((n) => ch("team" + n)),
    warVC: ch("warvc"),
    clan: o.getRole("clan")?.id ?? defaults.role ?? "",
    officer:
      o.getRole("officer")?.id ??
      defaults.officer ??
      (old && g.roles.cache.has(old.officer)
        ? old.officer
        : rememberedOfficer(g)),
    fixed: ["first", "second"].map(
      (k, index) => o.getUser(k)?.id ?? reserved[index] ?? "",
    ),
    amount: o.getInteger("amount") ?? old?.amount ?? 100000,
    cutoff: o.getString("cutoff") ?? old?.cutoff ?? "00:00",
  };
  if (
    c.officer !== "new:officer" &&
    (!g.roles.cache.has(c.officer) ||
      c.officer === c.clan ||
      c.officer === g.id)
  )
    throw Error(
      "Check the officer role ID or select a distinct officer role in /setup.",
    );
  const pending = [
    c.officer,
    c.board,
    c.ops,
    c.logs,
    c.wars,
    c.proof,
    c.elite,
    ...c.teams,
    c.warVC,
  ].filter((id) => id.startsWith("new:"));
  if (!pending.length) validate(g, c);
  const show = (id: string) =>
    id.startsWith("new:") ? "＋ " + labels[id.slice(4)] : "<#" + id + ">";
  const officer =
    c.officer === "new:officer"
      ? "＋ YPR Officers (unassigned)"
      : "<@&" + c.officer + ">";
  const roster = checkedRoster(g, c);
  for (const [key, d] of drafts)
    if (Date.now() - d.time > 300000) drafts.delete(key);
  drafts.set(i.id, { c, actor: i.user.id, time: Date.now() });
  await i.reply({
    flags: MessageFlags.Ephemeral,
    content: `**Confirm setup** · ${roster.size} clan members · ${c.amount} daily · ${c.cutoff} Israel\n**Elite** · <@${c.fixed[0]}> · <@${c.fixed[1]}> · Rotating third\n${roster
      .first(36)
      .map((m) => "<@" + m.id + ">")
      .join(
        " ",
      )}\nRole <@&${c.clan}> · Officers ${officer}\nClan ${[c.board, c.wars, c.proof].map(show).join(" · ")}\nVoice ${[c.elite, ...c.teams, c.warVC].map(show).join(" ")}\nPrivate ${show(c.ops)} · ${show(c.logs)}\n${pending.length ? "＋ items will be created on activation. Existing permissions stay unchanged." : "Review permissions before activating."}`,
    components: [row(btn("setup:" + i.id, "Activate"))],
    allowedMentions: { parse: [] },
  });
}
export async function activate(i: UI, g: Guild) {
  const k = i.customId.split(":")[1],
    d = drafts.get(k);
  if (
    !d ||
    d.actor !== i.user.id ||
    !i.memberPermissions?.has(P.ManageGuild) ||
    Date.now() - d.time > 300000
  )
    throw Error("Run /setup again.");
  if (provisioning) throw Error("Setup is already running.");
  if (
    [
      d.c.officer,
      d.c.board,
      d.c.ops,
      d.c.logs,
      d.c.wars,
      d.c.proof,
      d.c.elite,
      ...d.c.teams,
      d.c.warVC,
    ].some((id) => id.startsWith("new:"))
  ) {
    checkedRoster(g, d.c);
    provisioning = true;
    drafts.delete(k);
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await provision(g, d.c);
    } finally {
      provisioning = false;
    }
  }
  validate(g, d.c);
  checkedRoster(g, d.c);
  drafts.delete(k);
  save(d.c);
  audit(i.user.id, "Activated settings for " + day());
  await reply(
    i,
    "Setup saved. Assign <@&" +
      d.c.officer +
      "> to trusted officers, then open <#" +
      d.c.ops +
      "> to mark the wipe.",
  );
}
