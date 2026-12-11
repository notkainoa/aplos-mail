# How Aplos sorts your mail

Plain-English version of the plan (`plans/RETHINK.md` Parts 1–3) plus what's built today.

## 1. The big idea: two questions per conversation

Aplos treats each **conversation** as one item. Its **newest email** decides where it goes. For every conversation, Aplos answers two separate questions:

```
            ┌──────────────────────────────┐
            │   A conversation arrives     │
            └──────────────┬───────────────┘
                           │
          ┌────────────────┴────────────────┐
          ▼                                 ▼
   WHERE does it go?                 HOW MUCH do you see?
   (a section)                       (a shape)
   Needs you, Updates,               full · brief · line · not shown
   New people, Newsletters...
```

They're separate on purpose. An important email can still be one line ("Your flight is confirmed"). A low-urgency one can still be shown in full (a newsletter you like).

## 2. Step one: what *job* is this email doing?

Everything starts from the email's **job**, not from who sent it. There are six jobs, and each has a default home and shape:

| Job | Example | Goes to | You see |
|---|---|---|---|
| **Asks you for something** | "Can you sign this by Friday?" | Needs you | The ask, shortened, with its button |
| **Tells you something that affects you** | "Your package was delivered" | Updates | A line or a brief |
| **Something you chose to read** | A newsletter | Newsletters (sidebar) | Full |
| **Someone new, writing to you personally** | A real cold email | New people | Full |
| **A record** | A receipt, a statement | Receipts and records | Not shown, but searchable |
| **Wants something you never asked for** | Promos, mass outreach, app pings | Everything else | Not shown (a small count) |

So a friend's "FYI, I landed" is an **update** (one line), and your boss's "approve this?" is an **ask**, even though both come from people.

## 3. How Aplos figures out the job: four steps, cheapest first

```
 ① Your corrections ──── you told us before? ──────────────▶ done (always wins)
         │ no
         ▼
 ② Plain facts ───────── clear from headers alone? ───────▶ done (free, no AI)
         │ not clear       (bulk-mail headers, "noreply@",
         ▼                  have you written to them, Gmail's
                            Promotions tab, a tracking number...)
 ③ Decisions model ───── a fast, cheap AI call ─── sure? ──▶ done
         │ unsure
         ▼
 ④ Thinking model ────── a slower, smarter AI call ─ sure? ─▶ done
         │ still unsure
         ▼
   Shown in FULL and kept VISIBLE (never hidden by a guess)
```

Two more points:

- **Machine mail is decided per *kind*.** One shop's shipping notices look the same every time, so once Aplos knows "Shop X shipping = update, brief", it applies that to all of them.
- **Mail from people is decided per *email*.** What a person wrote matters more than who they are.

**Cold email vs mass outreach** (a hard case):
1. Bulk headers, or a known outreach or marketing sending tool: mass outreach, decided with no AI.
2. A tracking pixel alone is only a hint, because real people use trackers too.
3. For everything else, the AI asks: "Did one person write this to *you*, about something specific to you?"
4. If it's unsure, the email goes to **New people**, so it stays visible.

**With AI off**, step ① and step ② still run. Anything from a person goes to Needs you in full.

## 4. The shape: how much you see

```
 full   ███████████████████  the whole email
 brief  ████                 the few facts that matter + one button
 line   █                    one sentence; reading it = done
 hidden                      not on Home; still findable
```

**Briefs copy facts exactly.** A brief is defined by the list of facts it must show. The first three:

| Brief | Facts it must show |
|---|---|
| Shipping | arrival date, carrier, tracking number |
| Flights and travel | date, time, flight or booking number, place |
| Bills due | amount, due date, who to pay |

If a fact can't be found, the email **isn't shortened**. Sign-in codes are a line: the code is the one fact.

**Safety rules:**
- A short email from a person is never shortened.
- When you reply, their real words are in front of you.
- "See full email" is always one press away.

