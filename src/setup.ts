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
const setup = new SlashCommandBuilder()
  .setName("setup")
  .setDescription("Preview and configure YPRClan")
  .setDefaultMemberPermissions(P.ManageGuild);
for (const [k, v] of Object.entries({ ...text, ...voice }))
  setup.addChannelOption((o) =>
    o
      .setName(k)
      .setDescription(v)
      .addChannelTypes(
        k in text ? ChannelType.GuildText : ChannelType.GuildVoice,
      )
      .setRequired(true),
  );
for (const k of ["clan", "officer"])
  setup.addRoleOption((o) =>
    o
      .setName(k)
      .setDescription(k + " role")
      .setRequired(true),
  );
for (const k of ["first", "second"])
  setup.addUserOption((o) =>
    o.setName(k).setDescription("Reserved Elite player").setRequired(true),
  );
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
export async function preview(i: ChatInputCommandInteraction, g: Guild) {
  if (!i.memberPermissions?.has(P.ManageGuild))
    throw Error("Manage Server required.");
  const o = i.options,
    ch = (k: string) => o.getChannel(k, true).id,
    old = config();
  const c: Config = {
    board: ch("board"),
    ops: ch("ops"),
    logs: ch("logs"),
    proof: ch("proof"),
    wars: ch("wars"),
    elite: ch("elite"),
    teams: [1, 2, 3, 4].map((n) => ch("team" + n)),
    warVC: ch("warvc"),
    clan: o.getRole("clan", true).id,
    officer: o.getRole("officer", true).id,
    fixed: ["first", "second"].map((k) => o.getUser(k, true).id),
    amount: o.getInteger("amount") ?? old?.amount ?? 100000,
    cutoff: o.getString("cutoff") ?? old?.cutoff ?? "00:00",
  };
  validate(g, c);
  const roster = checkedRoster(g, c);
  for (const [key, d] of drafts)
    if (Date.now() - d.time > 300000) drafts.delete(key);
  drafts.set(i.id, { c, actor: i.user.id, time: Date.now() });
  await i.reply({
    flags: MessageFlags.Ephemeral,
    content: `**Confirm setup** · ${roster.size} clan members · ${c.amount} daily · ${c.cutoff} Israel\n${roster
      .first(55)
      .map((m) => "<@" + m.id + ">")
      .join(
        " ",
      )}\nPrivate controls <#${c.ops}> · Reports <#${c.logs}>\nExisting daily snapshots are retained. Check permissions before confirming.`,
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
  validate(g, d.c);
  checkedRoster(g, d.c);
  drafts.delete(k);
  save(d.c);
  audit(i.user.id, "Activated settings for " + day());
  await reply(i, "Setup saved. Open the officer panel to mark the wipe.");
}
