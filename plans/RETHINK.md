# Rethink: what Aplos shows you, and how it is built

Written 2026-11-19 from a conversation with the owner, the day after 0.0.1 shipped. This is the active product direction for `next` and the `0.1` invite release. As of 2026-12-11, Jobs 1–3, Job 4's core record/corrections/two-speed redo (follow-ups J4f `#687` and J4g `#705` open), the settings-block system, the AI decider, the sandboxed panel wall, the Paper kit, the default panels and the sidebar agent are merged on `next`; live integration, calibration and release hardening are tracked in [next/README.md](next/README.md) and [next/EXECUTION.md](next/EXECUTION.md).

## In plain English

Aplos should bring every email account into one calm app and do the annoying parts for you. It hides what you don't need, shortens what can be shortened, and shows the whole email when the writing itself is the point.

Two things change from today's app:

1. **How mail is sorted and shown.** Today Home sorts on one scale (Do now, Important updates, Low importance) and treats every email the same. The new version decides two things separately for each email: where it goes, and how much of it you see.
2. **How the app is built.** A small core that can't be changed, with everything else made of building blocks. The version a normal person downloads is just our own set of blocks. Anyone can change it by asking the agent, and someone with a coding agent can rebuild whole panels.

## Words we use

| Word | Meaning |
|---|---|
| Core | The part that can't be customised: accounts, mail store, sync, sending, the safe frame that shows email, permissions, undo, the record and your corrections. |
| Block | A piece built on the core. Sections, treatments, rules, panels, themes and keys are blocks. |
| Engine block | A block that plugs into the engine instead of the screen: a mail provider, a decider, an AI model. |
| Default version | Our own set of blocks. What you get when you download Aplos and change nothing. |
| Job | What an email is doing: asking, updating, something to read, a new person, a record, or something you never asked for. |
| Kind | A recognisable type of machine-sent mail from one sender, such as one shop's shipping notices. |
| Section | A place mail appears, such as Needs you or Newsletters. |
| Treatment | How much of an email you see: line, brief, full, or not shown. |
| Line | One sentence. Reading it finishes the email. |
| Brief | The few facts that matter plus the one action. |
| Record | What the core keeps for every conversation: its job, its section, its treatment, the short version, one sentence on why, which topic sections it matches, and how it was decided (Part 3 item 31). |
| Decider | The block that fills in the record. Ours ships by default and can be swapped. |
| Correction | You telling Aplos it got something wrong. Corrections always win. |

## Part 1: deciding what to show

> **What this means:** the job an email is doing decides where it goes and how much of it you see. You can always get the full email, and Aplos learns from the times you ask for it.

1. **Two decisions per email, made separately.** Where it goes (or whether you see it at all), and how much of it you get. A low-urgency email can still be shown in full, and an important one can be a single line.
2. **The job decides, not the sender.** A person you know can send a plain update, and that becomes one line. A person asking for approval gets shortened to the ask.
3. **Six jobs in the default version:**

   | Job | Example | Where | How much |
   |---|---|---|---|
   | Asks you for something | Approve, reply, pay, sign, pick a time | Needs you | The ask, shortened, with its action |
   | Tells you something that affects you | Delivered, flight check-in, meeting moved | Updates | A line, or a brief |
   | Something you chose to read | Newsletters | Newsletters | Full |
   | Someone new writing to you personally | A real cold email | New people | Full |
   | A record | Receipts, statements, policy updates | Receipts and records | Not shown, findable |
   | Wants something you never asked for | Promos, mass outreach, app notifications | Everything else | Not shown |

