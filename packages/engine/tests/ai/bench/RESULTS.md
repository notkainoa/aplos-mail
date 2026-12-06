# Results, 2026-12-06

One run of each method on the 50 emails, on a free Groq key, batches of 4. Zero failed calls in every run. The desktop app sends `reasoning_effort: low` to both GPT-OSS models, so `pipeline-20blow-120blow` is the decider as shipped.

| Method | Job right | Job right or fair | Right section | Wrongly hidden | Hidden of 14 | Tokens | Time |
| :-- | --: | --: | --: | --: | --: | --: | --: |
| `rules` (no AI) | 20 | 25 | 15 | 0 | 0 | 0 | 0s |
| `pipeline-20blow-120blow` (as the app runs it) | 27 | 34 | 24 | 0 | 1 | 18,969 | 69s |
| `pipeline-20b-120b` (default effort) | 30 | 37 | 27 | 0 | 3 | 31,709 | 254s |
| `pipeline-20blow-120b` | 27 | 32 | 24 | 0 | 0 | 19,594 | 140s |
| `pipeline-qwen-120b` | **35** | **40** | 32 | 1 | 6 | 25,742 | 570s |
| `pipeline-20b` | 29 | 34 | 26 | 0 | 3 | 29,044 | 156s |
| `pipeline-qwen` | **35** | 39 | **33** | 1 | **7** | 21,049 | 434s |
| `pipeline-120b` | 33 | 39 | 28 | 1 | 5 | 26,947 | 136s |
| `model-20b` | 23 | 31 | 23 | 2 | 4 | 31,809 | 188s |
| `model-qwen` | 25 | 28 | 25 | 0 | 3 | 22,920 | 469s |
| `model-120b` | 28 | 35 | 28 | 1 | 6 | 29,130 | 141s |

`model-qwen` got no usable answer for 17 of the 50 emails, so its row undercounts Qwen.

## Wrongly hidden

| Email | Grade | Hidden by | As |
| :-- | :-- | :-- | :-- |
| lw-08, a colleague asks to meet about a wording change | ask | `model-20b` | other |
| lw-18, a friend recommends a thermometer and names a paid add-on | update (other is fair) | `model-20b`, `model-qwen` | other |
| lw-23, a tool library cancels the reader's ladder reservation | update (record is fair) | `pipeline-120b` | record |
| lw-25, a product recall sent in bulk | update | `pipeline-qwen-120b` | other |
| lw-27, a mapping group's update about a blocked footpath | update | `pipeline-qwen` | other |

## What it shows

- **The thinking model almost never runs.** The decisions model said "sure" with confidence 0.9 or more on nearly every email, its mistakes included, so `pipeline-20b-120b` sent only 2 of 50 emails to 120B, and the app's low-effort setup sent none. Stated confidence is not a usable sure/unsure line yet.
- **A non-reasoning model did best.** Qwen 3.8 27B with reasoning off got the most jobs right (35 against 27 for the decider as shipped) and hid the most mail that should be hidden, but it also hid one real email (the recall).
- **Low reasoning effort made GPT-OSS worse.** The shipped low-effort pair hid 1 of 14; default effort hid 3.
- **The plain facts help the models.** Each model alone did worse than the same model after the plain facts, mostly on new people: the known-sender fact settles them.
- **Shared mistakes:** shop mail that ends "reply to this email" is read as an ask; receipts with an upsell become asks; a first-time person with a question becomes an ask; a friend's chatty note becomes reading or a new person.

## Limits

50 made-up emails, one run each, graded by one person, with senders and headers written by hand. Only 14 are on the hidden side, so none of this measures the 1-in-200 line. It is enough to compare methods roughly, not to pick models.
