#!/usr/bin/env bash
# release.sh: cut an iOS release as a commit. Bump, tag, archive, check the
# archive, upload, log it in RELEASES.md and (optionally) send it to a
# TestFlight group. It never submits to App Review: that is `ship-ios submit`,
# and a human says yes first.
#
#   scripts/release.sh [--patch|--minor|--major|--no-bump|--version x.y.z] [--build N]
#                      [--upload] [--testflight GROUP [--notes "…"]]
#                      [--next-beta] [--plan] [--allow-dirty]
#
# Config (env, or the same asc.env the CLI reads):
#   IOS_PROJECT   path to App.xcodeproj           (required)
#   IOS_SCHEME    the scheme to archive           (required)
#   RELEASES_FILE default: RELEASES.md next to the project
#   TAG_PREFIX    default: ios/v                  → tags ios/v1.2.3-45
#   ASC_KEY_ID / ASC_ISSUER_ID / ASC_KEY_PATH / ASC_APP_ID  (see README)

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SHIP="node $HERE/bin/ship-ios.js"
ENV_FILE="${SHIP_IOS_ENV:-$HOME/.config/ship-ios/asc.env}"
# shellcheck disable=SC1090
if [[ -f "$ENV_FILE" ]]; then set -a; source "$ENV_FILE"; set +a; fi

die() { echo "release — $*" >&2; exit 1; }
log() { echo "release — $*" >&2; }

[[ -n "${IOS_PROJECT:-}" && -d "$IOS_PROJECT" ]] || die "set IOS_PROJECT to your .xcodeproj"
[[ -n "${IOS_SCHEME:-}" ]] || die "set IOS_SCHEME"
PBX="$IOS_PROJECT/project.pbxproj"
RELEASES_FILE="${RELEASES_FILE:-$(dirname "$IOS_PROJECT")/RELEASES.md}"
TAG_PREFIX="${TAG_PREFIX:-ios/v}"
REPO="$(git -C "$(dirname "$IOS_PROJECT")" rev-parse --show-toplevel)"

bump=patch version="" build="" upload=0 group="" notes="" next_beta=0 plan=0 allow_dirty=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --patch|--minor|--major) bump="${1#--}" ;;
    --no-bump) bump=none ;;
    --version) version="${2:?}"; shift ;;
    --build) build="${2:?}"; shift ;;
    --upload) upload=1 ;;
    --testflight) group="${2:?}"; upload=1; shift ;;
    --notes) notes="${2:?}"; shift ;;
    --next-beta) next_beta=1 ;;
    --plan) plan=1 ;;
    --allow-dirty) allow_dirty=1 ;;
    *) die "unknown flag $1" ;;
  esac
  shift
done

# One value per build setting across every target. A drifted extension
# version is exactly what App Store Connect rejects with a cryptic error.
setting() {
  local values
  values="$(grep -E "^\s*$1 = " "$PBX" | sed -E "s/.*$1 = ([^;]+);.*/\1/" | sort -u)"
  [[ -n "$values" ]] || die "$1 not found in $PBX"
  [[ "$(printf '%s\n' "$values" | wc -l | tr -d ' ')" == 1 ]] || die "$1 differs between targets ($(echo $values)); align them first"
  printf '%s' "$values"
}
bump_version() {
  local IFS=. a b c; read -r a b c <<< "$1"
  case "$2" in patch) c=$((c+1));; minor) b=$((b+1)); c=0;; major) a=$((a+1)); b=0; c=0;; none) ;; esac
  printf '%s.%s.%s' "$a" "$b" "$c"
}
version_gt() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" == "$1" ]]; }
last_tag() { git -C "$REPO" tag -l "${TAG_PREFIX}${1}-*" | awk -F- '{print $NF"\t"$0}' | sort -n | tail -n1 | cut -f2; }
changes_since() {
  git -C "$REPO" log --no-merges --format='%s' "$1..HEAD" -- "$(dirname "$IOS_PROJECT")" \
    | grep -v -E '^chore.*release ' | sed -E 's/^[a-z]+(\([^)]*\))?!?: //' || true
}

cur_version="$(setting MARKETING_VERSION)"
cur_build="$(setting CURRENT_PROJECT_VERSION)"

# --next-beta: right after a version goes to App Review, open the next patch
# version in external TestFlight so its (slow) first Beta App Review runs now.
if [[ "$next_beta" -eq 1 ]]; then
  [[ -z "$version" ]] || die "--next-beta picks the version itself (patch +1)"
  bump=patch group="${group:-${SHIP_IOS_EXTERNAL_GROUP:-External}}" upload=1
fi

# A release maps to a commit.
if [[ "$allow_dirty" -eq 0 ]] && ! git -C "$REPO" diff --quiet HEAD --; then
  die "uncommitted changes; commit or discard them first (--allow-dirty overrides)"
fi

new_version="${version:-$(bump_version "$cur_version" "$bump")}"

