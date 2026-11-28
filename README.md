# ship-ios

A standalone version of the release flow we use to ship an iOS app to the App Store every few days, with a team of three and a fleet of coding agents. In November 2026 Apple approved 9 of our versions, with zero rejections. Our own scripts live inside our app's repo; this is the same logic, rewritten with nothing of ours in it, for you to use.

It is four things:

- **A release reviewer for your agent** ([`skills/release-review`](skills/release-review/SKILL.md)). Before you submit, it reads every change since the live App Store build, decides whether the store listing has to change, flags what Apple will ask about (new permissions, entitlements, data collection, user content, payments, AI content) and writes the notes for the App Review team. After the submit it watches the review; if Apple rejects, it drafts the fix and the reply.
- **`ship-ios`**, a CLI for the App Store Connect side: status, review history, TestFlight with What to Test and Beta App Review, screenshot checks, and the App Store submit.
- **`ship-ios-mcp`**, the same commands as an MCP server, so Claude Code, Codex, Cursor or any MCP client can call them as tools.
- **`scripts/release.sh`**, which cuts a release as a commit: bump, tag, archive, check, upload, log.

Plus the part that matters most: [`RULES.md`](RULES.md), what we learned the hard way, and [`AGENTS.md`](AGENTS.md), the contract we give our agents.

No dependencies. Node 18+, Xcode, git, and an App Store Connect API key.

## The idea in four lines

0. **Read the release before Apple does.** An agent goes through the diff since the live build and tells the reviewer what changed, how to test it and why anything sensitive is there. Nothing in the binary should surprise them.
1. **A patch gives the reviewer nothing new to read.** Fix releases copy the live version's description, What's New, promo text and screenshots exactly. Only the binary changes.
2. **When you submit a version, open the next one in TestFlight right away.** The first build of a version waits hours for Beta App Review. Pay that wait while Apple reviews the current one.
3. **A release is a commit, run by one command.** Nobody types a build number into Xcode. Every build has a tag and a row in `RELEASES.md`.

## Set up your key

You need an App Store Connect API key. It is a private key: treat it like a password.

