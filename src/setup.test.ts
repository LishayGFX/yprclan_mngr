// Simulate a Discord guild with private channels. SQLite runs in memory under node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ApplicationCommandOptionType,
  ChannelType,
  Collection,
  ComponentType,
  MessageFlags,
  PermissionFlagsBits as P,
  PermissionsBitField,
  type Guild,
  type ChatInputCommandInteraction,
  type ModalBuilder,
} from "discord.js";
import {
  preview,
  activate,
  commands,
  validate,
  discover,
  provision,
} from "./setup.ts";
import { existsSync } from "node:fs";
import {
  config,
  card,
  btn,
  row,
  reply,
  modal,
  type UI,
  type Config,
} from "./core.ts";

const settings: Config = {
  clan: "clan",
  officer: "officer",
  board: "board",
  ops: "ops",
  logs: "logs",
  proof: "proof",
  wars: "wars",
  elite: "elite",
  teams: ["team1", "team2", "team3", "team4"],
  warVC: "warvc",
  fixed: ["first", "second"],
  amount: 100000,
  cutoff: "00:00",
};

function guild(leak = "", who = "", denyBot = false) {
  const everyone = { id: "everyone" };
  const roles = new Collection(
    ["clan", "officer", "everyone"].map((id) => [id, { id }]),
  );
  const member = (id: string, role: string) => ({
    id,
    user: { bot: false },
    permissions: new PermissionsBitField(),
    roles: { cache: new Set([role]) },
  });
  const cache = new Collection(
    ["first", "second", "visitor", "staff"].map((id) => [
      id,
      member(
        id,
        id === "visitor" ? "everyone" : id === "staff" ? "officer" : "clan",
      ),
    ]),
  );
  const me = { id: "bot" };
  const channels = new Map<string, unknown>();
  for (const opt of commands[0].options ?? []) {
    if (opt.type !== ApplicationCommandOptionType.Channel) continue;
    const id = opt.name;
    const restricted = id === "ops" || id === "logs";
    channels.set(id, {
      id,
      type: opt.channel_types?.[0],
      permissionsFor: (subject: { id: string }) => {
        if (subject.id === "clan" || subject.id === "officer") {
          if (id === leak && who === "deny-" + subject.id)
            return new PermissionsBitField();
          return new PermissionsBitField(
            subject.id === "officer" || !restricted
              ? [
                  P.ViewChannel,
                  P.ReadMessageHistory,
                  P.SendMessages,
                  P.AttachFiles,
                ]
              : 0n,
          );
        }
        if (subject.id === "bot")
          return new PermissionsBitField(
            denyBot && leak === id
              ? P.ViewChannel
              : [
                  P.ViewChannel,
                  P.SendMessages,
                  P.AttachFiles,
                  P.ReadMessageHistory,
                ],
          );
        const view =
          (id === leak && who === subject.id) ||
          subject.id === "staff" ||
          (!restricted && ["first", "second"].includes(subject.id));
        return new PermissionsBitField(view ? P.ViewChannel : 0n);
      },
    });
  }
  return {
    id: "everyone",
    roles: { everyone, cache: roles },
    members: { me, cache },
    channels: { cache: channels },
  } as unknown as Guild;
}

test("slash commands preserve channel restrictions, attachment and manager requirement", () => {
  const [setup, deposit] = commands;
  assert.equal(setup.name, "setup");
  assert.equal(setup.default_member_permissions, String(P.ManageGuild));
  assert.equal(deposit.name, "deposit");
  assert.ok(
    deposit.options?.some(
      (o) =>
        o.type === ApplicationCommandOptionType.Attachment &&
        o.name === "proof" &&
        o.required,
    ),
  );
  const channels = setup.options?.filter(
    (o) => o.type === ApplicationCommandOptionType.Channel,
  );
  assert.equal(channels?.length, 11);
  for (const opt of channels ?? []) {
    const preset = existsSync(new URL("../clan.local.json", import.meta.url));
    assert.equal(opt.required, !preset);
    assert.deepEqual(opt.channel_types, [
      [
        settings.board,
        settings.wars,
        settings.proof,
        settings.ops,
        settings.logs,
      ].includes(opt.name)
        ? ChannelType.GuildText
        : ChannelType.GuildVoice,
    ]);
  }
});