## 5. What Aplos writes down: the record

Every conversation gets one **record**. Everything else (Home, panels, search) reads from it:

```
 Conversation: "Your order has shipped"   (Shop X)
 ├─ job:        update
 ├─ kind:       Shop X shipping
 ├─ section:    Updates
 ├─ shape:      brief
 ├─ facts:      arrival date = Thu Dec 4 · carrier = UPS · tracking = 1Z999...
 ├─ short:      "Arrives Thursday via UPS."
 ├─ why:        "A shipping notice from a shop you've ordered from."
 ├─ topics:     none
 ├─ confidence: 0.97 → sure
 ├─ decided by: decisions model (model name)
 └─ seen up to: the last email you looked at, so the short version covers only what's new
```

## 6. Then your blocks shape the result

The job gives a *default* place and shape. The settings blocks can change it:

```
 record (job, kind, sender...) 
        │
        ├──▶ SECTIONS   which section? Checked in your `home` order; the first match wins.
        │               e.g. "Soccer: topic 'my kid's soccer team'" placed above Needs you
        │
        ├──▶ TREATMENTS which shape? Yours beat ours; if two clash, the more visible one wins.
        │
        └──▶ RULES      do anything? Only undoable actions (archive, label, pin...).
                        All matching rules run; two that clash are both skipped.
```

**Topics** are plain words like "my kid's soccer team". The AI checks every email against every topic **in the same call**, so a topic costs nothing extra. It also catches senders the section has never seen.

## 7. Not hiding things by mistake

Hiding a real email is the worst mistake. The guards:

- **The hiding line is set by a target, not by gut feel.** Only mail the decider is confident about goes to Everything else. The bar is placed so that at most **1 in 200** hidden emails should really have been shown, measured on our test set, and placed again whenever the model changes.
- **"Check my work"** shows the few emails it was least sure about, during the first weeks.
- **No worse:** a change to the sorter, the models or our default blocks can't ship if it makes *any* kind of misplaced mail more common on the test set.

## 8. Learning from you

```
 You press "see full email" on Shop X 3 times
        └─▶ Aplos asks once: "Always show these in full?"   (never changes silently)

 You correct one conversation ("this is an ask")
        └─▶ fixes that one at once
        └─▶ offers: "Do this for all from this sender?"
                 └─ yes ─▶ writes a section, treatment or rule file you can see, edit and undo
```

## 9. Where it stands today

| Piece | State |
|---|---|
| Test set of made-up emails | **Done:** 980 emails, 600 of them on the hidden side |
| No-AI sorter (steps ① and ②) | **Built** |
| Record saved per conversation | **Built** |
| AI sorter (steps ③ and ④), exact-fact briefs, topic checks | **Being built now** |
| Sections, treatments and rules as files | **Being built now** |

The no-AI sorter's current scores:

| | Right |
|---|---|
| Original 240 emails | 135 (56%) |
| Full 980 emails | 429 (44%) |
| Answers it was *sure* about | 297 of 381 (78%) |
| Real mail wrongly hidden | **0** |

So without AI it's **safe but noisy**. It never hides real mail, but it leaves most junk visible: only 187 of the 600 should-be-hidden emails get hidden. Closing that gap is the AI sorter's job.

## 10. Experiments we could run later (ideas, not decided)

1. **Cheapest model that's good enough:** run each Groq model pair on the 980 emails and compare accuracy, cost and speed.
2. **How much plain facts can do alone:** improve step ② (e.g. structured facts before AI, as Crypt does) and measure how many AI calls it saves.
3. **Per-kind memory:** after the first email of a kind is sorted, how often does reusing that answer for later ones go wrong?
4. **Your real mailbox, privately:** run the sorter on your own mail on your Mac and count corrections per job for a week. Nothing leaves your Mac.
5. **Brief accuracy:** on shipping, flight and bill emails, how often is a copied fact wrong or missing?
