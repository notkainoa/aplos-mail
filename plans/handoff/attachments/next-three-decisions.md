# Three topics at once: the speed experiment, the record, launch and money

Each choice has options and a suggestion. Reply like "S1A, R2B, L1A…", plus anything that looks off. The three topics don't depend on each other, so you can answer any of them first.

---

## 1. The speed experiment (what Job 6 and the first milestone wait on)

**What's already decided:** every panel, ours included, runs walled off from your mail and reads it only through the core (RETHINK Part 3 item 13). It has to meet DESIGN §5's budgets before we build any panel:

| Interaction | Budget |
|---|---|
| Triage key → state | ≤ 8 ms p95 |
| Triage key → next paint, focus moved | ≤ 16.7 ms p95, 50 ms hard cap |
| 10 E presses in 2 s | no dropped key, no frame over 33 ms |
| J/K to a prefetched neighbour | < 50 ms |
| Scroll 10,000 rows | no frame over 16.7 ms p95 |

**The experiment:** a throwaway "Home-like" panel (a list of 10,000 made-up conversations with J, K and E) is built twice. One copy runs inside the app as today. The other runs behind the wall. Both are measured the same way, and the gap between them is the answer. Nothing from it ships.

**Choice S1: what the wall is.**
- **A. Test both walls side by side** (suggested). One is a sandboxed frame inside the window, with its own origin, talking to the core over a message channel. The other is a separate view in its own process. It costs about one extra day, but if one wall fails we already have the other's numbers, with no second round.
- **B. Only the sandboxed frame.** It's quicker, but if it fails we start again.
- **C. Only the separate process.** It's the strongest wall, but the most likely to miss 8 ms.

**Choice S2: where a key press lands first.**
- **A. In the panel. The panel changes its own copy at once, then tells the core, and the core confirms** (suggested). This is DESIGN §5 rule 1 (commit on keydown) across the wall. Only the confirmation crosses the wall, so the 8 ms doesn't include a round trip. If the core refuses, the row goes back with Retry, as today.
- **B. The core decides every key and the panel waits for the answer.** It's simpler and the core is always the truth, but every key pays a round trip across the wall.

**Choice S3: who reads the keys.**
- **A. The panel reads keys itself, using the keys file the core gives it. The core always catches Esc and ⌘K first** (suggested). It's the fastest, and you can still never lock yourself out.
- **B. The core reads every key and sends the panel a command.** The core has full control, but that adds one more hop per key.

**Choice S4: where it is measured.**
- **A. A worker builds it and gets rough numbers on Linux. You then run the real pass on your Mac in a packaged build** (suggested). DESIGN says the budgets count only on your Mac in a packaged, signed build, and workers can't build that.
- **B. Only on your Mac.** One clean measurement, but every fix needs you.

**If it fails:** we come back with the numbers and decide then. Nothing else in Job 6 starts.

---

## 2. What the record holds (Job 4's brief needs this)

**What's already decided:** the record is what the core keeps per item: its job, section, treatment, short version, one sentence on why, and its topic matches. A conversation is one item, and its newest email decides. Panels with "record only" access see job, sender, subject and the short version.

**My proposed fields, per conversation:**

| Field | What it holds |
|---|---|
| conversation, account | which conversation it is |
| decided from | the newest email it was decided from |
| seen up to | the last email you saw, so the short version covers only what's new |
| job, kind, section, treatment | the four decisions |
| short version | the text you see |
| facts | for a brief, each fact named in the treatment file with its exact copied value ("arrival date: 3 Dec") |
| why | one plain sentence |
| topic matches | each topic section, plus sure or unsure |
| confidence | the model's number, plus sure or unsure |
| decided by | your correction, plain facts, the decisions model or the thinking model, and which model by name |
| decided at | when |

The "decided by" field is what makes the "no worse" rule and "check my work" possible.

**Choice R1: one record per conversation, or per email.**
- **A. Per conversation, keeping earlier decisions as history** (suggested). Everything on screen is a conversation, so this is the one thing to read and test.
- **B. Per email, with the conversation worked out from its emails.** It holds more detail, but every panel has to do the "newest email wins" step itself.

**Choice R2: what "record only" lets a panel see.** Today it's job, sender, subject and the short version.
- **A. Everything in the table above** (suggested). That includes facts, why and topic matches, so a panel like a shipping board can show arrival dates without the full email. None of it is the email's full text.
- **B. Keep it to the four fields.** It's tighter, but most useful panels would then need full text, which is a bigger permission.

**Choice R3: what a correction is.**
- **A. A correction fixes one conversation. Aplos then offers "do this for all from this sender" (or this kind), and a yes writes a section, treatment or rule file** (suggested). Learning stays visible and undoable as block files, like "always show these in full". The correction itself stays in the core.
- **B. Corrections quietly generalise inside the core.** There's less to look at, but you can't see or edit what Aplos learned.

**Choice R4: what is decided again when a block file changes.**
- **A. Fixed-field matches are redone at once over all mail, which is free with no model. Topic matches and brief facts are redone for the last two weeks, in batches under the daily cap** (suggested). A new "Soccer" section fills straight away without paying for years of mail.
- **B. Only new mail.** It's the cheapest, but a new topic section starts empty.
- **C. All mail.** It's complete, but on a large mailbox it costs real money on your key.

---

## 3. Launch and money (nothing in the plan covers this yet)

**What's already true:** there are no users yet (GO-LIVE.md, 2026-11-18). Every AI feature can run on the user's own key, subscription or local model (RETHINK Part 4), so Aplos pays nothing for AI unless we choose to. Sorting works with AI off, but hides much less. The order is blocks first, then the default version, then good sorting, then coding agents.

**Choice L1: who the first release (0.1) is for.**
- **A. You plus a small invite list (about 10 to 20 people), Gmail on Mac only** (suggested). The default version must fit people who aren't you, and this is the cheapest way to find out.
- **B. A public download.** It reaches more people, but you get support load and first impressions before the sorting is proven.
- **C. Only you.** There's no load, but you never learn whether the defaults fit anyone else.

**Choice L2: how you learn whether sorting works for invitees.** Their mail must never leave their Mac.
- **A. An opt-in "share my numbers" setting.** It sends only counts: how many corrections, per job, and how often "see full email" was pressed. It never sends text, addresses or subjects, and you see exactly what's sent (suggested). This would be the app's first network call to us, so it needs its own privacy line on the site.
- **B. Nothing automatic. Invitees tell you, or send a report they review first.** It's the most private, but you get fewer and vaguer answers.

**Choice L3: AI for people with no key.**
- **A. For the invite release, onboarding asks for their own key, with a free Groq key as the easy path, or "skip, sort without AI"** (suggested). There's no server and no cost to you.
- **B. Aplos pays for AI through its own server.** It's the smoothest start, but you need a server, abuse limits and a bill, before you know anyone wants it.

**Choice L4: money.**
- **A. Free during the invite release. Decide pricing once sorting meets its targets on other people's mail** (suggested). Pricing before the product works is guessing.
- **B. Free and open source for good, with users paying their own AI.** It's simple and fits the public repo, but it leaves nothing to fund the work.
- **C. A paid subscription from 0.1.** That's revenue early, but it charges people for something still unproven.

**Choice L5: what the invite release includes.**
- **A. The default version, plus the sidebar agent writing settings blocks. Coding agents and custom panels come later** (suggested). This follows the decided order, and settings blocks are undoable and safe.
- **B. Everything, coding agents included.** Power users would love it, but it's the most to support at once.
- **C. Sorting only, no agent.** It's the smallest, but you can't test "make a section for my kid's soccer".
