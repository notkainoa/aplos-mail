# How blocks work

Plain version. Everything here is already decided unless it is marked **Choice**. Each choice has options and a suggestion. Tell me what looks off and which options you want.

## 1. The big picture

Aplos is a **core** plus **blocks**.

- **The core** never changes from outside. It holds your accounts and mail, syncs, sends, keeps the record for each email (job, section, treatment, short version, why, topic matches) and your corrections. It also renders email bodies in a safe frame, enforces permissions and handles undo.
- **Blocks** are everything you see and tune. Our own Home is built only from blocks anyone could write, which proves the blocks are enough.

There are six kinds of block, in two groups:

| Group | Kinds | What it is | Who can make one |
|---|---|---|---|
| Settings | section, treatment, rule, theme, keys | A small text file that describes something. It runs no code. | Anyone, by asking the sidebar agent |
| Code | panel | A small web page that runs walled off from your mail | Someone with a coding agent (Claude Code, Codex) |

The **decider** fills in each email's record. It's a swappable engine block, not one of these six.

## 2. Where blocks live

Each block is one file in Aplos's data folder. Aplos keeps every earlier version, so any change can be undone.

**Choice 1: file format.**
- **A. JSON, with a published schema** (suggested). Agents write it reliably, editors check it against the schema as you type, and Node reads it with no extra library. It can't hold comments, but people rarely hand-edit, since they ask the agent.
- **B. YAML.** It's nicer to read and can hold comments. But it has known traps (`no` turns into false, indentation errors), and it needs a parser.
- **C. TOML.** It's readable, holds comments and has fewer traps than YAML. Agents write it less often, and it's clumsy for lists of objects.

**Choice 2: folder layout.**
- **A. One folder per kind** (suggested): `sections/`, `treatments/`, `rules/`, `themes/`, `keys/`, `panels/`. You can see at a glance what you have, and the file's folder says what it is.
- **B. One flat folder, with a `kind` field in each file.** Fewer folders, but harder to scan.

**Choice 3: our default blocks.**
- **A. They ship read-only inside the app. A file of yours with the same name replaces ours** (suggested). Updates still reach the defaults you never touched. "Reset to default" just deletes your copy.
- **B. They're copied into your data folder on first run.** Everything sits in one place. But fixes to our defaults never reach you once they're copied.

**Choice 4: how old versions are kept.**
- **A. A hidden `.history/` folder with a timestamped copy of each change** (suggested). It's simple and needs nothing installed. Undo means copying the old file back.
- **B. A git repository in the data folder.** Coding agents already know git, and diffs come free. But it needs git (or a git library), and it's more than most people will ever need.

## 3. The shared picker: "which mail"

Sections, treatments and rules all choose mail the same way:

- **Fixed fields:** job, kind, sender, account, label, date, and whether you have written to them.
- **An optional topic** in plain words, such as "my kid's soccer team". The decider checks topics in the same model call that fills in the record, so a topic costs no extra requests. With AI off, a topic block falls back to its fixed fields. Unsure topic matches show in "check my work".

## 4. Each settings block, with an example

Examples use Choice 1 A (JSON). All addresses are made up.

**Section:** a place mail appears.
```json
{ "name": "Soccer", "match": { "topic": "my kid's soccer team", "sender": ["coach@club.example"] } }
```
Our own Needs you is `{ "name": "Needs you", "match": { "job": "ask" } }`.

**Treatment:** how much of some mail you see. The shapes are line, brief, full and not shown. For a brief, you list the facts. The decider copies them exactly, and if one is missing the email isn't shortened.
```json
{ "match": { "kind": "shipping" }, "shape": "brief", "facts": ["arrival date", "carrier", "tracking number"] }
```

**Rule:** when mail like this arrives, do this. Only undoable actions are allowed: archive, label, mark read, snooze, pin and notify. A rule can never send, forward or delete.
```json
{ "match": { "sender": ["deals@shop.example"] }, "do": ["archive"] }
```

**Theme:** only Paper's named colour tokens, for light and night. Contrast is checked on load (4.5:1 for text, 3:1 for everything else).
```json
{ "light": { "--accent": "#2b5fd9" }, "night": { "--accent": "#8fb0ff" } }
```

**Keys:** command to key, per context. One key runs one command, and Esc and ⌘K always stay bound.
```json
{ "Lists": { "done": "E", "later": "L" } }
```

