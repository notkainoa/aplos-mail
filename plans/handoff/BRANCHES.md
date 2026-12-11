# Remote branch preservation inventory

Generated 2026-12-11 before pushing the handoff archive branch itself. Counts are `behind/ahead`: commits in the base missing from the branch, then commits in the branch missing from the base. Every branch listed here already existed on GitHub; this file is a map, not a recommendation to revive every lane.

- Remote refs inventoried: 203 (excluding `origin/HEAD`; including `main`, `next` and `revamp` in the count).
- Branches with unmerged commits on their relevant base: 170. `next-*` lanes are measured against `next`; dependabot and legacy lanes against `revamp`.
- Active rethink/`next` lanes with unmerged commits: 16.
- Dependabot lanes with unmerged commits: 8.
- Legacy or experimental lanes with unmerged commits: 146. Most are old `rv/` work, often paused or superseded; do not assume they are current merely because they are ahead.

## Active rethink lanes

| Branch | Head | Last commit date | Behind/ahead of `next` | Behind/ahead of `revamp` | Open PR | Last commit |
|---|---:|---:|---:|---:|---|---|
| `next-6-s1f-home-core` | `c72946ec` | 2026-12-11 | 0/4 | 0/161 | [#702](https://github.com/notkainoa/aplos-mail/pull/702) UNSTABLE | eng-ai: Needs you pages read dated conversations from a due index and the undated rest in Home order, never sorting the whole section (S1f) |
| `next-6-s3e-contract` | `b2606cf9` | 2026-12-07 | 1/3 | 0/159 | [#703](https://github.com/notkainoa/aplos-mail/pull/703) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-6-s3e-contract |
| `next-6-s3d-home-mount` | `bf40f6e6` | 2026-12-07 | 1/1 | 0/157 | [#707](https://github.com/notkainoa/aplos-mail/pull/707) UNSTABLE | ui-home: Home's panel in the running app, on the shared api core, shipped as a default panel (S3d) |
| `next-6-s4e-reader-places` | `b5a5f0dd` | 2026-12-07 | 1/1 | 0/157 | [#706](https://github.com/notkainoa/aplos-mail/pull/706) UNSTABLE | ui-shell: conversation panels (the reader) open only from a conversation, not the sidebar or a bare palette command (S4e) |
| `next-ai-b9b-learn-signals` | `fe3e4867` | 2026-12-07 | 1/1 | 0/157 | [#704](https://github.com/notkainoa/aplos-mail/pull/704) UNSTABLE | eng-ai, ui-reader: See full email and Done on unread mail tell Record/learn, best effort (B9b) |
| `next-6-s2f-theme-on-screen` | `7c1bb857` | 2026-12-07 | 3/12 | 0/166 | — | ui-shell: the theme start lives in data/, and the E2E keeps a picture of each state |
| `next-6-s9-sidebar-v1` | `9b8b4525` | 2026-12-07 | 3/9 | 0/163 | [#693](https://github.com/notkainoa/aplos-mail/pull/693) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-6-s9-sidebar-v1 |
| `next-blocks-b8-rule-actions` | `6c695658` | 2026-12-07 | 3/8 | 0/162 | [#695](https://github.com/notkainoa/aplos-mail/pull/695) CLEAN | Merge remote-tracking branch 'origin/next' into next-blocks-b8-rule-actions |
| `next-6-s5d-sort-model-outside-undo` | `71eac29a` | 2026-12-07 | 3/5 | 0/159 | [#697](https://github.com/notkainoa/aplos-mail/pull/697) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-6-s5d-sort-model-outside-undo |
| `next-ai-s7f-kind-guard` | `4c440905` | 2026-12-07 | 3/5 | 0/159 | [#701](https://github.com/notkainoa/aplos-mail/pull/701) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-ai-s7f-kind-guard |
| `next-ci-2-watch-flake` | `df450d7e` | 2026-12-07 | 3/4 | 0/158 | [#700](https://github.com/notkainoa/aplos-mail/pull/700) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-ci-2-watch-flake |
| `next-4-j4g-header-changes-forward-files` | `766cd978` | 2026-12-07 | 3/1 | 0/155 | [#705](https://github.com/notkainoa/aplos-mail/pull/705) CLEAN | eng-ai: a header-only change names its conversation in Record/changed (J4g) |
| `next-6-j4f-record-push` | `a81d74c5` | 2026-12-07 | 4/6 | 0/159 | [#687](https://github.com/notkainoa/aplos-mail/pull/687) UNSTABLE | Merge remote-tracking branch 'origin/next' into next-6-j4f-record-push |
| `next-6-s6f-permissions` | `8aed1d61` | 2026-12-07 | 7/3 | 0/153 | [#699](https://github.com/notkainoa/aplos-mail/pull/699) UNSTABLE | S6f review: open at login also shows in Settings → General; each Allow… names its row for screen readers |
| `next-6-s8c-open-block-file` | `6378d6f1` | 2026-12-07 | 8/18 | 0/167 | [#698](https://github.com/notkainoa/aplos-mail/pull/698) UNSTABLE | ui-shell: wait for any open sheet to close before flushing queued block previews |
| `next-ai-sorting-bench` | `c1e09a8e` | 2026-12-06 | 39/3 | 0/121 | [#661](https://github.com/notkainoa/aplos-mail/pull/661) UNSTABLE | eng-ai: bench the decider at the app's low reasoning effort |

## Dependabot lanes

| Branch | Head | Last commit date | Behind/ahead of `next` | Behind/ahead of `revamp` | Open PR | Last commit |
|---|---:|---:|---:|---:|---|---|
| `dependabot/github_actions/revamp/actions/checkout-7.0.1` | `112c7bf6` | 2026-11-19 | 165/1 | 8/1 | [#580](https://github.com/notkainoa/aplos-mail/pull/580) CLEAN | chore(deps): bump actions/checkout from 4.4.0 to 7.0.1 |
| `dependabot/github_actions/revamp/actions/setup-node-7.2.0` | `b12ff0c1` | 2026-12-10 | 157/1 | 0/1 | [#708](https://github.com/notkainoa/aplos-mail/pull/708) UNSTABLE | chore(deps): bump actions/setup-node from 4.4.0 to 7.2.0 |
| `dependabot/github_actions/revamp/actions/upload-artifact-7.0.2` | `a84bd6c9` | 2026-11-19 | 165/1 | 8/1 | [#579](https://github.com/notkainoa/aplos-mail/pull/579) CLEAN | chore(deps): bump actions/upload-artifact from 4.6.2 to 7.0.2 |
| `dependabot/npm_and_yarn/revamp/dotenv-18.0.10` | `48ea8a66` | 2026-11-19 | 165/1 | 8/1 | [#583](https://github.com/notkainoa/aplos-mail/pull/583) CLEAN | chore(deps): bump dotenv from 17.4.2 to 18.0.10 |
| `dependabot/npm_and_yarn/revamp/eslint/js-10.0.1` | `4ddea662` | 2026-11-19 | 165/1 | 8/1 | [#584](https://github.com/notkainoa/aplos-mail/pull/584) UNSTABLE | chore(deps-dev): bump @eslint/js from 9.39.5 to 10.0.1 |
| `dependabot/npm_and_yarn/revamp/lucide-react-1.73.0` | `3d2485a3` | 2026-11-19 | 165/1 | 8/1 | [#586](https://github.com/notkainoa/aplos-mail/pull/586) CLEAN | chore(deps): bump lucide-react from 0.468.0 to 1.73.0 |
| `dependabot/npm_and_yarn/revamp/npm-minor-patch-edc10e55b8` | `6efa1348` | 2026-12-10 | 157/1 | 0/1 | [#709](https://github.com/notkainoa/aplos-mail/pull/709) UNSTABLE | chore(deps): bump the npm-minor-patch group across 1 directory with 23 updates |
| `dependabot/npm_and_yarn/revamp/vite-8.3.8` | `ee5de3c2` | 2026-11-19 | 165/1 | 8/1 | [#585](https://github.com/notkainoa/aplos-mail/pull/585) CLEAN | chore(deps-dev): bump vite from 7.3.7 to 8.3.8 |

## Legacy and experimental lanes

| Branch | Head | Last commit date | Behind/ahead of `next` | Behind/ahead of `revamp` | Open PR | Last commit |
|---|---:|---:|---:|---:|---|---|
| `rv/ui-home/home` | `d4611cfe` | 2026-10-28 | 3200/113 | 3043/113 | — | ui-home: ErrorLine listFailed with retry, toast keycaps via keysFrom, LowBand moreSenders |
| `rv/ui-shell/shell` | `a9b07c80` | 2026-10-28 | 3200/105 | 3043/105 | — | ui-shell: adopt StatusSlot now and ErrorLine listFailed |
| `rv/ui-foundation/component-requests` | `b00415b6` | 2026-10-28 | 3200/99 | 3043/99 | — | ui-foundation: ToastAction keysFrom (display-only keycap) |
| `rv/plat-ci/design-slots` | `8d1c7817` | 2026-10-28 | 3219/97 | 3062/97 | — | Wire ui-core's design checks into npm run check and npm test |
| `rv/eng-contract/undo-wiring-test` | `9680ef9d` | 2026-11-17 | 272/95 | 115/95 | — | test(outbox): pin the Undo send wiring in createModule |
| `rv/ui-foundation/hygiene-ui` | `8d26cf0e` | 2026-10-28 | 3249/90 | 3092/90 | — | ui: set banned-phrase floors to the measured render counts |
| `rv/ui-shell/hygiene-logic` | `b806bf5f` | 2026-10-28 | 3249/87 | 3092/87 | — | Hygiene: lint-clean commands, data, motion, design lint and visual harness |
| `rv/ui-shell/phase1-integration` | `a0995c16` | 2026-10-28 | 3249/87 | 3092/87 | — | fonts.css: unquoted single-word family name (stylelint font-family-name-quotes) |
| `rv/ui-foundation/screens-req-a` | `b79b1d4c` | 2026-10-28 | 3306/75 | 3149/75 | — | ui-foundation: review fixes for screens request A |
| `rv/ui-foundation/screens-req-b` | `95d0b8f8` | 2026-10-28 | 3306/75 | 3149/75 | — | Review fixes: hold release says how it ended; citation blocks inherited title; paused offers another provider; README note |
| `rv/ui-shell/api-gaps` | `794a9cb2` | 2026-10-28 | 3306/75 | 3149/75 | — | Data layer: commands join the undo stack when issued, undo marks them undone, refusals throw OperationFailedError |
| `rv/ui-onboard/wip-review1` | `161b46cc` | 2026-10-28 | 3292/67 | 3135/67 | — | WIP ui-onboard: review-1 fixes, stopped mid-way by the Claude usage limit (not green) |
| `rv/ui-onboard/onboarding` | `abaaee96` | 2026-10-28 | 3292/66 | 3135/66 | — | ui-onboard: gallery states for demo, reconnect due, reconnecting, reconnected, permission denied |
| `rv/ui-onboard/wp-states` | `abaaee96` | 2026-10-28 | 3292/66 | 3135/66 | — | ui-onboard: gallery states for demo, reconnect due, reconnecting, reconnected, permission denied |
| `rv/ui-onboard/wp-window` | `27c7e46b` | 2026-10-28 | 3292/66 | 3135/66 | — | ui-onboard WP8.5: the onboarding window in main (policy, window factory, handoff), patch for eng-host |
| `rv/ui-onboard/wp-reconnect` | `ea500568` | 2026-10-28 | 3292/64 | 3135/64 | — | ui-onboard WP8.4 + WP8.6: reconnect flow, zero-accounts state, demo controls, Show welcome |
| `rv/ui-ask/ask` | `3d52cff4` | 2026-10-28 | 3292/61 | 3135/61 | — | ui-ask: pass revamp's ESLint gate (hook deps, complexity splits, file splits) and Prettier |
| `rv/ui-foundation/harness` | `3b075dda` | 2026-10-28 | 3306/61 | 3149/61 | — | Visual harness review fixes: SVG paint servers, keycap reveal, suggestion text, contact sheet dir |
| `rv/ui-calendar/wip-review1` | `bee5d4cb` | 2026-10-28 | 3292/60 | 3135/60 | — | WIP ui-calendar: review-1 fixes, stopped mid-way by the Claude usage limit (not green) |
| `rv/ui-settings/settings` | `cd92f1dd` | 2026-10-28 | 3292/60 | 3135/60 | — | ui-settings: pass revamp's ESLint gate (hook deps, complexity splits, file splits) and Prettier |
| `rv/ui-shell/motion` | `a17d0214` | 2026-10-28 | 3306/60 | 3149/60 | — | Motion: cursor rides the focused row through a hold, resting pointer keeps holding past the cap, ghost hides counted per node |
| `rv/ui-calendar/calendar` | `e99d324a` | 2026-10-28 | 3292/59 | 3135/59 | — | ui-calendar: pending test list to code (10 new tests, 24 covered, 24 waiting, 1 skipped) |
| `rv/ui-onboard/wp-firstsync` | `b8d423dd` | 2026-10-28 | 3292/59 | 3135/59 | — | ui-onboard WP8.3: first-sync screen and the Try-the-keys drill |
| `rv/ui-onboard/wp-steps` | `df253ede` | 2026-10-28 | 3292/59 | 3135/59 | — | ui-onboard WP8.2: onboarding window, steps, connect flow, preview gallery and capture script |
| `rv/ui-shell/data-layer` | `00e96ccc` | 2026-10-28 | 3306/58 | 3149/58 | — | Data layer review fixes: refusal retry, swept windows, stale watches, undo restores, settings, operation rows, topic subscriptions |
| `rv/ui-shell/contract-swap` | `1da54969` | 2026-10-27 | 3306/56 | 3149/56 | — | F9 freeze fixes: ProviderId matches the contract (opencode-go, FR-1); recurring events, EventScope and ScopeChooser (FR-21) |
| `rv/eng-features/ai-jobs` | `1bb9c271` | 2026-11-10 | 938/49 | 781/49 | — | STATUS: eng-features PARKED on #404/#405 integrator review |
| `rv/prov-gmail-write/draft-supersedes` | `e57f9d56` | 2026-10-31 | 2568/35 | 2411/35 | — | Merge origin/rv/eng-contract/draft-port-gaps (#153, 1077b6f) into rv/prov-gmail-write/draft-supersedes |
| `rv/plat-ci/hillclimb-followups` | `8a39796a` | 2026-10-29 | 2837/30 | 2680/30 | — | hillclimb-run signal tests: check the gate's own pids, not a pgrep pattern |
| `rv/thread/providers` | `83143e83` | 2026-10-31 | 2492/26 | 2335/26 | — | providers: handoff note for the List-Unsubscribe authenticated fact |
| `rv/ui-foundation/scorers` | `9d6e301f` | 2026-10-30 | 2912/24 | 2755/24 | — | ui-foundation: scorer review fixes (open failures score 0, no silent sample shrinking, signal cleanup, shared mockup shot, call budget, cache validation) |
| `rv/thread/ui-core` | `4cc04c0e` | 2026-11-05 | 1944/21 | 1787/21 | — | Merge remote-tracking branch 'origin/rv/thread/ui-core' into rv/thread/ui-core-2 |
| `rv/ui-foundation/tokens-followups` | `76bc0891` | 2026-10-27 | 3410/21 | 3253/21 | — | F9 tokens follow-ups: review fixes for tabular figures, selection, wrapping and the skill check |
| `rv/thread/ui-core-2-f3b-full` | `5975b74d` | 2026-11-04 | 2302/20 | 2145/20 | — | ui-home: . opens the bulk More menu in lists and on Home |
| `rv/ui-calendar/held-writes` | `425af75b` | 2026-11-11 | 818/20 | 661/20 | — | Merge remote-tracking branch 'origin/revamp' into rv/ui-calendar/held-writes |
| `rv/ui-foundation/c-buttons-controls` | `9d91adf9` | 2026-10-27 | 3410/20 | 3253/20 | — | UI foundation: fix buttons-controls review findings |
| `rv/ui-foundation/c-calendar-settings-onboarding` | `95b51aa2` | 2026-10-27 | 3410/20 | 3253/20 | — | F9: fix review findings in calendar, settings and onboarding |
| `rv/ui-foundation/c-compose-ask` | `7d2c0591` | 2026-10-27 | 3410/20 | 3253/20 | — | F9 compose and ask: fix review findings |
| `rv/ui-foundation/c-list-reader` | `e577b99f` | 2026-10-27 | 3410/20 | 3253/20 | — | F9 list/reader: review fixes (focus, LowSheet focus, Retry reach, hints, RTL, overlay, dates) |
| `rv/ui-foundation/c-surfaces-status` | `16a79a8d` | 2026-10-27 | 3410/20 | 3253/20 | — | F9 surfaces/status: fix review findings |
| `rv/ui-foundation/f9-gaps` | `9d2e59d4` | 2026-10-27 | 3410/20 | 3253/20 | — | F9 gaps: align with F1 and fix the review findings |
| `rv/prov-gov/lease` | `aa84f460` | 2026-10-29 | 2994/18 | 2837/18 | — | Merge remote-tracking branch 'origin/revamp' into rv/prov-gov/lease |
| `rv/prov-gov/wip-pause-1028` | `8f7f7a13` | 2026-10-28 | 3286/16 | 3129/16 | — | WIP pause 2026-10-28: uncommitted package-lock.json drift preserved |
| `rv/prov-gov/actor` | `a560d30b` | 2026-10-28 | 3286/15 | 3129/15 | — | Merge rv/prov-gmail/core (parsing table tests, group-syntax fix) into rv/prov-gov/actor |
| `rv/ui-home/home-lanes` | `e9e7c371` | 2026-11-10 | 1425/15 | 1268/15 | — | Merge remote-tracking branch 'origin/revamp' into rv/int-scratch-387 |
| `rv/eng-time/blob-4-wire` | `0c9933ae` | 2026-11-04 | 2132/14 | 1975/14 | — | eng-time: the Draft/set ownership helper lives in outbox/ (no cycle, one file per area) |
| `rv/plat-ci/hillclimb-proof-3` | `33acb9bf` | 2026-10-30 | 2679/14 | 2522/14 | — | hillclimb eslint-suppressions-main run proof-3: combined -91 -> -27 |
| `rv/fix/taste-answers` | `ee9e14ef` | 2026-11-13 | 483/12 | 326/12 | — | eng-ai: ingest-hook containment and wake bookkeeping — delta review fixes |
| `rv/eng-admin/data-export` | `77599183` | 2026-11-10 | 1309/10 | 1152/10 | — | Merge remote-tracking branch 'origin/revamp' into rv/int-scratch-400 |
| `rv/prov-emu/live-send-probe` | `a0494a95` | 2026-11-03 | 2289/9 | 2132/9 | — | live: fix the send probe test's typing |
| `rv/prov-gmail/wip-pause-1028` | `1e1aacb4` | 2026-10-28 | 3306/9 | 3149/9 | — | WIP pause 2026-10-28: uncommitted package-lock.json drift preserved |
| `rv/eng-contract/html5-requests-alt` | `33fe8809` | 2026-11-04 | 2172/8 | 2015/8 | — | eng-html: review fixes for the html-5 requests: measure content outside the root box, undo offset/container/vertical root, cap rewritten CSS |
| `rv/eng-time/held-newer-copy` | `0b34abfe` | 2026-11-03 | 2373/8 | 2216/8 | — | Draft engine: pin the removal of a draft whose older revision was sent, record the extra question |
| `rv/prov-gmail/core` | `f8b64e9e` | 2026-10-28 | 3306/8 | 3149/8 | — | prov-gmail: parsing table tests (95 cases, written on a free OpenCode model, checked here); fix RFC 5322 group syntax in address lists |
| `rv/prov-gov/account` | `3d7b2838` | 2026-10-29 | 2995/8 | 2838/8 | — | Merge origin/revamp into rv/prov-gov/account |
| `rv/thread/ui-screens` | `0331b61f` | 2026-10-28 | 3410/8 | 3253/8 | — | UI-screens lint script: bash port for the Linux box, lane path argument, --write, a lock |
| `rv/eng-host/blob-2-store` | `4bf76400` | 2026-11-04 | 2140/7 | 1983/7 | — | Merge origin/revamp into rv/eng-host/blob-2-store (package 1 is #256) |
| `rv/eng-host/resident-mode-2` | `5846a911` | 2026-10-31 | 2477/7 | 2320/7 | — | eng-host host-2 re-check: temp lock file cleanup on a failed write, name-before-single-instance guard, quit gate survives a throwing begin |
| `rv/eng-views/search-partial-pauses` | `66e09f1d` | 2026-11-05 | 1800/7 | 1643/7 | — | Merge remote-tracking branch 'origin/rv/eng-real/search-rate-limit' into fix-317 |
| `rv/thread/engine` | `8fcf5cec` | 2026-10-28 | 3016/7 | 2859/7 | — | Engine HANDOFF update (provider REQUESTs done) |
| `rv/ui-shell/go-live` | `fc4791e0` | 2026-11-05 | 1855/7 | 1698/7 | — | go-live: a close never drops unsaved compose text; connect before styles; legacy fallback marked; handshake loads statically |
| `rv/eng-admin/diagnostics` | `ea3ca784` | 2026-11-10 | 1365/6 | 1208/6 | — | Merge remote-tracking branch 'origin/revamp' into rv/int-scratch-399 |
| `rv/eng-ai/followup-1` | `11013728` | 2026-11-07 | 1562/6 | 1405/6 | — | STATUS: eng-ai DONE — #379 merged, Engine-AI-1 lane complete |
| `rv/eng-host/audit-writer` | `ed6062b4` | 2026-11-04 | 2033/6 | 1876/6 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-host/audit-writer; STATUS: eng-host READY #275 |
| `rv/eng-real/calendar` | `b7c0f851` | 2026-11-05 | 1756/6 | 1599/6 | — | prov-cal: review tickets — range-filtered SELECT, one materialize per reader, known-zone tzid guard |
| `rv/eng-time/reminders` | `d7364f13` | 2026-10-30 | 2789/6 | 2632/6 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-time/reminders |
| `rv/prov-cal/calendar-listed-at` | `6d2f8938` | 2026-11-06 | 1628/6 | 1471/6 | — | Merge remote-tracking branch 'origin/revamp' into rv/int-scratch-357 |
| `rv/ui-foundation/scorers-followups` | `7ffbfc26` | 2026-10-30 | 2743/6 | 2586/6 | — | ui-foundation: scorer follow-ups (group-kill the judge on timeout, clean cached findings, taste-3, cap merged findings, narrow CLAUDE_* allow-list) |
| `rv/eng-contract/blob-3-runtime` | `6482112c` | 2026-11-04 | 2132/5 | 1975/5 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-contract/blob-3-runtime |
| `rv/eng-host/onboarding-hooks` | `0b2fd28c` | 2026-10-28 | 3246/5 | 3089/5 | — | eng-host host-1: hidden-Electron smoke spec (not yet run green: the launch from my shell hit ELECTRON_RUN_AS_NODE) |
| `rv/eng-html/wip-pause-1028` | `36851fa8` | 2026-10-28 | 3247/5 | 3090/5 | — | WIP pause 1028: preserve uncommitted eng-html work (unreviewed, fails pre-commit lint/format) |
| `rv/prov-gmail/archive-delta-probe` | `854f6a4d` | 2026-11-10 | 1549/5 | 1392/5 | — | status: prov-gmail READY #385 review fixes + platform ticket |
| `rv/prov-gmail/send-token-lows` | `decb95aa` | 2026-11-03 | 2236/5 | 2079/5 | — | check runs the Gmail kill-point matrix in Gmail's real (rewritten) mode too |
| `rv/eng-contract/measure-lows2` | `5f694f16` | 2026-11-03 | 2309/4 | 2152/4 | — | STATUS: engine NOTICE, #201/#203 LOWs already done (#205) |
| `rv/eng-contract/pr231-send-token-fix` | `0bdab345` | 2026-11-03 | 2238/4 | 2081/4 | — | tests: reassemble send-token.test.ts after the bad merge in #231 (the interleaved halves restored) |
| `rv/eng-features/event-extract` | `94b8d6b2` | 2026-11-10 | 1465/4 | 1308/4 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-features/event-extract |
| `rv/eng-host/resident-mode` | `2a26befe` | 2026-10-28 | 3246/4 | 3089/4 | — | WIP eng-host host-2: resident mode, menu bar, lock, power, crash (Sonnet agent stopped at the usage limit; not reviewed, not checked) |
| `rv/eng-html/parser-spike` | `8ee97abb` | 2026-10-28 | 3233/4 | 3076/4 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-html/parser-spike |
| `rv/eng-html/sanitizer` | `d748899c` | 2026-10-28 | 3247/4 | 3090/4 | — | WIP (cut off by a Claude usage limit): rv/eng-html/sanitizer, not yet verified |
| `fix/render-final-test` | `91a9969b` | 2026-11-16 | 358/3 | 201/3 | — | fix(mail-html): cap a quote bar at 4 px, a quote left open blocks later folds, tests for the decoy style, unsafe values and hidden text |
| `rv/eng-contract/send-e2e-lag` | `2c491b2f` | 2026-11-03 | 2240/3 | 2083/3 | — | STATUS: engine NOTICE, send e2e + search-lag knob branch |
| `rv/eng-html/corpus` | `c42e51a9` | 2026-10-28 | 3242/3 | 3085/3 | — | html-2: 128 messages, truncated and encoding entries, corpus test |
| `rv/eng-html/reading-css-layer` | `502caa40` | 2026-11-04 | 2153/3 | 1996/3 | — | eng-html: body style cache collision, writing-mode aliases, explicit body allowlist (round 2) |
| `rv/eng-real/settings-sources-2` | `3e236f91` | 2026-11-05 | 1827/3 | 1670/3 | — | eng-ai: Queue, Ai and Setup reads on the real engine (over bundle budget) |
| `rv/eng-time/send-queued-follow-ups` | `45a411cd` | 2026-10-31 | 2411/3 | 2254/3 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-time/send-queued-follow-ups |
| `rv/eng-time/submissions` | `b7564182` | 2026-10-28 | 3246/3 | 3089/3 | — | WIP (cut off by a Claude usage limit): rv/eng-time/submissions, not yet verified |
| `rv/prov-gmail-write/unsub` | `154ed70b` | 2026-10-30 | 2718/3 | 2561/3 | — | prov-gmail-write: List-Unsubscribe executor and Unsubscribe/get\|run |
| `rv/prov-gov/governor` | `826b9785` | 2026-10-27 | 3410/3 | 3253/3 | — | prov-gov: governor core (sliding window, lane shares and priority, AIMD, cooldown escalation, daily and send-limit stops, auth/config blocks, transient retry for reads only, pauses never abort a started send or write, restart-safe snapshots) with fuzz and property tests |
| `t3/onboarding-empty-start` | `2d888466` | 2026-10-24 | 3428/3 | 3271/3 | — | Move onboarding into its own window that ends with the first sync |
| `rv/eng-contract/blob-1-ports` | `0781468b` | 2026-11-04 | 2151/2 | 1994/2 | — | port.ts: say that the real path clones a blob reply once |
| `rv/eng-contract/f3-ports` | `86e52e13` | 2026-10-27 | 3406/2 | 3249/2 | — | TEMP stubs for F3 typecheck (drop at merge) |
| `rv/eng-contract/real-path-lows` | `b820533a` | 2026-11-03 | 2310/2 | 2153/2 | — | Merge origin/revamp |
| `rv/eng-contract/sent-only-lanes` | `5b1a93a0` | 2026-11-10 | 1361/2 | 1204/2 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-contract/sent-only-lanes |
| `rv/eng-contract/status-231` | `fba31ac8` | 2026-11-03 | 2233/2 | 2076/2 | — | STATUS: engine answer to the html-4 REQUEST, CLAIM html-4 slice 1 |
| `rv/eng-contract/unsub-multi-domain` | `02cf2c09` | 2026-10-31 | 2414/2 | 2257/2 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-contract/unsub-multi-domain |
| `rv/eng-contract/unsub-window-probe` | `f8ad312d` | 2026-10-31 | 2385/2 | 2228/2 | — | Merge remote-tracking branch 'origin/revamp' into rv/eng-contract/unsub-window-probe |
| `rv/eng-host/body-followups` | `afb13a25` | 2026-11-12 | 674/2 | 517/2 | — | STATUS: #491 ready (fix-bodies LOWs); park on lane labels and Opus review |
| `rv/eng-html/frame-reporter-fixes` | `f297b45d` | 2026-11-04 | 2171/2 | 2014/2 | — | eng-html: review fixes for the frame reporter (cq units, colour alpha, root transform) |
| `rv/eng-time/draft-lows` | `1234d462` | 2026-10-31 | 2478/2 | 2321/2 | — | Draft engine: a late-found parent adds only the reply target |
| `rv/eng-time/findsent-followups` | `5768ebf6` | 2026-11-03 | 2237/2 | 2080/2 | — | Merge origin/revamp into rv/eng-time/findsent-followups |
| `rv/eng-time/findsent-followups-pr` | `5768ebf6` | 2026-11-03 | 2237/2 | 2080/2 | — | Merge origin/revamp into rv/eng-time/findsent-followups |
| `rv/eng-time/reminders-later` | `4d1da619` | 2026-10-28 | 3246/2 | 3089/2 | — | eng-time time-4: reminders and Later deadline sources, Reminder/list\|ack, Later/presets |
| `rv/eng-views/wip-pause-1028` | `dae3de41` | 2026-10-28 | 3242/2 | 3085/2 | — | WIP pause 1028: preserve uncommitted eng-views work (unreviewed, fails pre-commit lint/format) |
| `rv/ui-features/event-offer` | `43bdae03` | 2026-11-10 | 1306/2 | 1149/2 | — | Reader offer: a stale calendar request is ignored; ellipsis on iconed lines; tz test pinned to a literal day |
| `rv/ui-foundation/commands` | `8ac151bf` | 2026-10-27 | 3410/2 | 3253/2 | — | Commands: fix review findings (modal traps, WCAG switch, holds, remaps, keycaps) |
| `rv/ui-foundation/lint` | `0855ac15` | 2026-10-27 | 3410/2 | 3253/2 | — | Design lint: fix review findings (copy in calls, folding, 3D, icons, loops, scope) |
| `rv/ui-foundation/props` | `461cf579` | 2026-10-27 | 3410/2 | 3253/2 | — | F9: fix freeze-review findings in the component props |
| `rv/ui-foundation/skill` | `1e5185c7` | 2026-10-27 | 3410/2 | 3253/2 | — | Bundle Newsreader (OFL, roman, opsz+wght) with metric-matched New York and Georgia fallbacks |
| `rv/ui-foundation/tokens` | `8fa28db0` | 2026-10-27 | 3410/2 | 3253/2 | — | Tokens: harden contrast, coverage and identity gates after review |
| `rv/ui-home/bulk-undo-card` | `8dbe76fb` | 2026-11-14 | 435/2 | 278/2 | — | Merge remote-tracking branch 'origin/revamp' into rv/ui-home/bulk-undo-card |
| `rv/ui-home/low-band-zero` | `5428020b` | 2026-11-10 | 1515/2 | 1358/2 | — | Merge revamp into rv/ui-home/low-band-zero |
| `rv/ui-home/sender-names` | `80a78b0c` | 2026-11-10 | 985/2 | 828/2 | — | Merge remote-tracking branch 'origin/revamp' into rv/ui-home/sender-names |
| `rv/ui-shell/close-handshake` | `009d38b1` | 2026-11-05 | 1863/2 | 1706/2 | — | ui-shell: close handshake tests bite on the in-flight guard, the mid-flight unsubscribe and the transports |
| `rv/ui-shell/data-signatures` | `e7551477` | 2026-10-27 | 3410/2 | 3253/2 | — | F9: fix freeze-review findings in the renderer data surface |
| `rv/eng-contract/blob-design` | `fa353ff8` | 2026-11-04 | 2187/1 | 2030/1 | — | Design note for the Blob area and html-4 slice 3 |
| `rv/eng-contract/unsubscribe-authenticated` | `d26a8232` | 2026-10-31 | 2459/1 | 2302/1 | — | Gate List-Unsubscribe one-click on an authenticated message (RFC 8058 section 4) |
| `rv/eng-contract/voice-notify` | `315f12c5` | 2026-10-28 | 3240/1 | 3083/1 | — | WIP (cut off by a Claude usage limit): rv/eng-contract/voice-notify, not yet verified |
| `rv/eng-contract/wip-pause-1028-f34-review-fixes-2` | `ef5f8ceb` | 2026-10-28 | 3391/1 | 3234/1 | — | WIP pause 1028: preserve uncommitted eng-contract work (unreviewed) |
| `rv/eng-contract/wip-pause-1028-f6-fixture` | `2d3b2153` | 2026-10-28 | 3393/1 | 3236/1 | — | WIP pause 1028: preserve uncommitted eng-contract work (unreviewed) |
| `rv/eng-contract/wip-pause-1028-r3-a` | `e22a402c` | 2026-10-28 | 3291/1 | 3134/1 | — | WIP pause 1028: preserve uncommitted eng-contract work (unreviewed) |
| `rv/eng-final/summary-followup` | `afe9038e` | 2026-11-16 | 314/1 | 157/1 | — | fix(ai): every dead-end placeholder settles, and Ask keeps its own clock |
| `rv/eng-host/blob-2-lows` | `8ea49bea` | 2026-11-04 | 2132/1 | 1975/1 | — | Host blob store: the four LOWs from the #258 review |
| `rv/eng-host/compose-lows` | `f492a2c3` | 2026-10-31 | 2425/1 | 2268/1 | — | eng-host: compose LOWs from the #178 review (start failures, engine exports, wake clock, test cleanup) |
| `rv/eng-host/doorway-transports` | `bca40266` | 2026-10-28 | 3237/1 | 3080/1 | — | WIP eng-host host-4: doorway socket/auth/http transports (Opus agent stopped at the usage limit; socket tests pass, HTTP matrix unfinished, one ESLint error open) |
| `rv/eng-host/sealed-frame-fragment` | `a2428123` | 2026-11-04 | 2162/1 | 2005/1 | — | Keep a sealed letter's keys and links after an in-mail fragment link |
| `rv/eng-host/sealed-frame-main` | `bc1cb79b` | 2026-11-04 | 2170/1 | 2013/1 | — | Relay the sealed mail frame's keys and links from main |
| `rv/eng-host/selftest` | `1cef8584` | 2026-10-28 | 3240/1 | 3083/1 | — | eng-host host-3: engine self-test (SQLite version, FTS5, contentless_delete) |
| `rv/eng-html/class-whitespace` | `db09708c` | 2026-10-31 | 2415/1 | 2258/1 | — | Keep class whitespace as written when renaming aplos- names in markup too |
| `rv/eng-html/css-aplos-selectors` | `3fbdde73` | 2026-10-31 | 2450/1 | 2293/1 | — | Move aplos- class names in every selector position; test nested noframes re-parsing |
| `rv/eng-html/css-if-media` | `c068b153` | 2026-11-04 | 2143/1 | 1986/1 | — | eng-html: CSS if(media()) dropped, scroll timelines renamed, body keeps a box, reporter watches late moves |
| `rv/eng-html/leak-harness` | `f349f5a0` | 2026-10-31 | 2392/1 | 2235/1 | — | eng-html html-2: the leak harness (hidden Electron, canary, DNS canary, net log) |
| `rv/eng-html/reporter-lifetime` | `ce410cd1` | 2026-11-04 | 2132/1 | 1975/1 | — | eng-html: reporter lifetime cap, events that only ask for a look, a timer for off-screen frames |
| `rv/eng-store/commit-extensions` | `42c1b0c3` | 2026-10-28 | 3247/1 | 3090/1 | — | Store: ingest hooks (laneFor, the lanes' ingest hook), correspondents, KnownLookup, schema 0002 (store-2) |
| `rv/eng-store/commit-proof` | `d6ce06f7` | 2026-10-28 | 3246/1 | 3089/1 | — | store-1: change-log compaction and commit proofs |
| `rv/eng-time/clock-loop` | `84de2d4e` | 2026-10-28 | 3246/1 | 3089/1 | — | eng-time time-1: the clock, the fake clock and the one timer loop |
| `rv/eng-views/compiler` | `91cfaf99` | 2026-10-28 | 3242/1 | 3085/1 | — | WIP (cut off by a Claude usage limit): rv/eng-views/compiler, not yet verified |
| `rv/eng-views/why-reword` | `f0174ace` | 2026-11-03 | 2299/1 | 2142/1 | — | Why sentence for a Do now thread: 'asked you something:' (DESIGN 10 bans 'waiting on you') |
| `rv/plat-release/freeze-review` | `aefeeb58` | 2026-10-27 | 3352/1 | 3195/1 | — | Platform: early security and platform review of the contract draft (freeze reviewer) |
| `rv/plat-release/wip-pause-1028` | `b6fd7b98` | 2026-10-28 | 3231/1 | 3074/1 | — | WIP (paused 2026-10-28): notices wiring + release checklist, uncommitted work preserved |
| `rv/platform/golden-regen` | `71f525fb` | 2026-11-11 | 865/1 | 708/1 | — | goldens: regenerate 5 states drifted by #448 menu gaps, #451 card width, #456/#457 sender-title/popover |
| `rv/prov-gmail/cal-sync` | `f13fb5a0` | 2026-11-05 | 1701/1 | 1544/1 | — | handoff: providers-4 calendar-sync implementation map |
| `rv/thread/platform` | `b42c9ab5` | 2026-10-28 | 3225/1 | 3068/1 | — | platform: HANDOFF for the fresh Platform thread |
| `rv/ui-foundation/timing-spike` | `537d8197` | 2026-10-27 | 3410/1 | 3253/1 | — | Timing-validity spike: hidden Electron windows give valid rAF, LoAF, Event Timing and capturePage pixels |
| `rv/ui-settings/connected-tools` | `d842f5f4` | 2026-11-10 | 1322/1 | 1165/1 | — | Settings: key file step names the trust boundary; revoke copy never claims the file is gone |
| `rv/ui-shell/close-unsaved` | `110aba54` | 2026-11-05 | 1852/1 | 1695/1 | — | ui-shell: closing a window must not lose unsaved compose text |
| `rv/ui/ux-blocked-images` | `10233704` | 2026-11-12 | 652/1 | 495/1 | — | Blocked image: an image sized only by its style keeps its box; the cap also resets border and vertical margin |
