// review-brief: everything an agent needs to review a release before Apple
// does, in one markdown document. Read-only: git on your machine, GETs to
// App Store Connect. The agent reads it with skills/release-review/SKILL.md and
// decides whether the store listing has to change and what to tell the reviewer.

import { execFileSync } from "node:child_process";
import { client } from "./asc.js";

const git = (repo, args) => {
  try { return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim(); }
  catch { return ""; }
};

// Files whose changes Apple cares about: permissions, entitlements, privacy
// manifest, background modes, URL schemes, associated domains.
const SENSITIVE = /(Info\.plist|\.entitlements|PrivacyInfo\.xcprivacy|InfoPlist\.strings)$/;
const PERMISSION_KEY = /<key>(NS[A-Za-z]+UsageDescription|UIBackgroundModes|NSAppTransportSecurity|LSApplicationQueriesSchemes|CFBundleURLTypes|ITSAppUsesNonExemptEncryption)<\/key>|com\.apple\.developer\.[a-z.-]+|NSPrivacy[A-Za-z]+/;

function lastTag(repo, prefix, version) {
  const tags = git(repo, ["tag", "-l", `${prefix}${version}-*`]).split("\n").filter(Boolean);
  return tags.sort((a, b) => Number(a.split("-").pop()) - Number(b.split("-").pop())).pop() || "";
}

export async function reviewBrief({ repo = process.cwd(), path = ".", since = "", to = "HEAD", tagPrefix = process.env.TAG_PREFIX || "ios/v", maxDiffLines = 400, c = client(), log = console.log } = {}) {
  // 1. What Apple has live, and its listing.
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=10&filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState,releaseType`)).data;
  const live = vs.find((v) => v.attributes.appStoreState === "READY_FOR_SALE");
  if (!live) throw new Error("no live version to compare with");
  const liveVersion = live.attributes.versionString;
  const locs = (await c.api("GET", `/v1/appStoreVersions/${live.id}/appStoreVersionLocalizations?limit=50`)).data;
  let detail = null;
  try { detail = (await c.api("GET", `/v1/appStoreVersions/${live.id}/appStoreReviewDetail`)).data; } catch (e) { if (e.status !== 404) throw e; }

  // 2. What changed in the code since the live build.
  const from = since || lastTag(repo, tagPrefix, liveVersion);
  if (!from) throw new Error(`no tag ${tagPrefix}${liveVersion}-* in ${repo}; pass --since <ref> (the commit Apple has live)`);
  const range = `${from}..${to}`;
  const commits = git(repo, ["log", "--no-merges", "--format=- %s", range, "--", path]);
  const stat = git(repo, ["diff", "--stat=120", range, "--", path]);
  const files = git(repo, ["diff", "--name-only", range, "--", path]).split("\n").filter(Boolean);
  const sensitive = files.filter((f) => SENSITIVE.test(f));
  const sensitiveDiff = sensitive.length ? git(repo, ["diff", "-U2", range, "--", ...sensitive]) : "";
  const flagged = sensitiveDiff.split("\n").filter((l) => /^[+-][^+-]/.test(l) && PERMISSION_KEY.test(l));
  let diff = git(repo, ["diff", "-U1", "--diff-filter=AM", range, "--", path]).split("\n");
  const truncated = diff.length > maxDiffLines;
  diff = diff.slice(0, maxDiffLines);

  // 3. The brief.
  const out = [];
  const p = (s = "") => out.push(s);
  p(`# Release review brief`);
  p();
  p(`Live on the App Store: **${liveVersion}** (${live.attributes.releaseType}). Code compared: \`${range}\` in \`${path}\`, ${files.length} files changed.`);
  p();
  p(`## Commits since the live build`);
  p(commits || "_none_");
  p();
  p(`## Files`);
  p("```");
  p(stat || "no changes");
  p("```");
  p();
  p(`## Changes Apple looks at first`);
  if (!sensitive.length) p("No Info.plist, entitlements or privacy manifest changed.");
  else {
    p(`Changed: ${sensitive.map((f) => `\`${f}\``).join(", ")}`);
    p(flagged.length ? "Permission, entitlement or privacy lines added or removed:" : "No permission or entitlement keys in the changed lines.");
    if (flagged.length) { p("```diff"); flagged.forEach((l) => p(l.trim())); p("```"); }
  }
  p();
  p(`## The live listing (${liveVersion})`);
  for (const l of locs) {
    const a = l.attributes;
    p(`### ${a.locale}`);
    p(`- **What's New:** ${a.whatsNew ? a.whatsNew.replace(/\n+/g, " / ") : "_empty_"}`);
    p(`- **Promotional text:** ${a.promotionalText || "_empty_"}`);
    p(`- **Keywords:** ${a.keywords || "_empty_"}`);
    p(`- **Description:**`);
    p();
    p((a.description || "_empty_").split("\n").map((x) => `> ${x}`).join("\n"));
    p();
  }
  p(`## App Review information (${liveVersion})`);
  if (!detail) p("_none set_");
  else {
    const d = detail.attributes;
    // Never print the demo password: only whether there is one.
    p(`- Demo account: ${d.demoAccountRequired ? (d.demoAccountName && d.demoAccountPassword ? "required and set" : "REQUIRED BUT MISSING") : "not required"}`);
    p(`- Contact: ${d.contactFirstName || d.contactEmail ? "set" : "missing"}`);
    p(`- Notes to the reviewer:`);
    p();
    p((d.notes || "_empty_").split("\n").map((x) => `> ${x}`).join("\n"));
  }
  p();
  p(`## Diff (added and modified files${truncated ? `, first ${maxDiffLines} lines` : ""})`);
  p("```diff");
  diff.forEach((l) => p(l));
  p("```");
  if (truncated) p(`_Truncated. Read more with \`git -C ${repo} diff ${range} -- <file>\`._`);
  const text = out.join("\n");
  log(text);
  return text;
}

