import {
  Client,
  Events,
  GatewayIntentBits as I,
  Partials,
  MessageFlags,
  DiscordAPIError,
  type Guild,
} from "discord.js";
import { backup } from "node:sqlite";
import { mkdir } from "node:fs/promises";
import {
  cfg,
  config,
  db,
  flush,
  invalidate,
  day,
  officer,
  reply,
} from "./core.ts";
import { activate, preview, commands, validate } from "./setup.ts";
import * as deposits from "./deposits.ts";
import * as teams from "./teams.ts";
import * as wars from "./wars.ts";
import * as wipes from "./wipes.ts";
import { scan } from "./scan.ts";
const { DISCORD_TOKEN, GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !GUILD_ID)
  throw Error("Set DISCORD_TOKEN and GUILD_ID in .env before starting.");
const client = new Client({
  intents: [
    I.Guilds,
    I.GuildMembers,
    I.GuildVoiceStates,
    I.GuildMessages,
    ...(process.env.MESSAGE_CONTENT === "false" ? [] : [I.MessageContent]),
  ],
  partials: [Partials.Message],
  allowedMentions: { parse: [] },
});
if (process.send) {
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await client.destroy();
    process.exit(0);
  };
  process.on("message", (message) => {
    if (message === "shutdown") void shutdown();
  });
  process.on("disconnect", shutdown);
  process.on("SIGINT", shutdown);
  setInterval(() => {
    if (guild && client.isReady() && guild.available && process.connected)
      process.send?.("ready", () => {});
  }, 15000).unref();
}
let guild: Guild | undefined,
  running = false,
  again = false,
  timer: NodeJS.Timeout | undefined,
  backed = "";
function problem(e: unknown) {
  const msg = e instanceof Error ? e.message : "Operation failed";
  console.error(
    new Date().toISOString(),
    e instanceof DiscordAPIError ? "Discord " + e.code : msg.slice(0, 180),
  );
  return e instanceof Error && e.constructor === Error && !("code" in e)
    ? msg.slice(0, 200)
    : "Could not complete that action. Check the channel permissions and bot logs.";
}
async function dailyBackup() {
  const d = day();
  if (backed === d) return;
  await mkdir("backups", { recursive: true });
  await backup(db, "backups/" + d + ".sqlite");
  backed = d;
}
async function refresh() {
  if (!guild || !guild.available || !config() || !client.isReady()) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    const g = guild;
    validate(g, cfg());
    for (const job of [
      wipes.tick,
      teams.tick,
      wars.tick,
      deposits.tick,
      flush,
      dailyBackup,
    ]) {
      try {
        await job(g);
      } catch (e) {
        problem(e);
      }
    }
  } catch (e) {
    problem(e);
  } finally {
    running = false;
    if (again) {
      again = false;
      schedule();
    }
  }
}
function schedule() {
  if (!timer)
    timer = setTimeout(() => {
      timer = undefined;
      void refresh().catch(problem);
    }, 900);
}
client.once(Events.ClientReady, async (ready) => {
  try {
    const g = await ready.guilds.fetch(GUILD_ID);
    await g.members.fetch();
    await g.commands.set(commands);
    guild = g;
    if (process.connected) process.send?.("ready", () => {});
    console.log("YPRClan ready. Run /setup in Discord.");
    schedule();
    setInterval(schedule, 30000);
  } catch (e) {
    problem(e);
    await client.destroy();
    process.exit(1);
  }
});
client.on(Events.Error, problem);
client.on(Events.ShardResume, () => {
  invalidate();
  schedule();
});
client.on(Events.VoiceStateUpdate, (a, b) => {
  if (b.guild.id === GUILD_ID && a.channelId !== b.channelId) schedule();
});
client.on(Events.MessageCreate, async (m) => {
  if (
    !guild ||
    m.guildId !== GUILD_ID ||
    m.author.bot ||
    m.channelId !== config()?.proof
  )
    return;
  try {
    await deposits.proof(m);
    schedule();
  } catch (e) {
    problem(e);
  }
});
function removed(id: string, ch: string) {
  invalidate(id);
  if (config()?.proof === ch) deposits.changed(id);
  schedule();
}
client.on(Events.MessageDelete, (m) => {
  if (m.guildId === GUILD_ID) removed(m.id, m.channelId);
});
client.on(Events.MessageBulkDelete, (ms) => {
  for (const m of ms.values())
    if (m.guildId === GUILD_ID) removed(m.id, m.channelId);
});
client.on(Events.MessageUpdate, (_, m) => {
  if (
    m.guildId === GUILD_ID &&
    m.channelId === config()?.proof &&
    m.editedTimestamp &&
    !m.author?.bot
  ) {
    deposits.changed(m.id);
    schedule();
  }
});
client.on(Events.InteractionCreate, async (i) => {
  if (
    i.guildId !== GUILD_ID ||
    !i.inCachedGuild() ||
    (!i.isChatInputCommand() &&
      !i.isButton() &&
      !i.isModalSubmit() &&
      !i.isStringSelectMenu() &&
      !i.isUserSelectMenu())
  )
    return;
  try {
    if (!guild) throw Error("Loading the member list. Try again shortly.");
    if (i.isChatInputCommand()) {
      if (i.commandName === "setup") return await preview(i, guild);
      if (i.commandName === "deposit") {
        validate(guild, cfg());
        if (!i.member.roles.cache.has(cfg().clan))
          throw Error("Clan members only.");
        await deposits.upload(i, guild);
      }
    } else if (i.customId.startsWith("setup:")) await activate(i, guild);
    else {
      if (!officer(i) && !i.member.roles.cache.has(cfg().clan))
        throw Error("Clan members only.");
      const prefix = i.customId.split(":")[0];
      switch (prefix) {
        case "ocr":
          await scan(i, guild);
          break;
        case "w":
          await wars.handle(i, guild);
          break;
        case "t":
          await teams.handle(i, guild);
          break;
        case "d":
          await deposits.handle(i, guild);
          break;
        case "c":
          await wipes.handle(i);
          break;
        default:
          await reply(i, "Open the latest panel.");
      }
    }
  } catch (e) {
    const content = problem(e);
    try {
      if (i.deferred && !i.replied) await i.editReply({ content });
      else if (!i.replied)
        await i.reply({ content, flags: MessageFlags.Ephemeral });
      else await i.followUp({ content, flags: MessageFlags.Ephemeral });
    } catch (err) {
      problem(err);
    }
  } finally {
    schedule();
  }
});
client.login(DISCORD_TOKEN).catch(async (e) => {
  problem(e);
  await client.destroy();
  process.exit(e.code === "TokenInvalid" ? 78 : 1);
});
