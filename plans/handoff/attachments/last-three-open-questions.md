# The last three open questions

These are the three questions still open in RETHINK.md. Each one has choices marked **Choice**, with options and a suggestion. Reply like "O1A, O2A, P1A, C1B…", plus anything that looks off.

## 1. Onboarding

**What's already decided:** onboarding learns from your real mailbox. It shows real examples of your highest-volume kinds and asks what you want done with them, with good defaults for the rest. It also asks about promos; until you answer, promos sit in Everything else.

**How it would go (with the suggested options):**
1. You add your Gmail account. The first sync starts, and Aplos sorts your newest two weeks first.
2. Aplos shows your highest-volume kind, such as "Shipping from shop.example, 14 this week". It uses a real example, with our default already picked ("Updates, as a brief"). One key accepts, and another lets you change it.
3. Then the next kind, and so on, 5 kinds in all. "More" keeps going if you want.
4. One promos question: show them or keep them hidden?
5. Home opens. Everything else is learned from your corrections.

**Choice O1: the overall shape.**
- **A. Real examples only, then the promos question** (suggested). It takes about a minute and matches what's already decided. It can't ask which people matter to you, but your replies and corrections teach that fast.
- **B. A short questionnaire first** (who matters, what you want in full, which newsletters you read), then the examples. It's more tailored, but slower, and most of it repeats what corrections teach anyway.
- **C. No questions.** It's the fastest start, but it drops the promos question, and the first week may feel wrong.

**Choice O2: how many kinds it shows.**
- **A. 5, with "More" to keep going** (suggested). It's short for most people, and you can go further if you like.
- **B. A fixed 8.** It covers more, but it's slower, and kinds 6 to 8 are often small.

**Choice O3: when it runs.**
- **A. During the first sync, using your newest two weeks sorted first** (suggested). You don't wait for the full sync. The cost: the examples come from two weeks only.
- **B. After the full sync.** The examples are better, but a large mailbox can mean minutes of waiting.

**Choice O4: can you skip it?**
- **A. Yes. Esc skips, defaults apply, and promos stay hidden; you can rerun it from Settings** (suggested).
- **B. No.** Every user answers it, but forcing it feels like a sign-up wall.

## 2. How Aplos differs from Powermove

**What Powermove is**, from both reviewers' research (I haven't checked it myself): a free, open-source Mac video editor (trypowermove.com). It's built as a tiny core where everything else is an extension, including its own panels, and a connected coding agent (Claude Code, Codex or its own) builds new extensions. Aplos already copies that shape: a core plus blocks, our own screens built from public blocks, and agents writing blocks.

**Where Aplos already differs** (all decided): most blocks are settings files that run no code; every panel is walled off from your mail; anything you can't undo asks first; and the default version, with good sorting, is the product.

**Choice P1: the pitch.**
- **A. "An email app that sorts your mail well, which you can also reshape."** The default version is the product, and customising is the extra (suggested). It fits Part 2, which says most people will never customise. Our website and onboarding lead with sorting, not blocks.
- **B. "The email app you build yourself", like Powermove's pitch.** It's distinctive for developers. But most people never customise, and it puts the block system ahead of the sorting, which is what has to be good first.

If you pick A, I'll add one short "How we differ from Powermove" paragraph to RETHINK Part 3 and remove the question from "Still open".

## 3. The confidence rate

**What's already decided:** the line is set so that wrongly hidden mail stays at or below a set rate on Job 2's test set, and it's set again whenever the model changes. What's left: the rate, what counts as wrongly hidden, and how big the test set must be to measure it.

**A useful fact:** to show a rate is at most 1 in N with 95% certainty, you need about 3 × N emails on the hidden side with zero mistakes. So 1 in 100 needs about 300, 1 in 200 needs about 600, and 1 in 1000 needs about 3000. Job 2's set has 240 emails in total today.

**Choice C1: the rate.**
- **A. 1 in 200** (suggested). For someone getting 30 hidden emails a day, that's about one real email hidden per week, and "check my work" catches most of those early on. It needs about 600 hidden-side test emails.
- **B. 1 in 100.** It's easier to reach and needs about 300 test emails. But it means about two real emails hidden a week, which is enough to lose trust.
- **C. 1 in 1000.** It's very safe, but it needs about 3000 test emails, and the line would hide much less, so Everything else does less.

**Choice C2: what counts as wrongly hidden.**
- **A. Any email whose real job is "asks you", "affects you" or "new person" that ends up not shown** (suggested). Those are the jobs that matter if you miss them. A newsletter landing in Everything else is a smaller mistake and is counted separately.
- **B. Any email that ends up in the wrong place.** It's stricter, but it mixes a missed ask with a misplaced newsletter, which aren't equally bad.

**Choice C3: where the 600 test emails come from.**
- **A. Grow Job 2's made-up set to about 600 hidden-side emails before launch. After launch, your own corrections set the line again, kept on your Mac and never committed** (suggested). The public repo never holds real mail, and real use corrects the line over time.
- **B. Made-up emails only, forever.** It's simple, but made-up mail drifts from real mail.

If you pick C1 A, Job 2's brief changes, and its test set grows from 240 to about 840 (240 plus about 600 hidden-side).