// Write the notes the App Review team reads for a version (App Store Connect ›
// the version › App Review Information › Notes). Dry run unless dryRun=false.
export async function reviewNotes({ version, notes, dryRun = true, c = client(), log = console.log }) {
  if (!/^\d+\.\d+\.\d+$/.test(version || "")) throw new Error("review-notes: version x.y.z is required");
  if (!notes) throw new Error("review-notes: notes are required");
  if (notes.length > 4000) throw new Error(`review-notes: ${notes.length} characters; Apple allows 4000`);
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=50&filter[platform]=IOS&filter[versionString]=${version}`)).data;
  if (!vs.length) throw new Error(`no App Store version ${version} (create it with submit --no-submit first)`);
  const v = vs[0];
  let detail = null;
  try { detail = (await c.api("GET", `/v1/appStoreVersions/${v.id}/appStoreReviewDetail`)).data; } catch (e) { if (e.status !== 404) throw e; }
  if (dryRun) { log(`[dry-run] would ${detail ? "update" : "create"} the review notes of ${version}:\n${notes}`); return; }
  if (detail) await c.api("PATCH", `/v1/appStoreReviewDetails/${detail.id}`, { data: { type: "appStoreReviewDetails", id: detail.id, attributes: { notes } } });
  else await c.api("POST", "/v1/appStoreReviewDetails", { data: { type: "appStoreReviewDetails", attributes: { notes }, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: v.id } } } } });
  log(`review notes of ${version} ${detail ? "updated" : "created"}`);
}

// ---------------------------------------------------------------------------
// preflight: the same checks the reviewer skill starts from, as a verdict.
// Read-only. Risk is LOW when nothing Apple looks at changed, MEDIUM when a
// permission, entitlement, privacy line or the listing changed (explain it in
// the reviewer notes), HIGH when something is missing (screenshots, demo
// account, notes on a version that changed sensitive things).
// ---------------------------------------------------------------------------

const STORE_TEXT = ["description", "keywords", "whatsNew", "promotionalText", "marketingUrl", "supportUrl"];
const STATE_WORDS = { PREPARE_FOR_SUBMISSION: "not submitted yet", WAITING_FOR_REVIEW: "waiting for review", IN_REVIEW: "in review", PENDING_DEVELOPER_RELEASE: "approved", READY_FOR_SALE: "live" };

export async function preflight({ version, repo = process.cwd(), path = ".", since = "", to = "HEAD", tagPrefix = process.env.TAG_PREFIX || "ios/v", c = client(), log = console.log }) {
  if (!/^\d+\.\d+\.\d+$/.test(version || "")) throw new Error("preflight: version x.y.z is required");
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=20&filter[platform]=IOS&include=build&fields[appStoreVersions]=versionString,appStoreState,build&fields[builds]=version`)).data;
  const cur = vs.find((v) => v.attributes.versionString === version);
  if (!cur) throw new Error(`no App Store version ${version}`);
  const live = vs.find((v) => v.attributes.appStoreState === "READY_FOR_SALE" && v.id !== cur.id);
  if (!live) throw new Error("no live version to compare with");
  const lv = live.attributes.versionString;
  let build = "";
  try { build = (await c.api("GET", `/v1/appStoreVersions/${cur.id}/build?fields[builds]=version`)).data?.attributes?.version || ""; } catch {}

  // When it was sent.
  let sent = "";
  try {
    const rs = (await c.api("GET", `/v1/reviewSubmissions?filter[app]=${c.appId}&filter[platform]=IOS&limit=20&include=appStoreVersionForReview&fields[reviewSubmissions]=submittedDate,appStoreVersionForReview`)).data
      .filter((r) => r.relationships?.appStoreVersionForReview?.data?.id === cur.id && r.attributes.submittedDate)
      .sort((a, b) => b.attributes.submittedDate.localeCompare(a.attributes.submittedDate))[0];
    if (rs) {
      const h = Math.round((Date.now() - Date.parse(rs.attributes.submittedDate)) / 3_600_000);
      sent = ` · submitted ${h < 48 ? `${h}h` : `${Math.round(h / 24)}d`} ago`;
    }
  } catch {}

  const checks = [];
  const ok = (text) => checks.push({ level: 0, text });
  const warn = (text) => checks.push({ level: 1, text });
  const bad = (text) => checks.push({ level: 2, text });

  // Code.
  const from = since || lastTag(repo, tagPrefix, lv);
  if (!from) warn(`no tag for ${lv} in the repo; code not compared (pass --since)`);
  else {
    const range = `${from}..${to}`;
    const commits = git(repo, ["rev-list", "--count", "--no-merges", range, "--", path]) || "0";
    const files = git(repo, ["diff", "--name-only", range, "--", path]).split("\n").filter(Boolean);
    ok(`${commits} commits, ${files.length} files since ${lv} (live)`);
    const sensitive = files.filter((f) => SENSITIVE.test(f));
    const lines = sensitive.length ? git(repo, ["diff", "-U0", range, "--", ...sensitive]).split("\n").filter((l) => /^[+-][^+-]/.test(l) && PERMISSION_KEY.test(l)) : [];
    if (lines.length) warn(`${lines.length} permission/entitlement/privacy lines changed: explain them in the reviewer notes`);
    else ok("no new permissions, entitlements or privacy changes");
  }

  // Listing.
  const locs = async (id) => (await c.api("GET", `/v1/appStoreVersions/${id}/appStoreVersionLocalizations?limit=50`)).data;
  const [curL, liveL] = await Promise.all([locs(cur.id), locs(live.id)]);
  const diffs = [];
  for (const l of curL) {
    const p = liveL.find((x) => x.attributes.locale === l.attributes.locale);
    if (!p) { diffs.push(`${l.attributes.locale} is new`); continue; }
    for (const f of STORE_TEXT) if ((l.attributes[f] || "") !== (p.attributes[f] || "")) diffs.push(`${l.attributes.locale} ${f}`);
  }
  if (!diffs.length) ok(`store listing identical to ${lv}`);
  else warn(`listing changed vs ${lv}: ${diffs.join(", ")}`);

  // Screenshots.
  let total = 0, done = 0, empty = 0;
  for (const l of curL) {
    const sets = (await c.api("GET", `/v1/appStoreVersionLocalizations/${l.id}/appScreenshotSets?limit=50`)).data;
    if (!sets.length) empty++;
    for (const s of sets) {
      const shots = (await c.api("GET", `/v1/appScreenshotSets/${s.id}/appScreenshots?limit=50&fields[appScreenshots]=assetDeliveryState`)).data;
      total += shots.length;
      done += shots.filter((x) => x.attributes.assetDeliveryState?.state === "COMPLETE").length;
    }
  }
  if (empty || !total) bad(`screenshots missing in ${empty || curL.length} locale(s)`);
  else if (done < total) bad(`${total - done} of ${total} screenshots not processed`);
  else ok(`${total}/${total} screenshots processed`);

  // Review information.
  let d = null;
  try { d = (await c.api("GET", `/v1/appStoreVersions/${cur.id}/appStoreReviewDetail`)).data?.attributes; } catch {}
  const demo = !d?.demoAccountRequired || (d.demoAccountName && d.demoAccountPassword);
  const notes = Boolean(d?.notes?.trim());
  if (!demo) bad("demo account required but missing");
  if (!notes && checks.some((x) => x.level === 1)) bad("something sensitive changed and there are no reviewer notes");
  if (demo && notes) ok("demo account set, reviewer notes written");
  else if (demo) warn("no reviewer notes");

  const worst = Math.max(...checks.map((x) => x.level));
  const risk = ["LOW", "MEDIUM", "HIGH"][worst];
  log(`  ${version}${build ? ` (${build})` : ""}   ${STATE_WORDS[cur.attributes.appStoreState] || cur.attributes.appStoreState.toLowerCase()}${sent}`);
  log("");
  for (const x of checks) log(`  ${["✓", "!", "✗"][x.level]} ${x.text}`);
  log("");
  log(`  approval risk: ${risk}`);
  return { risk, checks };
}
