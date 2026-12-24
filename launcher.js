import { fork } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { createLogger } from "./logger.js";

process.chdir(import.meta.dirname);
if (existsSync(".env")) process.loadEnvFile(".env");
const { DISCORD_TOKEN, GUILD_ID } = process.env;
const log = createLogger(DISCORD_TOKEN || "");
const lock = createServer((socket) => socket.destroy());
let child,
  retry,
  force,
  stopping = false,
  failures = 0;

function stop(reason, code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  process.stdin.pause();
  clearTimeout(retry);
  log("STOP", reason);
  if (!child) {
    lock.close();
    return;
  }
  if (child.connected) child.send("shutdown", () => {});
  force = setTimeout(() => child?.kill("SIGKILL"), 8000);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"])
  process.on(signal, () => stop("Shutdown requested."));

function launch() {
  if (stopping) return;
  const bot = fork("src/index.ts", [], {
    silent: true,
    windowsHide: true,
    execArgv: [],
  });
  child = bot;
  bot.stdin.end();
  log("BOOT", "Starting Discord worker  /  PID " + bot.pid);
  const started = Date.now();
  let healthy = started,
    ready = false,
    recycling = false;
  bot.on("message", (message) => {
    if (message === "ready") {
      if (!ready) log("READY", "Discord connected  /  Monitoring worker");
      ready = true;
      healthy = Date.now();
    }
  });
  for (const [stream, level] of [
    [bot.stdout, "INFO"],
    [bot.stderr, "ERROR"],
  ]) {
    createInterface({ input: stream, crlfDelay: Infinity }).on(
      "line",
      (line) => {
        if (line) log(level, line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, ""));
      },
    );
  }
  bot.on("error", (err) => log("ERROR", err.message));
  const monitor = setInterval(() => {
    if (stopping || recycling) return;
    if (Date.now() - healthy > 180000) {
      recycling = true;
      log(
        "WARN",
        "No healthy Discord heartbeat for 3 minutes. Recycling worker.",
      );
      bot.kill("SIGKILL");
    }
  }, 10000);
  bot.once("close", (code, signal) => {
    clearInterval(monitor);
    clearTimeout(force);
    child = undefined;
    if (stopping) {
      lock.close();
      return;
    }
    if (code === 0 && !recycling) return stop("Worker exited normally.");
    if (code === 78)
      return stop(
        "Check credentials and Discord settings before restarting.",
        1,
      );
    if (ready && Date.now() - started >= 300000) failures = 0;
    failures++;
    log("ERROR", "Worker exited  /  " + (signal || "code " + code));
    if (failures > 6)
      return stop("Six retries exhausted. Check logs and restart manually.", 1);
    const seconds = Math.min(60, 2 ** failures);
    log("RETRY", "Attempt " + failures + "/6 in " + seconds + "s");
    retry = setTimeout(launch, seconds * 1000);
  });
}
if (!DISCORD_TOKEN?.trim() || !/^\d{16,20}$/.test(GUILD_ID || "")) {
  log(
    "ERROR",
    "Set DISCORD_TOKEN and GUILD_ID in .env then run the launcher again.",
  );
  process.exitCode = 1;
} else {
  const name = "yprclan-" + GUILD_ID;
  const address =
    process.platform === "win32" ? "\\\\.\\pipe\\" + name : "\0" + name;
  lock.on("error", (e) =>
    stop(
      e.code === "EADDRINUSE"
        ? "A watchdog is already running for this guild."
        : e.message,
      1,
    ),
  );
  lock.listen(address, () => {
    if (process.stdin.isTTY) {
      log("INFO", "Type stop and press Enter to shut down safely.");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (line.trim().toLowerCase() === "stop")
          stop("Operator requested shutdown.");
      });
    }
    launch();
  });
}
