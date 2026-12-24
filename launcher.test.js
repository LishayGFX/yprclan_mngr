import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = import.meta.dirname;
const token = "stub-token-only-for-the-isolated-launcher-test";
const scratch =
  basename(dirname(root)) === "outputs"
    ? resolve(root, "../../work")
    : tmpdir();

async function fixture(t, configured) {
  await mkdir(scratch, { recursive: true });
  const cwd = await mkdtemp(join(scratch, "launcher-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  for (const file of ["launcher.js", "logger.js"])
    await copyFile(join(root, file), join(cwd, file));
  await writeFile(join(cwd, "package.json"), '{"type":"module"}');
  if (configured)
    await writeFile(
      join(cwd, ".env"),
      `GUILD_ID=123456789012345678\nDISCORD_TOKEN=${token}\n`,
    );
  await mkdir(join(cwd, "src"));
  await writeFile(
    join(cwd, "src/index.ts"),
    `import { appendFileSync, existsSync } from "node:fs";
const first = !existsSync("started");
appendFileSync("started", Date.now() + "\\n");
console.log("fake child stdout", process.env.DISCORD_TOKEN);
console.error("fake child stderr", process.env.DISCORD_TOKEN);
process.exitCode = first ? 1 : 0;
`,
  );
  // Prevent a developer's environment or the parent test runner from
  // supplying missing credentials or loading local modules into the child.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(DISCORD_TOKEN|GUILD_ID|NODE_OPTIONS|NODE_TEST_CONTEXT)$/i.test(key),
    ),
  );
  return { cwd, env, windowsHide: true, timeout: 12000 };
}

test("launcher restarts after failure, exits on success and redacts the token", async (t) => {
  const options = await fixture(t, true);
  const { stdout, stderr } = await run(
    process.execPath,
    ["launcher.js"],
    options,
  );
  const starts = (await readFile(join(options.cwd, "started"), "utf8"))
    .trim()
    .split("\n")
    .map(Number);
  assert.equal(starts.length, 2);
  assert.ok(starts[1] - starts[0] >= 1900, "expected a two-second retry delay");
  const files = (await readdir(options.cwd, { recursive: true })).filter(
    (name) => name.endsWith(".log"),
  );
  assert.ok(files.length > 0, "expected a persistent log");
  const logs = (
    await Promise.all(
      files.map((file) => readFile(join(options.cwd, file), "utf8")),
    )
  ).join("\n");
  assert.match(logs, /fake child stdout \[redacted\]/);
  assert.match(logs, /fake child stderr \[redacted\]/);
  assert.match(logs, /RETRY\s+Attempt 1\/6 in 2s/);
  assert.ok(
    ![logs, stdout, stderr].some((s) => s.includes(token)),
    "token leaked",
  );
});

test("launcher skips the child when configuration is missing", async (t) => {
  const options = await fixture(t, false);
  await assert.rejects(
    run(process.execPath, ["launcher.js"], options),
    (err) =>
      !err.killed &&
      err.code === 1 &&
      /Set DISCORD_TOKEN and GUILD_ID/.test(err.stdout),
  );

  await assert.rejects(readFile(join(options.cwd, "started")), {
    code: "ENOENT",
  });
});
