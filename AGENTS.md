# Releasing iOS: contract for coding agents

Copy this section into your app's `AGENTS.md` (or `CLAUDE.md`) and adjust the paths. It is what our agents follow.

## What you may do without asking

- Read state: `ship-ios status`, `history`, `max-build`, `screenshots`, `train-plan`, `review-brief`, or the matching MCP tools.
- Any command with `--dry-run` (MCP: the default).
- `scripts/release.sh --plan`.

## What needs the human's yes, in this session, every time

- **Cutting a release** (`scripts/release.sh` without `--plan`). Only when they ask in those words ("cut 1.4.3", "ship it to TestFlight"). A sentence that mentions a future build is a condition, not an order.
- **Submitting to App Review** (`ship-ios submit`, MCP `asc_submit_for_review` with `dry_run: false` and `confirm: "<version> (<build>)"`). Show the dry run first. A yes to a summary that contained several things is not a yes to the submit: ask for it on its own line.
- **Releasing an approved version to the public.** You don't. The human presses the button in App Store Connect.

## The flow

1. Cut: `scripts/release.sh --testflight <internal or external group> --notes "<version> (<build>) · <name>\n- <what changed>"`. Read the end of the log, not a filtered slice of it.
2. The human tests from TestFlight.
3. Before the submit: run the release review (`skills/release-review/SKILL.md`). Show the human the listing decisions and the reviewer notes; with their yes, write the notes (`ship-ios review-notes … --apply`).
4. On "send it to the App Store": `ship-ios submit --version X --build N --dry-run`, show it, get the yes, run it without `--dry-run`.
5. Same turn: `ship-ios external-first`, then `ship-ios train-plan`, and ask in one line: "Open the X.Y.Z+1 train in TestFlight External from main? It carries <changes>." On yes: `scripts/release.sh --next-beta`.
6. When Apple moves: `ship-ios registry mark RELEASES.md <build> in-review|approved|rejected|live ["note"]` and commit.

## Rules you check yourself

- A fix release keeps the listing of the live version: no new What's New, no new screenshots, unless the human asked for them.
- Before a submit, `ship-ios screenshots --version X` passes.
- The store copy says what people do with the app, never how it is built (see RULES.md 3).
- Never print, paste or commit the API key or its env file. If a command needs the key and cannot find it, tell the human which file is missing (README › Set up your key) and stop.
