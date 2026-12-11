# crypt's UI framework, and should Aplos adopt it?

Research only. Read on 2026-11-30: crypt `dev` at `d512a217`, Rune `dev` at `45e23755`, Aplos `next` at `25762a4a`.
**[V]** = verified in a file, the GitHub API or a screenshot (path given). **[I]** = my inference or judgement.
I did not build or run crypt. Its README says only macOS has been built so far, and this VM is Linux with no GPU. The screenshots are the stills crypt commits to its repo.

## What I assumed "that ui framework" means

- crypt's README opens with: "a native desktop app built with Rune". **[V] `README.md`**
- Rune is made by Anomaly, the same org as crypt (`anomalyco`). **[V]**
- **[I] Assumption:** "that ui framework" means **Rune plus its component kit, rune-kit**. Some of what the owner likes may be crypt's own look (its tokens on top of rune-kit). So option C below treats the look apart from the framework.

## 1. What the framework is

### crypt uses three UI stacks

| Folder | What it is | UI tech | Status |
|---|---|---|---|
| `apps/desktop` (crate `inbox-desktop`, binary `inbox`) | The real app | **Rune** (Rust, GPU-drawn, native) + rune-kit + rune-mac | Main app. About 69,700 lines of Rust in `src/` **[V]** |
| `apps/web` (crate `inbox-web`) | The same desktop code built for the browser | Rune's web target: wasm32 drawing to one `<canvas>` with WebGPU | Builds from `../desktop/src/lib.rs` **[V] `apps/web/Cargo.toml`** |
| `web/` | "The earlier web prototype" | React 19.3, Vite 8, TypeScript 7, TanStack Virtual, Bun | Superseded, about 6,800 lines **[V] `README.md`, `web/package.json`** |
| `site/` | Marketing site | Plain Vite 8 static site on Cloudflare (wrangler). No UI framework | **[V] `site/package.json`** |

### Rune in plain words **[V] unless marked**

- A **native, GPU-drawn UI framework written in Rust**. It is not a web UI, and it does not use the OS's native widgets. It draws every pixel itself with its own renderer, text and layout, like Zed's GPUI or Flutter. (`rune/README.md`, `rune/ARCHITECTURE.md`)
- Language: Rust (toolchain 1.99.1). Views are plain Rust functions: `fn view(&State, &mut Cx<State>) -> El`, built with `row()`, `col()`, `el()` and `text()`. Handlers change state, the view runs again, and a diff moves springs to their new targets.
- Version: crates are `0.0.1`. The README says "Rune is pre-release. Pin a rev of `dev`." There are no releases. `0.0.0-dev.N` snapshots go to crates.io under the name `rune-ui`.
- What it is built on: winit (windows), wgpu (GPU: Metal on Mac, D3D12, Vulkan, WebGPU), plus Rune's own native Metal backend (the default on macOS). Taffy does layout (flexbox and grid). Parley does text, with CoreGraphics-matched font smoothing. AccessKit does accessibility. Rune ships **patched forks** of winit, wgpu-hal, naga, parley_engine, sctk-adwaita and three AccessKit crates, and every app must repeat those patches. (`rune/Cargo.toml`, `rune/AGENTS.md`)
- Platforms: macOS, Windows, Linux, iOS and web. The web target is called "experimental". (`rune/WEB.md`)
- Extras: rune-kit components (buttons, inputs, menus, dialogs, toasts, virtual table and tree, Markdown, diff, sidebar shell), springs, `rune-luau` (sandboxed Luau scripts that build Rune UI), and **headless tooling**. Every app can render to PNG (`--snap`), dump its element and accessibility tree (`--tree`), and run scripted input and video (`--script`, `--video`). It is built for coding agents to check their own work.
- Who: repo created 2026-10-22 (under six weeks old). 8,989 stars and 405 forks. Two people made almost all commits (1,961 and 1,671; the next has 108). At least 100 commits in the past week. "We don't take pull requests." Anomaly also uses Rune for an OpenCode desktop app (`rune/demo/opencode`, `crypt/docs/rune-notes.md`). **[V] GitHub API**
- **License:** Rune is **MIT, © 2026 Anomaly** (`rune/LICENSE`). It bundles Inter (OFL) and other third-party assets (`THIRD_PARTY_NOTICES.md`). crypt's `Cargo.toml` says `license = "MIT"`, but **crypt has no LICENSE file**, and GitHub shows no license for it. **[V]** So copying crypt's code is legally unclear until it adds one. Rune's code is clearly MIT.