Any broken file (bad format, failed contrast, a key used twice) is skipped and named in Settings. Home never breaks because of it.

**Choice 5: the order of sections on Home.**
- **A. One `home` file listing section names in order** (suggested). All the ordering lives in one place, so two sections can never tie. It also answers Choice 6 cleanly.
- **B. An `order` number inside each section file.** Each file is self-contained, but ties and gaps happen, and reordering touches many files.

**Choice 6: an email that matches two sections.** We already decided one conversation never shows in two sections.
- **A. The first matching section in Home's order wins** (suggested). It's predictable, and you control it by reordering.
- **B. The most specific section wins** (more fields, or a topic). It feels smart, but "most specific" is hard to explain and to test.

**Choice 7: two treatments that match the same mail.**
- **A. Yours beat ours. Between two of yours, the one that shows more wins** (full beats brief beats line beats not shown) (suggested). Mistakes land on the visible side, as elsewhere in the plan.
- **B. The newest file wins.** It's simple, but editing an old file quietly changes which one wins.

**Choice 8: two rules that match the same mail.**
- **A. All matching rules run. If their actions clash (archive and pin), the clashing pair is skipped and named in Settings** (suggested). Rules stay simple, and clashes stay visible.
- **B. All run, in file-name order, and the last one wins.** It never stops, but the result depends on file names.

## 5. Panels (the only code)

A panel is a small web page: its own HTML and JavaScript, run walled off from your mail. It sees mail only through the core's API, and only what it was allowed when you added it:

- **Which mail:** all of it, or only named sections.
- **How much:** the record only, or the full text too.

Our Home asks for all mail, record only. Email bodies always render in the core's safe frame, never inside a panel. Actions follow the one permission rule: undoable just happens, anything else asks first. Before any panel is built, a speed experiment checks that the wall keeps DESIGN.md's key budgets (8 ms to state, 16.7 ms to paint, p95).

A panel is a folder with a manifest plus its files:
```json
{ "name": "Soccer board", "wants": { "mail": ["Soccer"], "detail": "record" }, "commands": ["soccer.next-game"] }
```

**Choice 9: how a panel looks like Aplos.**
- **A. Aplos gives panels a small Paper kit (rows, lists, buttons, key hints) and the theme's tokens. Any framework is allowed, but the kit is the easy path** (suggested). Custom panels still look native.
- **B. Panels get only the colour tokens and build everything themselves.** There's less for us to build. But panels drift from Paper, and Part 3 item 4 says blocks carry the Paper look.

## 6. How agents write blocks

There are two kinds of agent, and both write the same files.

- **The sidebar agent** (anyone): you say "make a section for my kid's soccer". It writes `sections/soccer.json`, and the Home file if the order changes. It writes settings only, never panels.
- **Your own coding agent** (Claude Code or Codex, pointed at the data folder): it can write any block, including panels. It edits files like any other files.

What happens when a file changes, whoever changed it:
1. Aplos notices the change and checks the file.
2. If the file is broken, Aplos skips it and names it in Settings.
3. If it's fine, Aplos applies it and shows one plain line with Undo, such as "New section Soccer. Undo". Settings changes are undoable, so they just happen and never ask.
4. A panel that wants more access than before asks you first. That access is granted in the core, never in the file.

Opening a block someone sent you shows a plain-words preview first ("Archives mail from shop.example"), and Aplos adds it only if you say yes.

**Choice 10: what the sidebar agent may write.**
- **A. Settings only. For panels it says "ask your coding agent", or builds them only if you power it with Claude Code or Codex** (suggested). Settings are safe by design, and panels are code.
- **B. Settings and panels, for everyone.** It's more powerful. But it runs a model writing code into your mail app for people who can't review it.

## 7. How the decider uses blocks

With each batch of new mail, the decider gets the record fields to fill in, plus every section topic and every brief's fact list. In one call per email it fills in the record, the topic matches and the brief facts. Then the core applies sections (Choice 6), treatments (Choice 7) and rules (Choice 8). The order is: your corrections first, then plain facts, then the decisions model, then the thinking model for unsure mail.

## Your answers

Reply in any form, such as "1A, 2A, 3B, ...", plus anything that looks off. I'll record what you confirm.