# The live App Store version is a floor (an approved, unreleased one can sit above it).
live="$(curl -fsS --max-time 8 "https://itunes.apple.com/lookup?id=${ASC_APP_ID:-0}" 2>/dev/null \
  | python3 -c 'import sys,json; r=json.load(sys.stdin).get("results",[]); print(r[0]["version"] if r else "")' 2>/dev/null || true)"
if [[ -n "$live" && "$bump" != none ]] && ! version_gt "$new_version" "$live"; then
  die "$new_version is not above the live version $live"
fi

# Build number: above what Apple has for this version, and above the project.
if [[ -z "$build" ]]; then
  apple_max="$($SHIP max-build --version "$new_version" 2>/dev/null || echo 0)"
  build=$(( (apple_max > cur_build ? apple_max : cur_build) + 1 ))
fi
tag="${TAG_PREFIX}${new_version}-${build}"
if git -C "$REPO" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then die "tag $tag already exists"; fi

if [[ -z "$notes" && "$next_beta" -eq 1 ]]; then
  from="$(last_tag "$cur_version")"
  ch=""; if [[ -n "$from" ]]; then ch="$(changes_since "$from")"; fi
  notes="$new_version ($build) · opens the $new_version beta train"
  if [[ -n "$ch" ]]; then notes+=$'\n'"Everything in $cur_version and:"$'\n'"$(printf '%s\n' "$ch" | sed 's/^/- /')"; fi
fi

log "plan: $cur_version ($cur_build) → $new_version ($build), tag $tag${group:+, TestFlight '$group'}"
if [[ -n "$notes" ]]; then log "What to Test:"; printf '%s\n' "$notes" | sed 's/^/    /' >&2; fi
if [[ "$plan" -eq 1 ]]; then log "--plan: nothing changed"; exit 0; fi

# Before a new version reaches Apple, the App Store build of the current one
# goes to external TestFlight: afterwards Apple closes it for beta for good.
if [[ "$new_version" != "$cur_version" && "$upload" -eq 1 ]]; then
  $SHIP external-first || die "the App Store build could not enter external TestFlight; fix that first"
fi

# 1. The bump is a commit and a tag.
sed -i '' -E "s/(MARKETING_VERSION = )[^;]+;/\1${new_version};/; s/(CURRENT_PROJECT_VERSION = )[^;]+;/\1${build};/" "$PBX"
[[ "$(setting MARKETING_VERSION)" == "$new_version" && "$(setting CURRENT_PROJECT_VERSION)" == "$build" ]] || die "version rewrite failed"
$SHIP registry add "$RELEASES_FILE" "$new_version" "$build" "—" cut
git -C "$REPO" add "$PBX" "$RELEASES_FILE"
git -C "$REPO" commit -q -m "chore(ios): release $new_version ($build)"
commit="$(git -C "$REPO" rev-parse --short=8 HEAD)"
git -C "$REPO" tag "$tag"
log "commit $commit, tag $tag"

# 2. Archive with the API key (no Xcode account in the keychain needed).
auth=()
if [[ -n "${ASC_KEY_ID:-}" ]]; then
  key="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
  auth=(-authenticationKeyPath "$key" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi
out="$(mktemp -d "${TMPDIR:-/tmp}/ship-ios.XXXXXX")"
archive="$out/$IOS_SCHEME.xcarchive"
xcodebuild -project "$IOS_PROJECT" -scheme "$IOS_SCHEME" -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$archive" -allowProvisioningUpdates ${auth[@]+"${auth[@]}"} archive

# 3. Check what you archived before it leaves the machine.
av="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' "$archive/Info.plist")"
ab="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$archive/Info.plist")"
[[ "$av" == "$new_version" && "$ab" == "$build" ]] || die "archive says $av ($ab), expected $new_version ($build)"
log "archive verified: $av ($ab)"
# Add your own checks here: a required key in Info.plist, a debug-only symbol
# that must not ship (grep -a the .app), the right push environment.

if [[ "$upload" -eq 0 ]]; then
  $SHIP registry add "$RELEASES_FILE" "$new_version" "$build" "$commit" archived
  git -C "$REPO" commit -q -am "chore(ios): registry $new_version ($build)"
  log "archived at $archive (no --upload)"; exit 0
fi

# 4. Upload. Xcode must not renumber the build: the number is the commit's.
team="$(setting DEVELOPMENT_TEAM)"
cat > "$out/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>${team}</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$out/ExportOptions.plist" \
  -exportPath "$out" -allowProvisioningUpdates ${auth[@]+"${auth[@]}"}
log "uploaded $new_version ($build); Apple processes it in ~10 min"

# 5. TestFlight: wait for processing, What to Test, group, Beta App Review.
if [[ -n "$group" ]]; then
  $SHIP testflight --version "$new_version" --build "$build" --group "$group" ${notes:+--notes "$notes"}
fi
$SHIP registry add "$RELEASES_FILE" "$new_version" "$build" "$commit" uploaded "$(printf '%s' "$notes" | head -n1)"
git -C "$REPO" commit -q -am "chore(ios): registry $new_version ($build)"
log "done. Push when happy: git push origin HEAD $tag"