### How crypt uses it (file paths) **[V]**

- `Cargo.toml`: pins `rune`, `rune-kit` and `rune-mac` at rev `bc05f817`, with the patch table. The desktop takes Rune's default features plus `native-file-dialog`.
- `apps/desktop/src/{app,shell,parts,layout,theme,keys}.rs` and `app/`, `shell/`: the screens. Layout presets are Calm, Triage, List and Classic. The command menu is hand-built, because rune-kit has no palette at this rev.
- `crates/inbox-html` and `crates/inbox-html-rune`: **sender HTML email without a browser**. It uses Blitz (a Rust HTML/CSS engine; `blitz-dom 0.3.0-beta.5`) plus Vello's CPU rasterizer. A worker lays out and paints the mail into 512 pt tiles, and Rune shows them in a virtual list. It has no JavaScript and no HTTP. That is about 12,800 lines of Rust (`docs/html.md`).
- `crates/inbox-mac`: AppKit calls Rune doesn't make (About panel, Window menu).
- `docs/rune-notes.md`: crypt's notes on Rune's APIs. `docs/progress/`: headless stills and clips with a log. `docs/style.md`: crypt's design spec.

### What the result looks like **[V] screenshots attached**

- `classic-light.png`: three panes. A gray shell holds the sidebar, and a white rounded pane holds the list and reader. Inter, one-line rows, coloured account letter chips, blue unread dots, a selected row outlined in blue.
- `calm-reader-light.png`: one centred reading column, a labelled action row (Reply, Archive, Delete, Star, Mark unread), lots of white space.
- `commands-dark.png`: the ⌘K menu in dark, grouped commands, keycaps on the right.
- crypt's look settings: Mode, nine OKLCH accents, four "page" tones (one is literally called "Paper"), three densities (36, 40 and 46 pt rows) and four text sizes (Rune's UI zoom). Increase Contrast and Reduce Motion are followed. (`docs/style.md`)
- **[I]** It is very close to Paper already: a gray shell, one white pane, a sans font and one accent. The visible differences are Inter instead of SF, unread dots and account chips (Paper removed both on 2026-11-13), and no serif voice for AI.

## 2. Rune vs Aplos's stack (Electron 44.7, React 19.2, Vite 7.3, Paper)