4. **Machine mail is decided per kind; mail from people is decided per email.** One shop's shipping notices look the same every time. A person's email depends on what they wrote.
5. **The short version replaces the email.** A "see full email" button is always there, and every press is remembered.
6. **A short version must be trustworthy.** Numbers, dates, names and codes are copied exactly. It says when it left out something that could matter. If it can't be complete, the email is not shortened.
7. **Two guards for mail from people.** A short email from a person is never shortened. When you reply, their actual words are in front of you.
8. **Learning.** One press of "see full email" changes nothing. After about three for the same kind, Aplos asks once whether to always show them in full. It offers to shorten mail you keep clearing unread. It never changes treatment silently. A direct correction applies at once.
9. **Catching mistakes.** Only mail the decider is confident about goes to Everything else. For the first few weeks a "check my work" line shows the few it was least sure about. A model's stated confidence is not trusted until it is checked against Job 2's test set and your real corrections. The confidence line is not a fixed number: it is placed so that wrongly hidden mail (a real email sent to Everything else) stays at or below a set rate on the test set, and it is placed again whenever the model changes. When even the thinking model is unsure, the email is shown in full and stays visible. (Decided 2026-11-28.)
   **The rate is 1 in 200 (owner, 2026-11-29).** Wrongly hidden means an email whose real job is ask, update or new person that ends up in Everything else or not shown. Every other misplaced email (wrong section, wrong shape, wrong job) also counts as a mistake: it is counted and reported beside the rate on every run, but the line is placed by the rate. **No worse (owner, 2026-11-30):** a change to the decider, its models or our default blocks cannot ship if the share of misplaced mail on the test set goes up, even when the 1 in 200 still holds. A fixed limit for misplaced mail is set later, from the first real numbers (Job 2's sorter and the first model runs). To show 1 in 200 with 95% certainty, the test set needs about 600 emails on the hidden side with none wrongly hidden (about 3 × 200), so Job 2's made-up set grows to about 600 hidden-side emails before launch. After launch, your own corrections place the line again; they stay on your Mac and are never committed.
10. **The order the decider works in.** Your corrections first, then plain facts about the email (bulk markers, no-reply senders, whether you've written to them), then a decisions model, then a thinking model for the ones the first model was unsure of. The thinking model also settles which section. The plan names no models: the default pair is the cheapest decisions model and thinking model on the default provider (Groq) that meet the targets on Job 2's test set, measured again when models change. Anyone can pick other models (Part 4). (Decided 2026-11-28.)
11. **Without any AI model**, sorting still works from the plain facts. Mail from people then all goes to Needs you, in full.
12. **A newsletter is defined by its job**: recurring writing sent the same to everyone, where nothing in it is about you or needs you. A bulk email with a real date or ask in it is treated as an update or an ask.
13. **A conversation is one item.** Its newest email decides its job and section, and its short version covers only what is new since you last looked. One conversation never shows in two sections, and a reply moves the whole conversation. (Owner, 2026-11-24.)
14. **A real cold email versus mass outreach (owner, 2026-11-28).** Plain facts first: bulk headers (such as List-Unsubscribe or a bulk sending address) or a known outreach or marketing sending tool make it mass outreach, with no model. A tracking pixel or wrapped links alone are only a hint, because people send with trackers too. The model judges the rest by asking whether one person wrote it to you specifically, about something specific to you. Unsure ones go to New people and show in "check my work", so a real person is never hidden by a guess.

## Part 2: the default version

> **What this means:** this is the product for most people, because most people will never customise anything.

**Home, in this order**

1. Needs you
2. Updates
3. New people
4. Waiting on (mail you sent that hasn't been answered; today's Follow up)

**In the sidebar**

- **Newsletters:** all of them, in full, with a one-click unsubscribe per sender.
- **Receipts and records:** filed and searchable, never shown. A failed payment, a refund or an unusually large charge is an update and goes on Home.
- **Everything else:** promos, mass outreach, app notifications. A small count, and you can open it. (Replaces the name "Low importance".)
- **Later, Done and Search** stay as they are today.

**Other choices**

- **Promos** are the user's choice. Onboarding asks; until then they sit in Everything else.
- **Calendar:** the full week and month view leaves the default version and is planned as an official plug-in later. The calendar smarts stay in the engine: spotting a date in an email, checking you're free, offering to add it, adding it when you say yes. Invitations appear in Needs you with Yes, Maybe and No.
- **Ask and Today (owner, 2026-11-24):** today's Ask panel becomes the sidebar agent (Part 4). Today's Today panel leaves the default version and moves into the calendar plug-in. The small peek at a day when Aplos offers to add an event stays.
- **Onboarding** learns from your real mailbox. It shows real examples of your highest-volume kinds and asks what you want done with them, with good defaults for the rest. **The steps (owner, 2026-11-29):** it runs during the first sync, on your newest two weeks sorted first. It shows your 5 highest-volume kinds one at a time, each with a real example and our default already picked (such as "Updates, as a brief"); one key accepts and another changes it, and "More" keeps going. Then one question: show promos or keep them hidden. Then Home opens, and the rest is learned from corrections. There is no questionnaire. Esc skips it: the defaults apply, promos stay hidden, and you can run it again from Settings.
- **The first briefs (owner, 2026-11-28)** are three treatment files (Part 3 item 16): shipping and delivery (arrival date, carrier, tracking number), flights and travel (date, time, flight or booking number, place), and bills and payments due (amount, due date, who to pay). Each has fixed facts to copy exactly and one thing to do. Sign-in codes are a line, not a brief: the code itself is the one fact. More kinds come later, chosen by how common they are on the test set.
- **Everything is customisable.**

## Part 3: how it is built

> **What this means:** most of today's screens get rebuilt as blocks. The engine mostly stays.

1. **A core plus blocks.** See the table of words above for what is in the core.
2. **The default version uses only the public blocks.** If our own Home can't be built from them, the blocks are wrong.
3. **This is a rebuild of most screens**, accepted by the owner one day after 0.0.1.
4. **Blocks carry the Paper look**, so a custom section still looks like Aplos.
5. **The record and your corrections live in the core. The decider is a swappable block.** Any block can read the record or ignore it. A version that ignores it is a plain classic inbox.
6. **Engine blocks exist too:** mail providers, the decider, AI models. They get a higher bar than screen blocks. A provider block sees only the one account it was added for, must pass a fixed set of tests, and is only ever added by a click from you.
7. **Other mail accounts come after** the default version works well on Gmail. To keep that easy: nothing Gmail-only leaks up into the blocks, and the old Outlook, iCloud and Fastmail code is kept until it is ported.
8. **Permissions follow one rule.** Anything you can undo, an extension can just do. Anything you can't undo (sending, forwarding, permanent delete) asks first. You can switch the asking off for one extension, and back on. An agent can never grant itself that.
9. **The engine core's size cap goes up.** The owner agreed on 2026-11-20; the new number will be proposed from a measurement of what the record needs.
10. **The first milestone is the block system (owner, 2026-11-24).** Define the blocks first, then build the default version from them and get the sorting good, then open the door to coding agents.
11. **Two kinds of block (owner, 2026-11-25).** Sections, treatments, rules, themes and keys are settings: a description that runs no code, so anyone can make one by asking the agent. Only panels are code, run walled off from your mail under the same permission rule.
12. **A section chooses mail by fixed fields plus an optional topic (owner, 2026-11-25).** The fixed fields are job, kind, sender, account, label, date and whether you have written to them; our own Home sections use only these (Needs you is job "ask"). A topic is a few plain words, such as "my kid's soccer team". The decider checks each email against every topic while it fills in the record, in the same model call, so a topic adds no extra requests and catches senders the section has never seen. With AI off, a topic section falls back to its fixed fields. Topic matches can be wrong, so the uncertain ones show in "check my work", like the six jobs.
13. **Every code panel is walled off, ours included (owner, 2026-11-25).** A panel sees mail only through the core's API, and only what its permissions allow. Email bodies always render in the core's safe frame, never inside the panel. Our own Home and reader are panels like any other, so the default version proves the public blocks are enough (item 2). Before any panel is built, one speed experiment checks that a walled-off panel still meets DESIGN.md §5's budgets (key to state 8 ms or less p95, key to next paint 16.7 ms or less p95). If it cannot, this decision is reopened before building.
14. **What a panel may see is two choices made when you add it (owner, 2026-11-25).** Which mail: all of it, or only named sections. How much: the record only (every field in item 31, none of them the email's text), or the full text too. Our own Home asks for all mail and the record only; email bodies render in the core's safe frame, so it never needs the full text. What a panel may do follows the permission rule in item 8.
15. **A settings block is one small text file in Aplos's data folder (owner, 2026-11-25).** A coding agent such as Claude Code or Codex edits it like any other file, and sharing a block is sending its file. Aplos keeps every earlier version, so changing a block can be undone, and under item 8 an extension or the agent can just do it. Aplos checks each file when it loads it; a broken file is skipped and named in Settings, and Home never breaks because of it.
16. **A treatment file is which mail, a shape, and for a brief the facts it must show (owner, 2026-11-25).** Which mail uses the same picker as a section (item 12). The shape is line, brief, full or not shown. A brief lists its facts in plain words, such as "arrival date, carrier, tracking number". The decider fills them in during the same call and copies them exactly (Part 1 item 6); if one is missing, the email is not shortened. So each brief is predictable and can be tested per kind.
17. **A rule file is which mail plus undoable actions only (owner, 2026-11-25).** "When mail like this arrives, do this." It uses the same picker as a section (item 12). Its actions are only ones you can undo: archive, label, mark read, snooze, pin, notify me. Under item 8 these just happen, so a rule never asks. Sending, forwarding and deleting are not allowed in a rule; if that is ever added, it is its own decision, and the switch that turns off asking lives in the core, never in the file.
18. **A theme file sets only Paper's named colour tokens, for light and night (owner, 2026-11-25).** Examples are `--shell`, `--ink` and `--accent` from DESIGN.md. Layout, type, sizes, spacing, corners and motion cannot change, so a theme cannot break Home or the key budgets. Aplos checks contrast when it loads the file (4.5:1 for text, 3:1 for non-text, in both light and night); a theme that fails is skipped and named in Settings, like any broken file (item 15). Our own light and night themes are theme files too.
19. **A keys file maps commands to keys, per context (owner, 2026-11-25).** For example "Done: E in Lists". It can only name commands that exist in the registry (DESIGN.md §8): the core's, plus those a panel declares. One key runs one command. Aplos checks the file when it loads it; a key used twice in one context is skipped and named in Settings. Esc and ⌘K can never be unbound, so you cannot lock yourself out. Our DESIGN.md §8 keymap is the default keys file. Anything with several steps belongs in a rule file or a panel.
20. **For now, a block is shared only by sending its file (owner, 2026-11-25).** When you open a block file, Aplos first shows what it does in plain words, such as "Archives mail from shop.example" or "A panel that wants: the Soccer section, record only", and adds it only if you say yes. There is no server and no gallery. A gallery, or installing from a link with updates, would be its own decision once people actually share blocks.
21. **Block files are JSON, one folder per kind (owner, 2026-11-28).** Each file is checked against a published schema, so agents and editors catch mistakes as they type, and Node reads it with no extra library. The folders are `sections/`, `treatments/`, `rules/`, `themes/`, `keys/` and `panels/`. For example `{ "match": { "kind": "shipping" }, "shape": "brief", "facts": ["arrival date", "carrier", "tracking number"] }`.
22. **Earlier versions live in a hidden `.history/` folder (owner, 2026-11-28).** Each change keeps a timestamped copy of the old file, and undo copies it back. No git is needed.
23. **The order of sections on Home is one `home` file (owner, 2026-11-28).** It lists section names in order, so two sections can never tie. A conversation that matches two sections goes to the first one in that order (Part 1 item 13 keeps it in one section).
24. **When two treatments match, yours beat ours, then the one that shows more wins (owner, 2026-11-28).** Full beats brief, brief beats line, and line beats not shown, so a clash lands on the visible side.
25. **Every matching rule runs (owner, 2026-11-28).** If two rules' actions clash, such as archive and pin, that pair is skipped and named in Settings.
26. **Aplos gives panels a small Paper kit (owner, 2026-11-28).** It has rows, lists, buttons, key hints and the theme's colour tokens. Any framework is allowed, but the kit is the easy path, so custom panels still look like Aplos (item 4).
27. **For now, the sidebar agent writes settings blocks only (owner, 2026-11-28).** It writes a panel only when you power it with your own Claude Code or Codex. Otherwise it suggests asking your coding agent. Whoever writes a file, Aplos notices the change, checks it and applies it with one plain line and Undo, such as "New section Soccer. Undo". A panel that wants more access than before asks first. The owner expects this may change if the agent itself becomes a panel that uses Codex: then what it may write is just that panel's permission (writing settings is undoable and just happens; writing a panel is new code and asks).
28. **Our default blocks ship read-only inside the app; a file of yours with the same name replaces ours (owner, 2026-11-28).** "Edit" on any of our blocks, panels included, makes a copy in your data folder that you or your agent can change freely. Our updates still reach every default you never edited. Once you edit one, our updates no longer reach it; Settings then says "Aplos updated the original" and offers to compare or reset. "Reset to default" deletes your copy.
29. **How we differ from Powermove (owner, 2026-11-29).** Powermove (a Mac video editor) has the same shape: a tiny core, everything else an extension, its own panels built that way, and a coding agent that writes new extensions. Aplos differs in what it is for. It is an email app that sorts your mail well, which you can also reshape: the default version with good sorting is the product, and customising is the extra (Part 2: most people never customise). So the site and onboarding lead with sorting, not blocks. It also differs in safety, because it holds your mail: most blocks are settings files that run no code, every panel is walled off from your mail (item 13), and anything you can't undo asks first (item 8).
30. **The speed experiment (owner, 2026-11-30).** A throwaway Home-like panel (10,000 made-up conversations, with J, K and E) is built twice: once inside the app as today, and once behind the wall. Both walls are tested side by side: a sandboxed frame inside the window with its own origin, and a separate view in its own process. A key lands in the panel first: the panel changes its own copy at once, then tells the core, and the core confirms (DESIGN §5 rule 1 across the wall; a refused change goes back with Retry). The panel reads keys itself from the keys file the core gives it; the core always catches Esc and ⌘K first. A worker gets rough numbers on Linux; the pass that counts is the owner's, on his Mac in a packaged build, against DESIGN §5's budgets. If both walls fail, we decide again from the numbers before anything else in Job 6 starts. Nothing from it ships.
31. **The record is per conversation (owner, 2026-11-30).** Earlier decisions are kept as its history. Its fields: conversation and account; the email it was decided from; the last email you saw (so the short version covers only what is new); job, kind, section and treatment; the short version; for a brief, each fact named in the treatment file with its exact copied value; why, in one sentence; each topic match, sure or unsure; the confidence number, plus sure or unsure; who decided (your correction, plain facts, the decisions model or the thinking model, with the model's name); and when.
32. **A correction fixes one conversation; learning more is a block file (owner, 2026-11-30).** The correction itself stays in the core. Aplos then offers "do this for all from this sender" (or this kind), and a yes writes a section, treatment or rule file, so what Aplos learned is visible, editable and undoable.
33. **When a block file changes, the record is updated in two speeds (owner, 2026-11-30).** Fixed-field matches are redone at once over all mail, with no model. Topic matches and brief facts are redone for the last two weeks, in batches under the daily cap (Part 4 item 4), so a new topic section fills straight away without paying for years of mail.

The jobs that can start now are in [next/README.md](next/README.md).

## Part 4: the agent

> **What this means:** one agent in the sidebar that both answers questions and changes the app, powered by whatever the user already has.

1. **The sidebar agent answers and customises.** "Make a section for my kid's soccer" works for anyone. Someone with a coding agent can ask it to redo a panel.
2. **Two ways to power it:** your own Claude Code or Codex, using your subscription, or Aplos's built-in agent with your API key.
3. **Any feature can run on a subscription, a key or a local model**, including the decider and the short versions. The model picker in Settings gains "My Claude Code" and "My Codex".
4. **For background work:** requests are batched, there is a daily cap you can see, and tools are always off.
5. **Voice** still needs a key, because neither program does speech-to-text.

## Part 5: the first release

> **What this means:** 0.1 goes to a small invite list on Gmail and Mac, for free, so we learn whether the defaults fit people who are not the owner.

1. **Who it is for (owner, 2026-11-30).** The owner plus about 10 to 20 invited people, Gmail on Mac only. There is no public download yet.
2. **How we learn whether sorting works for them (owner, 2026-11-30).** An opt-in "share my numbers" setting sends counts only: corrections per job and how often "see full email" was pressed. Never text, addresses or subjects, and you can see exactly what is sent. It is the app's first network call to us. The site today promises "no telemetry" (the `no-telemetry` claim in `apps/web/claims.json` and the Privacy page), so that promise must be rewritten before this ships, and the setting stays off until you turn it on.
3. **AI with no key (owner, 2026-11-30).** Onboarding asks for your own key, with a free Groq key as the easy path, or "skip, sort without AI". Aplos runs no AI server and pays for no AI.
4. **Money (owner, 2026-11-30).** Free during the invite release. Pricing is decided once sorting meets its targets on other people's mail.
5. **What is in it (owner, 2026-11-30).** The default version, plus the sidebar agent writing settings blocks. Coding agents and custom panels come later, in the order Part 3 already sets.

## Part 6: architecture and provider choices confirmed (owner, 2026-12-11)

1. **Stay on Aplos's stack for `0.1`.** Keep Electron + React + TypeScript + SQLite/FTS5 + the sandboxed panel frame rather than switching to a Rust/Rune base. Revisit a native rewrite only after `0.1` proves sorting and blocks with real users, and only if Electron's footprint becomes a real blocker and a mature native UI substrate exists.
2. **Engine and quality hardening folded into `0.1` / post-`0.1` (ideas adopted independently, never copied code):**
   - **Deterministic structured-fact extraction before AI** for shipping, travel, bills and sign-in codes, feeding exact-fact briefs and reducing model calls on the 980-email set.
   - **Single-chokepoint, deny-by-default scope gate** for panels and agents (unlisted methods default to denied; counts stripped where mail is excluded; draft/undo actions restricted to the caller's own work).
   - **Previous-revision SQLite migration check in CI** (run the previous revision on a fixture DB, then migrate with the PR's code).
   - **Bounded eligible local body cache hardening** on top of the existing `packages/engine/src/store/retention.ts` age + size-cap (`last_read_at`) eviction (hysteresis watermark tuning and verification so evictable mailbox bodies stay predictably within cap; drafts, local-only mail and not-yet-indexed bodies remain exempt; keep `apps/web/claims.json` `retention-default` aligned if defaults change).
   - **Agent-verifiable UI tooling** (accessibility/element tree dump, scripted key replay, per-frame JSON timing log) and Paper-compatible density, text-zoom, Increase Contrast, single-notice toast and rule-preview polish.
3. **Providers after `0.1`.** `0.1` remains Gmail-on-Mac only. After `0.1`, port Aplos's own preserved adapters from `legacy-final` (`plans/next/legacy-providers.md`) behind the provider conformance bar after fixing the 37 Gmail-leak files (`plans/next/provider-leaks.md`):
   - **Outlook / Microsoft 365:** Microsoft Graph (mail + calendar + delta sync), not Outlook-over-IMAP.
   - **Fastmail:** native JMAP.
   - **iCloud, Yahoo & generic hosts:** `imapflow`/SMTP + CalDAV, adding RFC 6186 SRV discovery (`_imaps._tcp`, `_submission._tcp`), observed `Sent`-filing detection, IDLE/CONDSTORE/QRESYNC catch-up, and `COPYUID` move handling.
   - **Proton Mail Bridge:** local loopback IMAP/SMTP preset on top of generic IMAP (mail only; Proton Mail Bridge does not provide CalDAV).

## Things I assumed without a clear yes

Nothing right now. The last three (the shape names, unsure mail shown in full, confidence checked before we rely on it) were confirmed on 2026-11-28.

## Still open

Nothing right now. Onboarding, the Powermove difference and the confidence rate were decided on 2026-11-29; architecture and provider choices were confirmed on 2026-12-11.

## Checked before building

- **Claude Code and Codex terms (Job 5):** checked on 2026-11-30 in [next/05-terms-check.md](next/05-terms-check.md). Codex is allowed via Sign in with ChatGPT + `codex app-server`; Claude is allowed only by running the user's own installed `claude` binary unmodified. Recheck before Job 5 starts after `0.1`.
