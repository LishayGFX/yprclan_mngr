// Launcher console and local logs use Israel time. Keep 14 daily or size-rotated files.
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  unlinkSync,
} from "node:fs";
import { stripVTControlCharacters } from "node:util";

const clock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Jerusalem",
  dateStyle: "short",
  timeStyle: "medium",
});
const colors = {
  BOOT: 96,
  INFO: 94,
  READY: 92,
  WARN: 93,
  ERROR: 91,
  RETRY: 95,
  STOP: 37,
};
const color = (code, text) =>
  process.stdout.isTTY && !("NO_COLOR" in process.env)
    ? `\x1b[${code}m${text}\x1b[0m`
    : text;
const limit = 2 * 1024 * 1024;

function openLog(day, bytes) {
  mkdirSync("logs", { recursive: true });
  const files = readdirSync("logs", { withFileTypes: true })
    .filter(
      (f) =>
        f.isFile() && /^ypr-\d{4}-\d\d-\d\d(?:\.\d{5})?\.log$/.test(f.name),
    )
    .map((f) => f.name)
    .sort((a, b) => a.slice(0, -4).localeCompare(b.slice(0, -4)));
  const prefix = "ypr-" + day;
  const latest = files.findLast((name) => name.startsWith(prefix));
  let index = Number(latest?.split(".")[1]) || 0;
  let name = latest ?? prefix + ".log";
  let size = 0;
  for (;;) {
    const stat = lstatSync("logs/" + name, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isFile()) throw Error("Unsafe log path");
    if (stat.size + bytes <= limit) {
      size = stat.size;
      break;
    }
    name = prefix + "." + String(++index).padStart(5, "0") + ".log";
  }
  const older = files.filter((f) => f !== name);
  for (const file of older.slice(0, -13)) unlinkSync("logs/" + file);
  return { day, path: "logs/" + name, size };
}

export function createLogger(token) {
  let file,
    disabled = false;
  const mask = (s) => (token ? s.replaceAll(token, "[redacted]") : s);
  console.log(
    color(96, "\n  YPRCLAN   /   ROB RUN") +
      color(90, "    •    DISCORD BOT    /    ISRAEL TIME\n"),
  );
  return function log(level, message) {
    if (!Object.hasOwn(colors, level)) level = "INFO";
    const stamp = clock.format(new Date());
    const day = stamp.slice(0, 10);
    const clean = mask(
      stripVTControlCharacters(mask(String(message))).replace(
        /[\p{Cc}\p{Cf}\u2028\u2029]+/gu,
        " ",
      ),
    )
      .trim()
      .slice(0, 4096);
    const label = level.padEnd(5);
    console.log(
      color(90, stamp) + "  " + color(colors[level], label) + "  " + clean,
    );
    if (disabled) return;
    const line = `${stamp}  ${label}  ${clean}\n`;
    const bytes = Buffer.byteLength(line);
    try {
      if (file?.day !== day || file.size + bytes > limit)
        file = openLog(day, bytes);
      appendFileSync(file.path, line, { mode: 0o600 });
      file.size += bytes;
    } catch {
      disabled = true;
      console.warn(
        stamp +
          "  WARN   File logging unavailable. Continuing in console only.",
      );
    }
  };
}