| | Rune (as crypt uses it) | Aplos today |
|---|---|---|
| **Speed** | [V] Rune's own measurements: the settings example has a frame CPU mean of 0.13 ms and p95 of 0.29 ms, and GPU init takes about 11 ms (`crates/rune/README.md` "Measured"). Heavier apps: typing p95 is 5.5 ms on its agent client but **12.1 ms on team chat (92 of 659 frames over 8.3 ms)**, and resize p95 reaches 39.7 ms (`research/33-real-bottlenecks.md`, thread-CPU, not input-to-paint). Headless launch to pixels: 59 to 347 ms. crypt's HTML scroll: p95 0.76 ms. [I] Rune can clearly meet 8 ms and 16.7 ms, but not for free: its own data shows misses when a view rebuilds too much. | [V] Budgets are set (≤8 ms key to state, ≤16.7 ms key to next paint, p95, DESIGN §5). They are checked by a CDP and Event Timing suite in the packaged build (§12.6). [I] Chromium plus React can meet these if the §5 rules hold (commit on keydown, ghosts on the compositor, virtual lists). |
| **Bundle size** | [V] The settings example binary is 10.9 MB, or 9.3 MB stripped. crypt's own app size isn't published. [I] Likely tens of MB. | [V] v0.2.3 DMG is 145.7 MB (arm64) and 152.4 MB (x64). |
| **Memory** | [V] Rune's research target is ≤50 MiB for a hello app (a proposal, `research/09`). crypt's engine uses 15 to 35 MB (`docs/engine.md`). | [I] Electron starts several processes, typically 150 to 300 MB+. Not measured here. |
| **Maturity** | [V] 0.0.1, pre-release, under six weeks old, two main authors, no outside PRs, patched forks of five upstream crates, and apps must pin a rev and copy patch tables. | [V] Electron, React and Chromium: very mature, many vendors, years of shipping mail apps. |
| **Accessibility** | [V] AccessKit gives VoiceOver and Voice Control on macOS, UIA and AT-SPI elsewhere. Roles, labels, focus, text value, caret and selection come from elements. Web uses a DOM mirror. [I] It is good on paper, but young. Every widget's VoiceOver behaviour is Rune's own code, not WebKit's or Chromium's years of fixes. Paper §11's axe scans don't apply. | [V] Chromium's accessibility tree, ARIA listbox, combobox and grid, and axe scans in the harness (§11, §12). |
| **IME and text input** | [V] Its own text editor (`rune-edit`) with IME composition, undo and spellcheck through `NSSpellChecker`. macOS IME goes through Rune's patched winit (`vendor/winit/.../macos/ime_text.rs`, `crates/rune/src/platform/ime/macos.rs`). Web uses a hidden `<textarea>` bridge. [I] It works, but compose is the riskiest area. Japanese and Chinese IME, dictation, autocorrect, text services and rich text paste all have to be re-proven. | [V] Native Chromium text fields and `contenteditable` (`BodyEditor.tsx`). §5 rule 16 is enforced with `isComposing`. [I] It is the most proven IME path available. |
| **macOS feel** | [V] Full-size content view with traffic lights, native menus, `NSGlassEffectView` and `NSVisualEffectView` materials, system font option, CoreGraphics-matched text smoothing, ProMotion-oriented springs. [I] It feels closer to native than a web page, but it is still custom-drawn, not AppKit. | [I] Electron can look native with care (Paper does), but it carries web feel risks: text rendering, scroll physics and context menus. |
| **Ecosystem** | [V] rune-kit (about 30 components), Markdown, Mermaid, syntax highlighting. [I] Tiny next to npm. No rich-text editor, date picker or calendar grid to reuse, and HTML email needs Blitz (beta). | [V] npm, React, Lucide, and Chromium for mail HTML in a sandboxed iframe (`renderer/mailframe/`). |
| **Agent tooling** | [V] It is a strength: headless PNG, element tree and scripted input are built in. | [V] Aplos has its own headless screenshot harness (§12.5), with CDP and Playwright-style driving. |
| **Fit with walled-off panels** | [I] A Rune panel inside an Electron window could only run as wasm on a WebGPU canvas (the "experimental" web target), with its own copy of Rune per panel, a canvas-only accessibility mirror and a textarea IME bridge. A native Rune window can't sit inside an Electron pane. | [V] RETHINK Part 3 items 13 and 26: panels see mail only through the core's API, bodies render in the core's safe frame, there is a small Paper kit, and any framework is allowed. The panel speed experiment hasn't run yet (`plans/next/README.md` row 6). |
| **Fit with key budgets** | [I] The budgets are framework-neutral, but the §5 rules (WAAPI ghosts, `will-change`, `isComposing`, Event Timing, axe, stylelint on tokens) are DOM-specific. All of §5, §11 and §12's enforcement would need rewriting. | [V] §5, §12.2 lint and §12.6 are all written against the DOM stack. |

