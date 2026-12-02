# Lightbox admin guide

This guide covers running Lightbox for the class:

- [Accounts](#accounts)
- [Announcements](#announcements)
- [Moderation](#moderation)
- [Class polls](#class-polls)
- [Weekly challenge and class insights](#weekly-challenge-and-class-insights)
- [The AI queue](#the-ai-queue)
- [Content gaps](#content-gaps)
- [Health](#health)
- [Daily reminders](#daily-reminders)
- [Exports and the pipeline](#exports-and-the-pipeline)
- [Backups and restore](#backups-and-restore)
- [Rotating the OpenCode key](#rotating-the-opencode-key)

Everything under `/admin` is for admins only, and each request checks the role again. Admin actions are written to the audit log, and the latest ones are listed under **Recent activity** on the Admin page.

## Accounts

There is no self sign-up. You issue every account from **Admin › Add a classmate** (`/admin`).

1. **Fill in the details:**
   - **Username:** 3 to 32 characters. Letters, numbers, dot, dash and underscore are allowed, and it's stored in lower case. For example `ayesha.k`.
   - **Display name:** what classmates see on comments and the leaderboard. It falls back to the username.
   - **Role:** *member* for classmates, *admin* for anyone who helps you moderate.
2. **Send the temporary password.** Lightbox shows it once, in the form `abcd-efgh-jkmn`. The **Copy login details** button copies a ready-made message with the link, username and password. Send it privately, in person or by direct message.
3. **First sign-in:** the classmate must choose their own password before they can do anything else. It needs at least 10 characters, mixing letters with numbers or symbols. They then answer three quick questions (exam date, daily time and confidence) that set their goals and their daily plan.

### Setting up the whole class

The **Users** tab opens with a set-up checklist that ticks itself off as you go:

1. **Create an account for each classmate.** Choose **Several** to paste the whole class at once, one person per line.
2. **Share the logins.** The password dialog can:
   - **print cut-out login slips**, one per person, with the link, username, temporary password and first-sign-in steps;
   - **send each person a WhatsApp message** with the same details, using the button beside their name.
3. **Chase anyone who has not signed in.** The checklist shows how many people haven't chosen a password yet and filters the list to them.
4. **Post a welcome announcement.** Mention the weekly challenge in Class.

The **Users** list has these actions on each row:

| Action | What happens |
|---|---|
| **Reset password** | Issues a new temporary password. It also signs the person out everywhere and makes them choose a new password again. Under **Awaiting first sign-in**, **Re-issue these passwords** does it for everyone listed at once and shows all the logins together, ready to print or send. |
| **Disable / Enable** | Disabling signs the person out at once and blocks sign-in. Their collections stop appearing as class collections. Their data stays, so enabling them again restores everything. |
| **Make admin / Make member** | Lightbox always keeps at least one active admin. |

After 8 failed attempts, sign-in is throttled for 15 minutes for that username and address. Sessions last 30 days.

The very first admin is created from the `ADMIN_USERNAME`, `ADMIN_DISPLAY_NAME` and `ADMIN_INITIAL_PASSWORD` values in `.env`. This only happens while the database has no users.

## Announcements

**Admin › Announcement** posts a short message, up to 600 characters, to everyone's Home dashboard. **Show for** lets it expire by itself after a day, three days, a week or two weeks; otherwise hide it when it's no longer needed.

## Class radar

**Admin › Radar** lists every student, flagged ones first: readiness, days to the exam, cards due, last study day and streak. Flags mark anyone who **never signed in**, has been **silent 3+ days** or is **behind pace**. **Nudge** sends that student one in-app notification saying what would help most (sign in, the cards waiting, or a short session today). Nudges are written to the audit log.

**Model check**, under the radar, tests the mastery number every page uses. **Run the check** replays the last 60 days: each past-paper answer is compared with what the model said about its topic that morning (only evidence from before then), with plain accuracy so far, and with the class average. It reports a Brier score for each (lower is better; the model should beat plain accuracy and both should beat the class average) and a table of how the model's predicted chances held up. It takes a few seconds and is cached for 10 minutes.

## Moderation

Classmates can comment on facts, topics, MCQs, images and disputed items. They can also upvote comments and report errors. Comments and reports never change the content itself, which belongs to the pipeline.

- **Comments:** an admin can hide a comment and give a reason. A hidden comment stays in the database with who hid it and why, so you can show it again later. Authors can edit or delete their own comments.
- **Reports:** each report records:
  - **What it's about:** a fact, topic, MCQ, image or comment.
  - **Kind:** wrong, source, typo, unclear, duplicate, offensive or other.
  - **Details:** an optional quote and the page it came from.

  Work through the queue and set each report to **accepted**, **rejected** or **fixed**, with a short resolution note. When several people reported the same item, **Mark all N on this item fixed** answers them all with one note.
- **Rate limits:** comments, reports and AI requests are rate-limited per person, which stops a stuck key or a bad day from flooding the class.

## Class polls

Class polls let everyone vote on a disputed MCQ's key. You can also run a custom poll with your own question and options.

- Each MCQ has at most one poll.
- Each person has one vote and can change it until the poll closes.
- A poll can have a closing time, or you can close it by hand.

Poll results are opinion, not evidence. Lightbox keeps showing the pipeline's verdict and evidence beside them.

## Weekly challenge and class insights

Both run on their own; there's nothing to set up.

- **Weekly challenge:** every Monday (Pakistan time), Lightbox picks 15 keyed, undisputed past-paper MCQs, spread across systems and clear of the last four weeks' questions. Everyone gets the same set, one minute per question, with one attempt each. Attempts whose time runs out are scored as they stand. The board on **Class** ranks the week's finishers by score, then speed, and Home nudges people who haven't finished.
- **Where the class slips:** an anonymous summary on **Class** of the questions most people get wrong (with the most popular wrong answer) and the topics with the most forgotten cards and wrong answers over the last 30 days. It never shows names, and an item appears only once at least 3 different people contributed. Use it to choose what to go over in a teaching session.

## The AI queue

AI features run through the OpenCode Go gateway (see the `OPENCODE_API_KEY` and `AI_*` settings in the README):

- **Explain this fact**
- **The tutor**, with one-tap next steps
- **Why B, not C?** after a wrong MCQ answer
- **Topic study aids:** a 60-second recap, memory hooks and how the topic is examined
- **The TOACS coach**
- **Disputed-evidence summaries**
- **Generate MCQs**

All of them are labelled as AI, cite the Lightbox fact IDs they used, and never replace verified content. Complete answers are cached (cut-off ones are not), students opening the same item at once share one request, and each person has a daily cap (`AI_DAILY_CAP`).

Generated MCQs go into the approval queue on **Admin › AI review** as **pending**. For each one, check the stem, the options, the key and the explanation against the cited facts. You can edit them inline. Then:

- **Approve** it, and it appears in `/practice/ai` for everyone.
- **Reject** it, with a reason the creator sees, and it stays out of practice.

To work faster:

- **Review several at once:** tick questions (or **Choose all**), then **Approve chosen** or **Reject chosen** with one reason.
- **Riskiest first:** pending questions are sorted by a second-pass check, and a **Check:** badge says what to look at (a missing, unchecked or disputed fact, an explanation that cites none of its facts, empty or repeated options, a thin explanation).
- **Keyboard:** focus a question and press **J** or **K** to move, **A** to approve, **R** to write a rejection reason.
- **Fill thin topics with AI questions:** pick topics (or **Pick the thinnest**), choose how many per topic, and **Generate**. Lightbox writes each topic's questions from its verified facts only, drops near-duplicates of questions already in the bank, and sends the rest to the queue. A daily cap or a missing key stops the run.

**AI quality** on the same tab shows each AI feature's volume over recent days: answers, how many were shared from the cache, failures, average time, and grounding. **Grounded** means every citation is a fact the AI was given. **Unsourced** answers cited nothing and are worth spot-checking. It also shows the students' thumbs up and down. Only the counts are logged, never the answer text.

**Shared answers students marked down** lists explanations, study aids and mistake explanations with more down votes than up, with the reasons students gave (wrong, unclear, not in the notes, too long). One that reaches two more down votes than up on its current version is dropped and made again on its next open; votes on the old version don't count against the new one. Open an item and press regenerate to replace it sooner.

**Pre-generate shared answers** makes topic aids, fact explanations and mistake explanations ahead of time, so students open them at once. Pick the kinds, a limit (up to 2000 per run) and whether to start now; otherwise the run waits for 1 to 6 am Pakistan time. It makes one answer at a time (leaving the other AI slot for students), skips answers that already exist, so a stopped run resumes, and uses no one's daily requests. Its tokens show in AI usage under your name. **Stop after this one** ends a run.

Approvals and rejections are written to the audit log. If the gateway is down or the key is missing, the AI features say "AI unavailable" and the rest of Lightbox works as normal.

## Content gaps

**Admin › Content gaps** shows what the notes are missing, from how the class actually uses them:

- **Tutor questions the notes could not answer.**
- **Questions the class gets wrong.**
- **Cards the class keeps forgetting.**
- **Read topics with no past-paper question.**
- **Unverified facts people are reading.**

Hand these to the pipeline as candidates for new facts, better cards or verification. Lightbox itself never changes content.

## Health

**Admin › Health** shows how the server is doing since its last restart:

- Uptime, errors and warnings in the last 24 hours, memory, database size and the Node version.
- **Failing routes**, **slowest routes** and **busiest routes**.
- **Recent warnings and errors**, including JavaScript errors reported by students' browsers (rate-limited).

The server writes JSON log lines to standard output. Set `LOG_LEVEL` to `info` for more detail while debugging.

**Alerts:** when the server logs 10 or more errors within 10 minutes (browser errors don't count), every admin gets one in-app notification pointing here, at most once an hour. A deploy that fails its checks and is rolled back also notifies every admin.

## Daily reminders

Students can turn on one study reminder a day under **Account › Study settings**. Reminders need a VAPID key pair on the server:

1. On a development machine, run `npm run vapid`. It prints three lines.
2. Paste them into `/opt/lightbox/.env` as `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` or `https:` contact).
3. Recreate the web container so it reads them: `cd /opt/lightbox && docker compose up -d --force-recreate web`.

Each student's reminder fires at the time they chose on their own device's clock (their time zone is saved with the setting); everything else about days stays on Pakistan time. Without the keys, the reminder setting is hidden. Pushes arrive empty and the app asks the server what to show, so no study data passes through the browser vendors' push services. Keep the same keys: changing them silently breaks everyone's existing subscriptions. A subscription is removed only when the push service says it is gone (404 or 410), so an outage never unsubscribes anyone.

## Exports and the pipeline

Content flows one way: the pipeline's `_output` folder feeds the site, and the site never writes back.

1. **Reports to the pipeline:** export the open reports as JSON from the moderation view. Hand the file to the pipeline run that fixes facts, cards or keys.
2. **Pipeline to the site:** after the pipeline has fixed the content, regenerate the site data on a development machine and deploy:
   ```bash
   npm run export-content -- "D:/Radiology Exam Material/_output"
   npm test && npm run build
   git commit -am "Content update" && git push      # the workflow deploys it
   ```
   The export fails if any count doesn't match the source, which stops a partial copy from shipping.
3. **Close the loop:** mark the matching reports as **fixed**.

Students can also take content out themselves:

- **Anki decks or CSV:** from the Library, a collection or a system page. These use `/api/export/anki` and `/api/export/cards.csv`.
- **Their own data as JSON:** from the Account page (`/api/export/me.json`).

These exports only ever contain the requesting user's own data, plus verified cards.

## Deploys

A push to `main` runs the tests, builds the image and deploys it. On the server, `/opt/lightbox/release.sh`:

1. Backs up the database first (the deploy stops if the backup fails).
2. Records the new image tag as `TAG=` in `/opt/lightbox/.env` (and in `.tag`), so any later `docker compose up` starts the same version, never a newer `latest` that failed its checks.
3. Starts it, waits for `/api/health` (which reports the running `version`), then runs `deploy/smoke.mjs` inside the container: the sign-in page, the redirect for signed-out visitors, the service worker, and the main pages signed in, through a two-minute session for the first active admin that is removed afterwards.
4. If any step fails, puts the previous tag back, waits for it to be healthy and notifies every admin.

Run the smoke test by hand at any time: `docker exec lightbox-web node deploy/smoke.mjs`.

## Backups and restore

The `lightbox-backup` container copies the SQLite database every night at 03:00 Pakistan time:

- **Location:** `/opt/lightbox/backups/lightbox-YYYY-MM-DD-HH-MM.db`
- **Kept:** 14 days.
- **Method:** SQLite's online backup, so the copy is consistent while the site keeps running.

**Take a backup now**, for example before a risky change:

```bash
docker exec lightbox-backup node deploy/backup.mjs --once
ls -lh /opt/lightbox/backups | tail -3
```

**Copy a backup off the server** from your own machine:

```bash
scp vps:/opt/lightbox/backups/lightbox-2026-10-05-03-00.db .
```

**Restore a backup:**

```bash
cd /opt/lightbox
docker compose stop web backup
keep=data/before-restore-$(date +%F-%H%M); mkdir "$keep"
mv data/lightbox.db* "$keep"/            # the current state, with its write-ahead files, just in case
cp backups/lightbox-2026-10-05-03-00.db data/lightbox.db
chown 1000:1000 data/lightbox.db
docker compose start web backup
curl -s https://lightbox.polytronx.com/api/health
```

Move the whole set of `lightbox.db*` files: recent writes live in `lightbox.db-wal`, and an old one left beside the restored copy would be replayed onto it.

Anything written after the backup was taken is lost. That includes reviews, comments and new accounts, so tell the class.

To check a backup without restoring it, open it with `sqlite3 lightbox-….db 'PRAGMA integrity_check; SELECT COUNT(*) FROM users;'`.

## Rotating the OpenCode key

Rotate the key if it may have leaked or a classmate has seen it, or as routine hygiene.

1. Create a new key in the OpenCode dashboard.
2. On the VPS, edit `/opt/lightbox/.env` and replace `OPENCODE_API_KEY=` with the new key.
3. Recreate the web container so it reads the new environment. A plain `restart` keeps the old values. The running version stays as it is: each deploy records it as `TAG=` in the same `.env`.
   ```bash
   cd /opt/lightbox && docker compose up -d --force-recreate web
   ```
4. Open any fact page and press **Explain** to check that the AI answers.
5. Revoke the old key in the OpenCode dashboard.

Use the same steps to change `AI_MODEL`, `AI_DAILY_CAP` or the fallback settings. Never commit a key to the repository, and never paste it into chat or an issue.
