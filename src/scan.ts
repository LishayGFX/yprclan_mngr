import { execFile } from "node:child_process";
import { MessageFlags, type Guild } from "discord.js";
import { db, officer, reply, type UI } from "./core.ts";
export function matches(text: string, amount: number) {
  return (text.match(/\d+(?:[,. ]\d{3})*/g) ?? []).some(
    (n) => Number(n.replace(/\D/g, "")) === amount,
  );
}
let busy = false;
export async function scan(i: UI, g: Guild) {
  const exe = process.env.TESSERACT_PATH;
  if (!exe || !officer(i))
    throw Error("Officer access and local OCR required.");
  if (busy)
    throw Error("Another screenshot is being scanned. Try again shortly.");
  const id = i.customId.split(":")[1];
  const due = db
    .prepare(
      "SELECT link,amount FROM dues JOIN deposit_days USING(d) WHERE receipt=? AND status='pending'",
    )
    .get(id);
  if (!due) throw Error("Open the current queue.");
  const ch = g.channels.cache.get(String(due.link).split("/").at(-2)!);
  if (!ch?.isTextBased()) throw Error("Proof unavailable.");
  busy = true;
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const m = await ch.messages.fetch({ message: id, force: true });
    const a = m.attachments.find((a) =>
      ["image/png", "image/jpeg", "image/webp"].includes(a.contentType ?? ""),
    );
    if (
      !a ||
      a.size > 8000000 ||
      !a.width ||
      !a.height ||
      a.width * a.height > 12000000 ||
      new URL(a.url).origin !== "https://cdn.discordapp.com"
    )
      throw Error("Use a PNG, JPEG or WebP up to 8 MB and 12 MP.");
    const r = await fetch(a.url, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok || !r.body || Number(r.headers.get("content-length")) !== a.size)
      throw Error("Could not read the screenshot.");
    const bytes = Buffer.from(await r.arrayBuffer());
    const text = await new Promise<string>((resolve, reject) => {
      const p = execFile(
        exe,
        ["stdin", "stdout", "--psm", "11"],
        { timeout: 20000, maxBuffer: 65536, windowsHide: true },
        (err, out) =>
          err
            ? reject(
                Error(
                  "OCR unavailable. Check Tesseract and English language data.",
                ),
              )
            : resolve(out),
      );
      p.stdin?.on("error", reject);
      p.stdin?.end(bytes);
    });
    await reply(
      i,
      (matches(text, Number(due.amount))
        ? "Found a possible amount match."
        : "No clear amount match.") +
        " Verify the name, date and amount on the original before approving.\n" +
        text.slice(0, 1200).replace(/[@<>\x60]/g, " "),
    );
  } finally {
    busy = false;
  }
}