## 3. Three options

### A. Adopt Rune for the whole app after v1
- **What it means [I]:** rewrite the renderer (about 144,600 lines of TS/TSX with tests, plus 12,600 lines of CSS) in Rust. Then either rewrite the TS engine (`packages/engine`) in Rust or run it in Node behind an IPC bridge (that keeps Node, and most of the size and memory win is lost). Replace the Chromium mail frame with a Blitz-style renderer, which crypt needed about 12,800 lines for. Re-port Paper's tokens, motion and §5, §11 and §12 enforcement.
- **Cost [I]:** months of work, effectively a second product. A beta HTML engine for real-world email. IME and VoiceOver regressions to re-prove. Tying the app to a six-week-old, two-author, pin-a-rev framework that takes no PRs.
- **Gain [I]:** a roughly 10× smaller download, much less memory, 120 Hz feel, real native windows, built-in headless agent checks, and one codebase that also runs on the web and iOS.

### B. Allow Rune only inside panels
- **What it means [I]:** RETHINK item 26 already allows "any framework". Rune would only work there as wasm plus WebGPU in the panel's sandbox.
- **Cost [I]:** small to allow, real to support. Each panel ships its own wasm runtime. The Paper kit (React and DOM) wouldn't apply, so a Rune panel would drift from Aplos's look (item 4). Canvas text breaks DOM accessibility and IME checks. The pending panel speed experiment would have to cover a WebGPU canvas too. Gain to users: close to none.
- **Verdict [I]:** don't forbid it (item 26 stands), but don't build anything for it.

### C. Borrow its look and ideas into Paper, no switch
- **Cost [I]:** days, spread over normal design work. All of it is design, not code copying. Rune is MIT, but crypt has no license file, so take ideas, not code.
- **Worth borrowing [I]:**
  - **Agent-checkable UI:** Rune's `--tree` (element and accessibility dump) and `--script` (scripted keys to video). Extend Aplos's harness (§12.5) to dump the accessibility tree and replay key scripts per screen.
  - **Explicit state machines** for modes and timers (`rune::machine`: one enum, one `step` returning effects). It suits Aplos's held writes, toasts, hold and IME.
  - **Frame log:** one JSON line per frame (wall time and CPU), like `RUNE_FRAME_LOG`, to feed the §12.6 budget suite.
  - **crypt's look details** that fit Paper: density presets as one setting, text size as whole-UI zoom, a strong Increase Contrast step for every grey and hairline, the "one notice at a time" rules (`docs/style.md`), and a small live preview in Settings → Appearance.
  - **Not to borrow:** unread dots and account chips (Paper dropped them on purpose) and Inter in place of SF.

### Recommendation [I]

**C now, and keep A as a question to ask again after v1, not a plan.** B: allowed by the existing rule, no work.

Paper already gives most of what is likable in crypt's look. Rune's real advantages (size, memory, 120 Hz) don't outweigh rewriting a working renderer and mail frame on a framework this young.

### What would have to be true to switch (all of these)

1. Rune has a stable, tagged release on crates.io and has gone months without breaking changes, or Anomaly has committed to support.
2. Aplos's measured §5 budgets or memory use fail in the packaged Electron build, and the fix isn't cheaper inside Electron.
3. The engine is in Rust, or a measured IPC bridge keeps key to state ≤8 ms p95.
4. A Rust HTML renderer (Blitz or similar) passes Aplos's mail corpus, with fidelity and safety equal to the sandboxed Chromium frame.
5. Rune passes Paper §11 on a Mac: VoiceOver on Home, the reader, compose, Ask and the calendar, plus Japanese and Chinese IME, dictation and rich paste.
6. crypt (or another Rune app) ships to real users on macOS and stays fast with real mail.
7. Paper's tokens, motion and §5 rules can be enforced in Rust as strictly as lint, the harness and CI enforce them now.
