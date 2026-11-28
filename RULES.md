# Rules

What we learned shipping a version every few days. Each rule has the day it cost us something.

## The listing

1. **A fix release copies the live listing exactly.** Description, keywords, What's New, promo text, URLs and screenshots stay identical to the version they follow. Only the binary changes. *Why:* a new What's New on a fix release buried the one of the big release before it, which almost nobody had read. And a reviewer with no new copy has less to question. `ship-ios submit` does this by default (`--like` the live version).
2. **New What's New only for news.** When a release has features you want to announce, pass `--locale … --whats-new …` per language. Otherwise leave it.
3. **Describe what the user does, not how it is built.** If your app uses AI to generate content inside it, the store copy talks about what people get, not "AI builds apps". Copy that sounds like an app inside an app, or like a store of mini apps, invites questions under guidelines 2.5.2 and 4.7. Same for anything that reads like money or gambling (5.3), and for "beta" or "test" anywhere in the listing (2.2).
4. **Screenshots: every size, every locale, every one processed.** Apple copies the old screenshots into a new version, so any size you skip keeps the old set and shows on those phones. Upload the full set for each display size you support, in each locale. Then check each screenshot is `COMPLETE`: an upload that answered 200 can stay `UPLOAD_COMPLETE` and show an empty slot. `ship-ios screenshots` checks it, and `submit` runs it before sending.
5. **Screenshots show the real app.** A clean capture of the real screen beats any mockup.

## Before the first submit

6. **Audit the app against the guidelines once, code by code.** Before our first submit, an agent read the app and the guidelines side by side. It found what would have bounced us: no way to delete the account from inside the app (5.1.1(v)), no way to report content or block users in a chat app (1.2), privacy and terms URLs that returned 404, permission strings promising video when the app only took photos, a microphone permission for a button that did nothing, a test-only network setting in the release plist. Fix those once and they stay fixed.
7. **Give review a real way in.** A demo account with content in it, reachable without a code sent to a phone, written in the review notes, and a backend that stays up during review.

## Versions and builds

8. **A release is a commit.** The version and build live in the project file, bumped by the release command, committed and tagged (`ios/v1.4.2-88`). Never type them into Xcode. *Why:* a version bump that only lived in Xcode's working tree made every later archive ship the old number, and Apple rejected the upload.
9. **Xcode must not renumber.** Export with `manageAppVersionAndBuildNumber = false` (in the Organizer, uncheck "Manage Version and Build Number"). *Why:* Xcode bumped a build on upload and the number Apple had stopped matching the repo.
10. **Ask Apple for the highest build of this version** and start above it. Build numbers can repeat across versions, so ask per version.
11. **One row per build in `RELEASES.md`**: version, build, date, commit, state, notes. "Which build is Apple reviewing?" is answered from that file.
12. **Check the archive before it leaves the machine.** At least the version and build. Add your own: a key that must be in Info.plist, a debug-only symbol that must not be in the binary. *Why:* we once uploaded a build missing a required key because it was archived from a checkout without the secrets file.
13. **Semver means something.** Major: the product changes shape. Minor: a big release. Patch: fixes and in-between improvements. Decide before cutting, not after.

## TestFlight

14. **Every TestFlight build says what it is.** First line of What to Test: version, build and a name you recognize (`1.4.2 (88) · faster chat`). Then what changed since the last build, in lines that say what to test.
15. **Open the next beta train the moment you submit.** The first build of a version in an external group waits for Beta App Review, often hours. Later builds of the same version usually pass on their own. So when `1.4.2` goes to App Review, cut `1.4.3` to the external group right away (`scripts/release.sh --next-beta`). Its review runs while Apple reviews `1.4.2`. Still ask a human first: it is a cut.
16. **The App Store build goes to external TestFlight before the next version exists.** As soon as Apple has a build of `1.4.3`, it closes `1.4.2` and everything before it for external beta (422 «This version and prior versions are closed for beta review submission»). Run `ship-ios external-first` right after the submit. `release.sh` does it before cutting a new version.
17. **Apple reviews one build per version at a time** in Beta App Review. The next one waits as `READY_FOR_BETA_SUBMISSION` until the first is done; send it then.

## People

18. **Agents never submit to App Review on their own.** The submit, and releasing an approved version to the public, is a human's yes to that exact version and build. Agents prepare, dry-run, and ask.
19. **Agents never cut a version without being asked in those words.** "Get the next build ready" is not "cut 1.4.3". The one place an agent proposes a cut unprompted is the beta train in rule 15, and it still asks.
20. **Pulling a version from review is fine.** We pulled two in a month when we found a bug after submitting. Withdraw, fix, re-cut, resubmit. It costs a day, not a rejection.