test("category discovery respects type, room number and ambiguity", () => {
  const cache = new Map();
  const g = { channels: { cache } } as unknown as Guild;
  for (const [id, parentId, type] of [
    ["1", "other", 2],
    ["2", "target", 0],
    ["3", "target", 2],
  ])
    cache.set(id, { id, parentId, type, name: "RobRun Team #1" });
  assert.equal(discover(g, "team1", "target"), "3");
  assert.throws(() => discover(g, "team2", "target"), /0 matches/);
  cache.set("4", { ...cache.get("3"), id: "4" });
  assert.throws(() => discover(g, "team1", "target"), /2 matches/);
  cache.set("5", {
    id: "5",
    type: 2,
    parentId: "target",
    name: "👑 | [Elite Team]",
  });
  assert.equal(discover(g, "elite", "target"), "5");
});
test(
  "auto setup creates missing channels once and keeps officer rooms private",
  async () => {
    const category = "test-category";
    const cache = new Map();
    cache.set(category, { id: category, type: ChannelType.GuildCategory });
    const roles = new Map([["clan", { id: "clan" }]]);
    let roleCount = 0;
    const g = {
      id: "guild",
      members: {
        me: {
          id: "bot",
          permissions: new PermissionsBitField([
            P.ManageChannels,
            P.ManageRoles,
          ]),
        },
      },
      roles: {
        cache: roles,
        create: async () => {
          roleCount++;
          roles.set("staff", { id: "staff" });
          return { id: "staff" };
        },
      },
      channels: {
        cache,
        create: async (ch: { name: string; parent: string }) => {
          const room = { ...ch, id: ch.name, parentId: ch.parent };
          cache.set(ch.name, room);
          return room;
        },
      },
    } as unknown as Guild;
    const c = {
      ...settings,
      officer: "new:officer",
      board: "new:board",
      ops: "new:ops",
      logs: "new:logs",
      elite: "new:elite",
      teams: ["new:team1"],
      warVC: "new:warvc",
    };
    await provision(g, c, category);
    await provision(g, c, category);
    assert.equal(roleCount, 1);
    assert.equal(cache.size, 7);
    assert.equal(c.proof, "proof");
    for (const id of [c.ops, c.logs]) {
      const perms = cache.get(id).permissionOverwrites;
      assert.deepEqual(
        perms.map((p: { id: string }) => p.id),
        ["guild", "bot", "staff"],
      );
      assert.deepEqual(perms[0].deny, [P.ViewChannel]);
    }
    assert.equal(cache.get(c.elite).userLimit, 3);
    assert.equal(cache.get(c.warVC).userLimit, 0);
    assert.equal(discover(g, "board", category), c.board);
  },
);
test("reject public boards, member-visible officers' channels, outsider overrides and missing bot permissions", () => {
  validate(guild(), settings);
  for (const id of ["board", "wars", "proof", "ops", "logs"]) {
    assert.throws(() => validate(guild(id, "everyone"), settings), /Restrict/);
    assert.throws(() => validate(guild(id, "visitor"), settings), /Restrict/);
    assert.throws(() => validate(guild(id, "", true), settings), /permission/);
  }
  for (const id of ["ops", "logs"])
    assert.throws(() => validate(guild(id, "first"), settings), /Restrict/);
});

test("reject channels hidden from their intended role", () => {
  for (const id of [
    "board",
    "proof",
    "wars",
    "elite",
    "team1",
    "team2",
    "team3",
    "team4",
  ])
    assert.throws(() => validate(guild(id, "deny-clan"), settings), /role/);
  for (const id of ["ops", "logs"])
    assert.throws(() => validate(guild(id, "deny-officer"), settings), /role/);
});

