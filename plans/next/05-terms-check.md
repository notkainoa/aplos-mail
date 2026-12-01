# Job 5: the terms check for Claude Code and Codex

## In plain English

RETHINK.md says the sidebar agent can run on your own Claude Code or Codex, so your subscription pays instead of an API key. This note checks whether each company's terms allow that, read on 2026-11-30. It is a reading of public pages, not legal advice. Job 5 is after v1 (RETHINK.md Part 3 item 10 puts coding agents last), so nothing here blocks the 0.1 release.

## Codex: allowed, with conditions

OpenAI offers this on purpose: "Sign in with ChatGPT" (SIWC) lets an app use the user's ChatGPT plan. Open-source and locally run apps can use it today. A paid or remotely hosted app must first fill in OpenAI's interest form (developers.openai.com/siwc/token-sharing-open-source). The documented way to run it is `codex app-server`, given the user's OAuth token (developers.openai.com/siwc/token-sharing-open-source/codex-app-server).

The SIWC terms (openai.com/policies/sign-in-with-chatgpt-terms, effective 2026-11-04) require, among other things:

- Sign-in uses Aplos's own name and OpenAI's supported flow. We never ask for a ChatGPT password or cookie.
- Tokens are stored only on the user's Mac.
- Requests come from the user's own Mac and from their own activity. Background use (such as overnight sorting) needs their express consent first.
- The plan is used only inside Aplos. Aplos must not become a general API for other tools.
- No charge: users must be able to use their plan without paying Aplos or upgrading.

**What it means for Aplos.** Codex fits. Aplos is free and runs on the user's Mac. Before Aplos is ever paid, we must ask OpenAI through the interest form, and the "no charge" rule then still applies to this feature.

## Claude Code: allowed only by running the user's own Claude Code

Anthropic's Agent SDK page says: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK" (code.claude.com/docs/en/agent-sdk/overview). So Aplos cannot sign users in with their Claude plan, or hold their Claude tokens, without Anthropic's approval.

Claude Code's legal page allows a product to run Claude Code if (code.claude.com/docs/en/legal-and-compliance):

- the product agrees to Anthropic's Commercial Terms;
- the Claude Code program runs unmodified, with every sign-in method left in;
- each user signs in themselves with their own key or plan, and Aplos never pays for or passes on their usage;
- Aplos does not use "Claude Code" or Anthropic's name or logo as part of its own feature names.

Anthropic's help center says use through the SDK, `claude -p` and third-party apps still draws on the subscription (support.claude.com article 15036540, updated 2026-10-30). It also says an earlier planned change was "paused", so this may change.

**What it means for Aplos.** Aplos may run the `claude` program the user already installed and signed into, unmodified, and never touch its sign-in or tokens. In settings it can say "Use my Claude Code" in plain text, but the feature must not be named after Claude Code. If Aplos ever wants its own "Sign in with Claude" button, it must get Anthropic's approval first. An Anthropic API key is always allowed.

## What Job 5's brief must keep

- Codex through SIWC and `codex app-server`, with Aplos's name, tokens only on the Mac, and a consent step before any background use.
- Claude through the user's own installed `claude`, never through our own Claude sign-in.
- Both are off until the user picks one. Neither one may let another tool use the plan through Aplos.
- Recheck all three pages before Job 5 starts, because both companies changed these pages during 2026.