1. In [App Store Connect](https://appstoreconnect.apple.com), go to **Users and Access › Integrations › App Store Connect API › Team Keys** and generate a key.
   - Role: **App Manager** is enough for everything here. Use Admin only if you also want to create bundle ids or users.
   - Write down the **Key ID** and the **Issuer ID** shown on that page.
2. Download the `.p8` file. **Apple lets you download it once.**
3. Put it where Xcode already looks for keys, and lock it down:

   ```bash
   mkdir -p ~/.appstoreconnect/private_keys
   mv ~/Downloads/AuthKey_ABC123XYZ.p8 ~/.appstoreconnect/private_keys/
   chmod 600 ~/.appstoreconnect/private_keys/AuthKey_*.p8
   ```

4. Write the config file **outside your repo**:

   ```bash
   mkdir -p ~/.config/ship-ios
   cat > ~/.config/ship-ios/asc.env <<'EOF'
   ASC_KEY_ID=ABC123XYZ
   ASC_ISSUER_ID=00000000-0000-0000-0000-000000000000
   ASC_APP_ID=1234567890
   # optional
   # ASC_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_ABC123XYZ.p8
   # SHIP_IOS_EXTERNAL_GROUP=External
   # for scripts/release.sh
   # IOS_PROJECT=/path/to/YourApp/YourApp.xcodeproj
   # IOS_SCHEME=YourApp
   EOF
   chmod 600 ~/.config/ship-ios/asc.env
   ```

   `ASC_APP_ID` is the number in your App Store URL (`apps.apple.com/app/id1234567890`), also under App Information › Apple ID.

5. Check it:

   ```bash
   node bin/ship-ios.js status
   ```

Where the key is looked for, in order: the environment (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH`, `ASC_APP_ID`), then the file in `SHIP_IOS_ENV`, then `~/.config/ship-ios/asc.env`. The `.p8` path defaults to `~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8`.

**Never:**

- commit the `.p8` or the env file (this repo's `.gitignore` blocks `*.p8` and `*.env`; add the same to yours),
- paste the key's contents into a chat with an agent, a ticket or a CI log,
- put it in your app's repo "just for CI". In CI, store it as a secret and write it to the path above at runtime.

The key is read only to sign a 15-minute token. It is never printed.

## Use it from the terminal

```bash
node bin/ship-ios.js status                       # versions + latest builds
node bin/ship-ios.js history                      # every App Review submission, oldest first
node bin/ship-ios.js versions                     # every App Store version and its state
node bin/ship-ios.js cadence --month 2026-11      # how often Apple approved you that month
node bin/ship-ios.js testflight --version 1.4.2 --build 88 --group External \
  --notes $'1.4.2 (88) · faster chat\n- the chat opens in one frame\n- photos load before you scroll'
node bin/ship-ios.js screenshots --version 1.4.2  # every screenshot COMPLETE?
node bin/ship-ios.js submit --version 1.4.2 --build 88 --dry-run   # listing like the live one
node bin/ship-ios.js submit --version 1.4.2 --build 88
node bin/ship-ios.js external-first               # the App Store build into external TestFlight
node bin/ship-ios.js train-plan                   # what the next beta train would be
node bin/ship-ios.js watch --version 1.4.2        # follow App Review until Apple decides
node bin/ship-ios.js preflight --version 1.4.2 --repo ~/code/myapp --path ios   # approval risk, with the reasons
node bin/ship-ios.js review-brief --repo ~/code/myapp --path ios   # what changed since the live build, for the reviewer skill
node bin/ship-ios.js review-notes --version 1.4.2 --notes-file notes.txt          # dry run
node bin/ship-ios.js review-notes --version 1.4.2 --notes-file notes.txt --apply  # write them
```

Every command that changes something at Apple takes `--dry-run`.

Cutting a release:

```bash
scripts/release.sh --plan                         # what it would do, changes nothing
scripts/release.sh --testflight External --notes "1.4.3 (89) · …"
scripts/release.sh --no-bump                      # same version, next build (a rejected or re-cut build)
scripts/release.sh --minor                        # a big release
scripts/release.sh --next-beta                    # right after a submit: open the next patch in TestFlight
```

## Use it as an MCP server

Claude Code:

```bash
claude mcp add ship-ios -- node /path/to/ship-ios/bin/ship-ios-mcp.js
```

Any client that reads `.mcp.json` (Claude Code, Cursor and others):

```json
{
  "mcpServers": {
    "ship-ios": { "command": "node", "args": ["/path/to/ship-ios/bin/ship-ios-mcp.js"] }
  }
}
```

The server reads the same key config as the CLI. Do not put the key in the MCP config.

Tools:

| Tool | Changes something | What it does |
| --- | --- | --- |
| `asc_status` | no | Versions and latest builds |
| `asc_history` | no | Every App Review submission and how it ended |
| `asc_max_build` | no | Highest build Apple has for a version |
| `asc_screenshots` | no | Every screenshot processed, per locale and size |
| `asc_train_plan` | no | The next beta train after a submit |
| `asc_review_state` | no | Where a version is in App Review and what to do next |
| `asc_preflight` | no | Approval risk (LOW, MEDIUM, HIGH) with the reasons |
| `asc_review_brief` | no | Changes since the live build, sensitive lines, live listing, current reviewer notes |
| `asc_review_notes` | yes (dry run by default) | The notes the App Review team reads |
| `asc_testflight` | yes (dry run by default) | Processing, What to Test, group, Beta App Review |
| `asc_external_first` | yes (dry run by default) | The App Store build into external TestFlight |
| `asc_submit_for_review` | yes (dry run by default, plus `confirm`) | App Store submit with the live listing |

The safety is in the server, not in the prompt: tools that change something run as a dry run unless the agent passes `dry_run: false`, and `asc_submit_for_review` also needs `confirm: "<version> (<build>)"`. The agent shows you the dry run, you say yes, it runs it.

`scripts/release.sh` is not an MCP tool on purpose: an archive takes minutes, and it commits and tags in your repo. Agents run it from the shell, after asking.

## The release reviewer

In Claude Code, copy the skill into your project or your user skills:

```bash
mkdir -p .claude/skills && cp -r /path/to/ship-ios/skills/release-review .claude/skills/
```

Then ask: "review the release before we submit 1.4.2". The agent runs `review-brief` (or the MCP tool), sorts every change, answers five questions about the listing (What's New, screenshots, description, privacy answers, age rating), drafts the reviewer notes, and stops for your yes. Other agents: point them at `skills/release-review/SKILL.md`; it is plain markdown.

The brief never prints the demo account's password, only whether it is set.

## Files

```
bin/ship-ios.js        CLI
bin/ship-ios-mcp.js    MCP server (stdio, no dependencies)
src/asc.js             App Store Connect client and commands
src/registry.js        RELEASES.md, one row per build
src/brief.js           review brief and reviewer notes
skills/release-review  the skill: read the release before Apple does
scripts/release.sh     cut a release as a commit
RULES.md               what we learned
AGENTS.md              the contract for coding agents
```

## License

MIT