test("reject duplicate channels, invalid cutoff, shared or everyone roles", () => {
  for (const bad of [
    { proof: "ops" },
    { warVC: "team1" },
    { cutoff: "23:60" },
    { cutoff: "24:00" },
    { officer: "clan" },
    { clan: "everyone" },
  ])
    assert.throws(() => validate(guild(), { ...settings, ...bad }));
});

test("activation belongs to the preview author, rechecks permissions and cannot be replayed", async () => {
  const g = guild();
  const messages: unknown[] = [];
  const byName = (id: string) => ({ id });
  const manager = {
    user: { id: "admin" },
    memberPermissions: new PermissionsBitField(P.ManageGuild),
    reply: (payload: unknown) => messages.push(payload),
  };
  const request = {
    ...manager,
    id: "112",
    options: {
      getChannel: byName,
      getRole: byName,
      getUser: byName,
      getInteger: () => null,
      getString: () => null,
    },
  };
  const button = { ...manager, customId: "setup:112" };
  await assert.rejects(
    preview(
      {
        ...request,
        memberPermissions: new PermissionsBitField(),
      } as unknown as ChatInputCommandInteraction,
      g,
    ),
    /Manage Server/,
  );
  await preview(request as unknown as ChatInputCommandInteraction, g);
  assert.equal(config(), undefined);
  const departed = guild();
  departed.members.cache.delete("first");
  await assert.rejects(activate(button as unknown as UI, departed), /Elite/);
  assert.match(JSON.stringify(messages[0]), /2 clan members/);
  await assert.rejects(
    activate({ ...button, user: { id: "other" } } as unknown as UI, g),
  );
  await assert.rejects(
    activate(
      {
        ...button,
        memberPermissions: new PermissionsBitField(),
      } as unknown as UI,
      g,
    ),
  );
  await assert.rejects(
    activate(button as unknown as UI, guild("ops", "first")),
    /Restrict/,
  );
  assert.equal(config(), undefined);
  await activate(button as unknown as UI, g);
  assert.deepEqual(config(), settings);
  await assert.rejects(activate(button as unknown as UI, g));
});

test("V2 card serializes title, button and color. Modal preserves leading zeros and optional fields", async () => {
  const result = card(
    "Main server",
    "EU-0007",
    [row(btn("change", "Change"))],
    0x00ff00,
  ).toJSON();
  assert.equal(result.type, ComponentType.Container);
  assert.equal(result.accent_color, 0x00ff00);
  assert.match(JSON.stringify(result), /EU-0007/);
  assert.match(JSON.stringify(result), /"custom_id":"change"/);
  let rendered = "";
  const trigger = {
    isModalSubmit: () => false,
    showModal: (form: ModalBuilder) => {
      rendered = JSON.stringify(form.toJSON());
    },
  };
  await modal(trigger as unknown as UI, "server", "Set code", [
    "code",
    "Server code",
    "EU-0000",
    "EU-0007",
    true,
  ]);
  assert.match(rendered, /"value":"EU-0007"/);
  assert.match(rendered, /"required":false/);
  await assert.rejects(
    modal({ isModalSubmit: () => true } as unknown as UI, "server", "Set code"),
  );
});

test("replies avoid user pings and send new responses privately", async () => {
  const called: string[] = [];
  function capture(action: string) {
    return (payload: {
      flags?: number;
      allowedMentions: { parse: string[] };
    }) => {
      assert.deepEqual(payload.allowedMentions.parse, []);
      if (action !== "edit")
        assert.equal(payload.flags, MessageFlags.Ephemeral);
      called.push(action);
    };
  }
  const i = {
    reply: capture("reply"),
    editReply: capture("edit"),
    followUp: capture("follow"),
  };
  for (const flags of [
    {},
    { deferred: true },
    { deferred: true, replied: true },
  ])
    await reply({ ...i, ...flags } as unknown as UI, "@everyone");
  assert.deepEqual(called, ["reply", "edit", "follow"]);
});
