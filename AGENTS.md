# Work on Aplos Mail

**Current work (active on `next`):** the rethink in `plans/RETHINK.md` targeting the `0.1` Gmail-on-Mac invite release. Read `plans/RETHINK.md`, `plans/next/README.md`, `plans/next/EXECUTION.md` and `plans/OWNERS.md` before changing code. Take the one job you were given and nothing else, branch from `origin/next` as `next-<job>-<slug>`, and open your pull request into `next`. Never push directly to `main` or `revamp`, and never merge your own PR unless the owner explicitly says so. The unchecked items in `TODO.md` are historical (`0.0.1`/revamp) unless explicitly scheduled in `plans/next/README.md`.

For background and history, see `SPEC.md`, `TODO.md`, `DECISIONS.md` and `PROGRESS.md` (`DECISIONS.md`, `PROGRESS.md` and `TODO.md` are append-only). Never copy reference code, assets, branding, mailbox data or credentials. The repo is public; made-up mail uses `.example` or `.test` domains only.

Prefer simple working solutions and a few meaningful tests. Implement the feature, verify it, check it off only with evidence, record progress/decisions, then commit as `Kainoa Newton <k@kainoa.me>` with no AI credit lines or `Co-Authored-By` trailers. Keep working autonomously until complete or an actual external prerequisite blocks further work. Do not treat mocked Google verification as live acceptance.

Groq is the default for every AI feature, including transcription; read GROQ_API_KEY from backend process environment. In Settings → AI the owner sets up providers and picks the model for each feature (Ask, Summaries, Drafts, Plans, Voice); voice needs a speech-to-text API (Groq or OpenAI). Providers: OpenAI (OPENAI_API_KEY), Claude (ANTHROPIC_API_KEY, via the official Anthropic SDK), Gemini (GEMINI_API_KEY), OpenRouter (OPENROUTER_API_KEY), the owner's OpenCode Go plan (OPENCODE_API_KEY), Ollama or LM Studio on this Mac (default local ports, address changeable in Settings; optional OLLAMA_API_KEY / LM_STUDIO_API_KEY) or a custom OpenAI-compatible server (address in Settings, optional CUSTOM_AI_API_KEY). Never print, hardcode, bundle or commit keys/.env. Google uses this app's own OAuth configuration; do not reuse another application's tokens.

Layout: an npm-workspaces monorepo (Node `>=24.21.0 <25`). `apps/desktop` is the Electron app (paths such as `src/main` and `scripts/` are relative to it), `apps/web` is the marketing site, and `packages/` holds `@aplos/engine`, `@aplos/contract`, `@aplos/contract-fixture`, `@aplos/emulators` and `@aplos/mail-html`. The renderer is in `apps/desktop/src/renderer/`. Run every command from the repo root. Do not symlink `node_modules` between git worktrees; run `npm ci` in each worktree you use.

Commands: `npm run check`, `npm run dev`, `npm run desktop`, `npm run typecheck`, `npm test`, `npm run package`, `npm run verify:release:real`, `node scripts/launch.mjs`, plus `npm run web` / `npm run web:build` for the site. Put `.env` at the repo root (or in `apps/desktop`). Browser preview uses separate local state from desktop. Use original demo data or isolated test storage for sending/triage tests; do not send external messages as part of autonomous verification.

## Code hygiene

- Run `npm run check` before every commit. It runs format check, ESLint, lint/audit tests, stylelint, design lint, token/contrast/identity checks, `owners:check`, typecheck, SQLite floor, engine tests and workspace tests.
- Every new file needs an owner row in `plans/OWNERS.md`, or `owners:check` fails.
- Keep the engine startup bundle under the `budgets.json` cap (`522,589` bytes); list unused modules in `lazyModules`/`lazyDirs` in `packages/engine/tests/portability.test.ts`.
- No multi-statement one-liners.
- New files use named exports and small functions.
- Whoever touches a dense function tidies it.

## Design rule (Paper)

The reference apps (Avec, Tatem, Notion, Notion Calendar, Redakt, Zero, Crypt and others) are ideas only. `plans/DESIGN.md` is binding for every screen, and `mockups/` is the visual target. Before touching `apps/desktop/src/renderer` or `apps/web`, load the `aplos-design` skill (`.claude/skills/aplos-design/SKILL.md`) and follow its definition of done. Never use a sparkle, wand or star glyph for AI.
