# YPRClan | Rob Run bot build plan

## YPRClan setup for Discord

- Use #deposit-proof for receipts. Leave #chat and #updates untouched. Proposed new channels are #team-map for members and #clan-ops for officers.
- Select Elite Team and RobRun Team #1 through #4 by channel ID. Reserve RRWar #1 for wars. The three-player limit only applies to regular and Elite teams.
- Each team has three roster slots. Keep empty teams visible as 0/3. Separate voice attendance from assigned players.
- Elite Team reserves two slots for two designated clan members (select actual accounts once and store Discord IDs). Officers pick the rotating third from an eligible clan roster. Show each assigned player's voice presence. Never auto-replace a disconnected player. If four people join , show additional attendees separately without assigning them. An unfilled third slot stays open until selected.
- Regular teams follow VC occupancy up to three eligible players. If there is overflow, preserve assigned slots and let officers resolve ambiguous lineups. Never count an Elite player twice. No automatic moves or kicks.
- Put the wipe day and next estimated wipe above the cards. Include a My deposit button for private status.

## 1. Live team board

Start with one always-on TypeScript process using discord.js and SQLite on persistent storage. Back up the database daily. This keeps deployment simple for one clan. Switch to PostgreSQL if multiple instances need to write concurrently.

An admin runs /setup to choose team voice channels, a clan-only board, an officer channel, and the officer role. Check channel visibility before publishing, and exclude private VCs from the shared board. Use Discord channel IDs so renames work.

Show a Components V2 Container for each configured team VC, including empty teams with its name, headcount, roster and open slots if capacity is set. Exclude bots. Subscribe to GuildVoiceStates. Refresh both affected teams after moves and batch rapid updates. Edit stored board messages, splitting large boards before Discord's 40-component limit. Rebuild from current voice states after reconnects. Recreate deleted board messages.

Acceptance test — Move a player from Alpha to Bravo, then disconnect. The player appears exactly once after the move and disappears after disconnect. Restarting leaves one board.

## 2. Daily deposits

Keep the daily roster separate from live voice membership. Store Discord IDs and optional game names. Configure the daily amount (100,000), cutoff and named time zone. Show officers a preview of who owes before activating.

Store one obligation per Discord guild, clan day and member. Keep the amount due with the record. Log each confirmation, exemption or correction with officer ID, time and reason. Check officer permissions on every action. Use a transaction to prevent duplicate credits. Show the target date on confirmation and reject stale buttons at rollover.

Acceptance test — Two officers confirm the same member at once. The total increases by 100,000 once. Moving teams or leaving voice does not change the payment. A regular member cannot change anyone's record.

## 3. Close the day

At cutoff, preserve the day's roster and balances. Post the collected amount, expected amount, and names with no confirmed payment to the officer channel. Separate pending claims and exemptions. Allow audited corrections for a selected date and update the original report.

Track reports by server and clan day. Recover missed runs at startup. If posting may have succeeded before a crash, check recent reports for the same day before retrying. Flag incomplete roster data for officer review before issuing reminders.

Acceptance test — Simulate downtime across cutoff and restart twice. Verify a single dated report, correct totals, and a fresh day. Test a payment on either side of the cutoff.

## Discord references

