# YPRClan Manager

A Discord Components V2 bot for one Rob Run clan. Live voice teams, a daily deposit ledger, seven-day wipes and scheduled wars share one SQLite database. Run one process per Discord server with persistent storage.

## First launch

1. Install Node.js 24.14 or newer. Create a dedicated bot in the [Discord Developer Portal](https://discord.com/developers/applications). On the Bot page enable Server Members Intent and Message Content Intent. The latter lets the bot see screenshot attachments. For slash-command-only proof submission, leave Message Content disabled and set `MESSAGE_CONTENT=false`.
2. Install the app to the server with `bot` and `applications.commands`. Give it View Channel, Read Message History and Send Messages in the five text channels below, Attach Files in the proof channel and View Channel in the six voice rooms. The bot never connects to voice. Keep the Administrator permission off.
3. Copy `.env.example` to `.env`. Set `DISCORD_TOKEN` to the bot token and `GUILD_ID` to the Discord server ID copied using Developer Mode. Keep the token local. The game code belongs in the officer panel.
4. In the project directory run the following commands. Use `npm.cmd` in Windows PowerShell if script execution is restricted.

```sh
npm ci
npm run check
npm test
npm start
```

5. A server manager runs `/setup`. Select all channels, the clan and officer roles, and the two permanent Elite players. Review the roster and click **Activate** within five minutes. This app replaces its own server commands on startup. Use a dedicated application.
6. In the officer channel choose **Mark wipe**, enter the actual start date and optional EU code, then confirm. Use **Set code** when the new server becomes known. No new cycle starts automatically.

## Channel checklist

Prepare channels before activation. The names are suggestions. Setup stores Discord IDs, so renaming is fine. Deny @everyone access to the five text channels. Grant the indicated roles View Channel and Read Message History. Keep officer channels private. The bot rechecks access before refreshing and logs permission issues to the terminal.

| Selection           | Example                   | Access                                      |
| ------------------- | ------------------------- | ------------------------------------------- |
| board               | #team-map                 | Clan                                        |
| proof               | #deposit-proof            | Clan can post and attach screenshots        |
| wars                | #wars                     | Clan                                        |
| ops                 | #clan-ops                 | Officers only                               |
| logs                | #clan-logs                | Officers only                               |
| elite               | Elite Team                | Clan voice                                  |
| team1 through team4 | RobRun Team #1 through #4 | Clan voice                                  |
| warvc               | RRWar #1                  | Clan voice, allow enough room for the match |

Give officers the clan role too if they play and owe deposits. Members with Manage Server can operate officer controls. Use Discord channel limits if you want physical voice caps. The bot caps the playing roster at three and labels extra attendees as spectators.

## Member guide

- The board shows the current game code, wipe day, next match, team slots and voice presence. **Game name** saves your in-game name. Use **Recruitment alerts** to subscribe to DMs about open slots. **Find players** has a ten-minute cooldown per team. Voice leaders track sampled time in the five team rooms.
- Send one screenshot to the proof channel or run `/deposit` there with an image. **My deposit** displays your last ten records and a leave request form. A screenshot waits for officer approval. Keep it posted. Clan members can see screenshots, while the review queue and daily reports stay private.
- Choose **Available**, **Sub only** or **Unavailable** on a war card. Officers choose the lineup. Return for **Check in** before the start. Players with DMs disabled should watch the card. After the result, the final lineup can vote for another player as MVP.

## Officer guide

**Deposits.** The daily roster includes offline clan members. The default is 100,000 at midnight in Asia/Jerusalem. New members enter next day unless manually added. Use **Review proofs** to check amount, name and date, then approve or request a replacement. Missing and pending are separate. Open **Correct / strike** with a Discord user ID, date, reason and action (`paid`, `missing`, `add`, `exempt`, `strike` or `clear`). Use `ALL` with `exempt` to excuse unpaid members for a day. Previously paid members keep their credit. Approved leave covers both selected dates.

An automatic reminder goes out during the last hour to members with missing or invalid proof. Manual and automatic reminders share a once-daily limit. Closed reports appear in logs. Late approvals update the corresponding date. A roster reconstructed after downtime uses current roles and needs review before reminders. Keep the host running to avoid missing role changes. Rerun `/setup` for settings changes. Keep cutoff changes between cycles where possible and check the affected roster.

**Wipes.** Day 1 includes the entire selected clan date. Editing the start date changes cycle totals without charging anyone twice. After seven calendar days the bot logs a reminder. Each new cycle clears the old server code. Use **Wipe history** for recent totals.

**Wars.** Choose **Create war**, enter opponent, 4, 6 or 12 players per side, start and end in `YYYY-MM-DD HH:mm` Israel time, and optional check-in time. Blank means 15 minutes before start. Confirm the preview. On the published card open **Manage** to assign signed-up players, promote a substitute, lock a full lineup, remind players, reschedule, cancel or record a result. Rescheduling clears signups and asks players to reconfirm. **Server / VC** accepts a separate game code or `MAIN` to copy the current code. Reconfirm a copied code after a change. At match time check the officer log for absences. Record the score with your clan first, e.g. `3-1`.

## Operations and verification

- The SQLite file contains member IDs, game names, leave reasons, activity, votes and receipt links. Restrict filesystem access and retain backups according to clan needs. Daily snapshots go to `backups/`. To restore, stop the bot, preserve the old database and sidecars together, and point `DB_PATH` at a fresh copy of a snapshot. Use a persistent disk and a process supervisor. GitHub stores the source only.
- Optional local screenshot reading uses an installed Tesseract executable with English data. Set `TESSERACT_PATH` to its absolute path and restart to enable **Scan amount**. This assists officers and never approves automatically. It accepts PNG, JPEG or WebP up to 8 MB and 12 megapixels. Run as an unprivileged user. OCR accuracy depends on game layout and image quality.
- Tests use isolated in-memory databases and simulated Discord interactions. Before production, test an officer and a regular account in private channels. Move between two VCs, submit and replace a proof, approve it, check the report, schedule a short war, check in, record a score and restart. Verify panels update in place. Test DMs separately. If changing channels, retire old Discord messages manually.
- Useful references include [Components V2](https://docs.discord.com/developers/components/reference), [Gateway intents](https://docs.discord.com/developers/events/gateway#gateway-intents) and the [design plan](PLAN.md).