- [Components V2 and message limits](https://docs.discord.com/developers/components/reference)
- [Voice State Update](https://docs.discord.com/developers/events/gateway-events#voice-state-update)
- [Gateway intents](https://docs.discord.com/developers/events/gateway#gateway-intents)

## Clan rules and screenshot review

Everyone with the clan role owes 100k per day, including offline members. Enable GuildMembers for the complete roster. Proposed rule for mid-day joins is to start next day unless added by an officer. Use Asia/Jerusalem for all calendar calculations. Default to local midnight, configurable in the panel. Keep individual payment status in the officer channel by default.

Watch #deposit-proof for image attachments using GuildMessages and MessageContent. Limit processing to this channel. If MessageContent is unavailable, provide a /deposit attachment command there. Match submissions by author ID and original message timestamp. Save the message ID, link and submission time. Backfill missed posts after downtime before closing reports. Use the message ID to ignore duplicate events.

A screenshot creates a pending claim. Show officers the player, linked game name, date, proof link and Approve or Request new proof buttons. Check the player, amount and date manually. Require a reason for rejection. Notify the player privately and allow resubmission. Flag missing or edited proof for review. Do not award extra credit for repeated uploads. A decision after midnight updates the original day. Show separate lists for no submission, replacement requested and waiting for review.

## Officer control panel and seven-day wipes

[Choose third] [Clear third] [Mark wipe] [Edit wipe date] [Review proofs] [Correct deposit] [Daily report] [Settings]

[Set server code] [Create war] [Manage wars]

Mark wipe previews the date and time in Israel and asks for confirmation. Save the officer and timestamp. Set Day 1, show Day N of 7 and predict the next wipe seven local calendar days later. Remind officers when due and wait for confirmation before beginning another cycle. Allow early or delayed wipes. Keep historical cycles and reports. Provide a per-cycle summary of expected and confirmed deposits.

Proposed rule for a mid-day wipe — assign the whole local date to the new cycle, carrying over that day's existing credits. Keep one daily obligation per member even on wipe day. Editing a wipe date recalculates cycle summaries without erasing payments. Allow officers to exempt a wipe day with a reason.

Acceptance tests — Verify four people in Elite produce at most three assigned players, the two reserved slots survive disconnects, and rotating the third leaves deposits intact. Check an offline member, duplicate upload, rejected and replaced proof, late approval, daylight saving change, double-clicked wipe and a wipe after a player already paid. Seven full days for one non-exempt member should total 700,000 due.

## 4. Main server code

Show the current code in the clan-only #team-map header beside the wipe day. For example, “Main server • EU-0000 | Day 3/7”. Store the code as text on the wipe record so leading zeros survive. Use EU-0000 as a format example. Trim spaces, uppercase input and preview before saving.

Mark wipe lets officers enter the new code or leave it pending. If blank, immediately replace the previous code with “Awaiting server code”. Set server code updates the active wipe and refreshes the header without restarting the cycle. Record who changed it and when. Keep old codes in wipe history. A code change never resets deposits or war rosters.

Acceptance test — Start a wipe without a code, set EU-0007, correct it, then restart. Verify only the corrected code appears on the board and no member owes a second deposit.

## 5. Scheduled wars

1. An officer selects Create war, enters the opponent, chooses 4v4, 6v6 or 12v12, and sets the match date, check-in time, start time and expected end in Asia/Jerusalem. Default check-in to 15 minutes before start. Preview the full dates, including overnight matches. Require check-in before start and end after start. Flag conflicting times for the same VC.
2. Choose a voice channel (default RRWar #1) and optionally enter a separate war server code. If no war code is supplied, leave it pending. Officers can explicitly copy the current main code. Flag that copy for reconfirmation if the main code changes before the match.
3. Publish one editable card per war in a proposed clan-only #wars channel. Show opponent, format, date, Israel times, countdown, VC, war code, starters, substitutes and open places. List upcoming wars in chronological order with links to the cards.
4. Members choose Available, Substitute only or Unavailable. Officers select starters and substitutes, then lock the lineup. The size limit applies to YPRClan's starters only. Show incomplete lineups and prevent duplicate selections or overbooking even on simultaneous edits. Warn officers about overlapping player assignments.
5. Remind starters and substitutes 60 minutes before the match and when check-in opens. Enable Check in for selected players. Track attendance separately from voice presence. Flag missing starters at check-in close (match start by default). Officers can promote a substitute and notify the affected players. A withdrawal immediately shows an open slot.
6. Rescheduling edits the existing card, asks players to reconfirm and replaces old reminders. Cancellation disables signups and stops reminders. Persist event IDs, message IDs, roster states and reminder delivery records across restarts. Archive the final roster, attendance and optional score after the match.

Acceptance tests — Fill each format to capacity, race two selections for the last slot, withdraw a starter and promote a substitute. Verify a 12v12 lineup stays independent of three-player teams. Reschedule across midnight, restart before check-in, cancel a war and confirm obsolete reminders never fire.

## Later additions

1. Looking for a player button with a cooldown and opt-in role.
2. Private reminder one hour before cutoff for missing or rejected proofs only.
3. Approved leave with an automatic return date.
4. Weekly treasury summary with expected, confirmed and outstanding amounts.
