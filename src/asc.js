// App Store Connect API client and the release commands built on it.
// No dependencies: Node 18+ (global fetch) signs the ES256 JWT with node:crypto.
//
// Every command takes a `log` function, so the same code prints in the CLI and
// returns text in the MCP server. Errors are thrown, never process.exit'ed.

import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { homedir } from "node:os";

const API = "https://api.appstoreconnect.apple.com";

// ---------------------------------------------------------------------------
// Credentials. Never inside the repo. Read in this order:
//   1. env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, ASC_APP_ID
//   2. the file in SHIP_IOS_ENV, or ~/.config/ship-ios/asc.env (KEY=value lines)
// ASC_KEY_PATH defaults to ~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8,
// the folder Xcode and altool already look in.
// ---------------------------------------------------------------------------

export function config() {
  const file = process.env.SHIP_IOS_ENV || join(homedir(), ".config", "ship-ios", "asc.env");
  const fromFile = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z_]+)=(.*)$/);
      if (m) fromFile[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  const get = (k) => process.env[k] || fromFile[k] || "";
  const keyId = get("ASC_KEY_ID");
  const issuer = get("ASC_ISSUER_ID");
  const appId = get("ASC_APP_ID");
  let keyPath = get("ASC_KEY_PATH") || (keyId ? join(homedir(), ".appstoreconnect", "private_keys", `AuthKey_${keyId}.p8`) : "");
  if (keyPath.startsWith("~/")) keyPath = join(homedir(), keyPath.slice(2));
  if (keyPath && !isAbsolute(keyPath)) keyPath = join(process.cwd(), keyPath);
  const missing = [];
  if (!keyId) missing.push("ASC_KEY_ID");
  if (!issuer) missing.push("ASC_ISSUER_ID");
  if (!appId) missing.push("ASC_APP_ID");
  if (!keyPath || !existsSync(keyPath)) missing.push(`the .p8 key (looked for ${keyPath || "ASC_KEY_PATH"})`);
  if (missing.length) throw new Error(`missing ${missing.join(", ")}. See README › Set up your key (looked in env and ${file})`);
  return { keyId, issuer, keyPath, appId, externalGroup: get("SHIP_IOS_EXTERNAL_GROUP") || "External" };
}

let cached = null;
function jwt(cfg) {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 60 > now) return cached.token;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const exp = now + 15 * 60;
  const head = b64({ alg: "ES256", kid: cfg.keyId, typ: "JWT" });
  const body = b64({ iss: cfg.issuer, iat: now, exp, aud: "appstoreconnect-v1" });
  const key = createPrivateKey(readFileSync(cfg.keyPath));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  cached = { token: `${head}.${body}.${sig}`, exp };
  return cached.token;
}

export function client(cfg = config()) {
  async function api(method, path, body) {
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${jwt(cfg)}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = new Error(`${method} ${path.split("?")[0]} → ${res.status} ${json.errors?.[0]?.detail || json.errors?.[0]?.title || text}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }
  return { api, cfg, appId: cfg.appId };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const need = (cond, msg) => { if (!cond) throw new Error(msg); };

export function bumpVersion(v, kind = "patch") {
  let [major, minor, patch] = v.split(".").map((n) => Number(n) || 0);
  if (kind === "patch") patch++;
  else if (kind === "minor") { minor++; patch = 0; }
  else if (kind === "major") { major++; minor = 0; patch = 0; }
  else throw new Error(`bump: patch | minor | major (got ${kind})`);
  return `${major}.${minor}.${patch}`;
}

// ---------------------------------------------------------------------------
// status: App Store versions and the latest builds with their TestFlight state.
// ---------------------------------------------------------------------------

export async function status({ c = client(), log = console.log } = {}) {
  const v = await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=5&filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState,createdDate`);
  log("App Store versions:");
  for (const x of v.data) log(`  ${x.attributes.versionString}  ${x.attributes.appStoreState}  created ${x.attributes.createdDate.slice(0, 10)}`);
  const b = await c.api("GET", `/v1/builds?filter[app]=${c.appId}&sort=-uploadedDate&limit=8&include=preReleaseVersion,buildBetaDetail` +
    `&fields[builds]=version,processingState,expired,uploadedDate,preReleaseVersion,buildBetaDetail` +
    `&fields[preReleaseVersions]=version&fields[buildBetaDetails]=externalBuildState`);
  const inc = Object.fromEntries((b.included || []).map((i) => [`${i.type}:${i.id}`, i.attributes]));
  log("Latest builds:");
  for (const x of b.data) {
    const pre = inc[`preReleaseVersions:${x.relationships.preReleaseVersion.data?.id}`]?.version ?? "?";
    const ext = inc[`buildBetaDetails:${x.relationships.buildBetaDetail.data?.id}`]?.externalBuildState ?? "";
    log(`  ${pre} (${x.attributes.version})  ${x.attributes.processingState}${x.attributes.expired ? "  EXPIRED" : ""}${ext ? `  external: ${ext}` : ""}  ${x.attributes.uploadedDate.slice(0, 16)}`);
  }
}

// Every App Store version, newest first, with the day it was created and its state.
export async function versions({ c = client(), log = console.log } = {}) {
  const v = await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=200&filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState,createdDate`);
  for (const x of v.data) log(`  ${x.attributes.versionString.padEnd(8)}  ${x.attributes.createdDate.slice(0, 10)}  ${x.attributes.appStoreState}`);
}

// cadence: how often Apple approved a version in a month (YYYY-MM, default
// this month), dated by when each version was created in App Store Connect.
export async function cadence({ month = new Date().toISOString().slice(0, 7), c = client(), log = console.log } = {}) {
  need(/^\d{4}-\d{2}$/.test(month), "cadence: month is YYYY-MM");
  const v = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=200&filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState,createdDate`)).data
    .map((x) => ({ v: x.attributes.versionString, s: x.attributes.appStoreState, d: x.attributes.createdDate.slice(0, 10) }))
    .filter((x) => x.d.startsWith(month))
    .sort((a, b) => a.d.localeCompare(b.d));
  const APPROVED = ["READY_FOR_SALE", "REPLACED_WITH_NEW_VERSION", "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_APP_STORE", "READY_FOR_DISTRIBUTION"];
  const REJECTED = ["REJECTED", "METADATA_REJECTED", "INVALID_BINARY"];
  const fmt = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" }).toLowerCase();
  let prev = null;
  const approved = [];
  for (const x of v) {
    const ok = APPROVED.includes(x.s);
    const gap = ok && prev ? `+${Math.round((Date.parse(x.d) - Date.parse(prev)) / 86_400_000)}d` : "";
    const mark = ok ? "✓" : REJECTED.includes(x.s) ? "✗" : "…";
    log(`  ${mark} ${x.v.padEnd(7)} ${fmt(x.d)}  ${ok ? gap : x.s.toLowerCase().replace(/_/g, " ")}`);
    if (ok) { approved.push(x.d); prev = x.d; }
  }
  const rejected = v.filter((x) => REJECTED.includes(x.s)).length;
  const span = approved.length > 1 ? (Date.parse(approved.at(-1)) - Date.parse(approved[0])) / 86_400_000 / (approved.length - 1) : 0;
  log("");
  log(`  ${approved.length} approved · ${rejected} rejected${span ? ` · one every ${span.toFixed(1)} days` : ""}`);
}

// Review history: when each version was sent to App Review and how it ended.
export async function history({ c = client(), log = console.log } = {}) {
  const rs = await c.api("GET", `/v1/reviewSubmissions?filter[app]=${c.appId}&filter[platform]=IOS&limit=100&include=appStoreVersionForReview` +
    `&fields[reviewSubmissions]=submittedDate,state,appStoreVersionForReview&fields[appStoreVersions]=versionString,appStoreState`);
  const inc = Object.fromEntries((rs.included || []).map((x) => [x.id, x.attributes]));
  const rows = rs.data
    .filter((r) => r.attributes.submittedDate)
    .map((r) => ({ date: r.attributes.submittedDate, state: r.attributes.state, v: inc[r.relationships?.appStoreVersionForReview?.data?.id] }))
    .sort((a, b) => a.date.localeCompare(b.date));
  log("Sent to App Review (oldest first):");
  for (const r of rows) log(`  ${r.date.slice(0, 16).replace("T", " ")}  ${r.v?.versionString ?? "?"}  submission ${r.state}  version now ${r.v?.appStoreState ?? "?"}`);
}

// Highest build number Apple has, for one version or the whole app. Build
// numbers can repeat across versions, so ask per version. 0 when there is none.
export async function maxBuild({ version = "", c = client() } = {}) {
  need(!version || VERSION_RE.test(version), "max-build: version is x.y.z");
  const b = await c.api("GET", `/v1/builds?filter[app]=${c.appId}${version ? `&filter[preReleaseVersion.version]=${version}` : ""}&limit=200&fields[builds]=version`);
  return b.data.reduce((m, x) => Math.max(m, Number.parseInt(x.attributes.version, 10) || 0), 0);
}

async function findBuild(c, version, build) {
  const r = await c.api("GET", `/v1/builds?filter[app]=${c.appId}&filter[version]=${build}&filter[preReleaseVersion.version]=${version}` +
    `&fields[builds]=version,processingState,expired,usesNonExemptEncryption`);
  need(r.data.length <= 1, `more than one build ${version} (${build}) at Apple`);
  return r.data[0];
}

// ---------------------------------------------------------------------------
// testflight: wait for processing, write What to Test, add to a group and, for
// an external group, submit to Beta App Review.
// ---------------------------------------------------------------------------

export async function testflight({ version, build, group = "", notes = "", locale = "en-US", submit = true, waitMinutes = 30, dryRun = false, c = client(), log = console.log }) {
  need(VERSION_RE.test(version || ""), "testflight: version x.y.z is required");
  need(/^\d+$/.test(String(build || "")), "testflight: build N is required");
  const label = `${version} (${build})`;
  const dry = (what) => log(`[dry-run] would ${what}`);

  // 1. The build exists and Apple finished processing it.
  const deadline = Date.now() + waitMinutes * 60_000;
  let b = await findBuild(c, version, build);
  while (!b || b.attributes.processingState === "PROCESSING") {
    if (dryRun) break;
    need(Date.now() < deadline, `${label} is ${b ? "still processing" : "not at Apple yet"} after ${waitMinutes} min; run it again later`);
    log(`${label} ${b ? "processing" : "not visible yet"}; checking again in 30 s`);
    await sleep(30_000);
    b = await findBuild(c, version, build);
  }
  need(b, `${label} is not at Apple (upload it first)`);
  need(b.attributes.processingState === "VALID", `${label} is ${b.attributes.processingState}, not VALID`);
  need(!b.attributes.expired, `${label} is expired`);
  log(`${label} is processed (VALID)`);

  // 2. Export compliance, only when Apple left it empty. Declare
  // ITSAppUsesNonExemptEncryption in Info.plist and this never runs.
  if (b.attributes.usesNonExemptEncryption == null) {
    if (dryRun) dry("set usesNonExemptEncryption=false");
    else {
      await c.api("PATCH", `/v1/builds/${b.id}`, { data: { type: "builds", id: b.id, attributes: { usesNonExemptEncryption: false } } });
      log("export compliance set (no non-exempt encryption)");
    }
  }

  // 3. What to Test. First line = a name a tester recognizes; then what changed.
  if (notes) {
    const locs = await c.api("GET", `/v1/builds/${b.id}/betaBuildLocalizations`);
    const existing = locs.data.find((l) => l.attributes.locale === locale);
    if (dryRun) dry(`${existing ? "update" : "add"} What to Test (${locale}): ${JSON.stringify(notes)}`);
    else if (existing) {
      await c.api("PATCH", `/v1/betaBuildLocalizations/${existing.id}`, { data: { type: "betaBuildLocalizations", id: existing.id, attributes: { whatsNew: notes } } });
      log(`What to Test updated (${locale})`);
    } else {
      await c.api("POST", "/v1/betaBuildLocalizations", {
        data: { type: "betaBuildLocalizations", attributes: { locale, whatsNew: notes }, relationships: { build: { data: { type: "builds", id: b.id } } } },
      });
      log(`What to Test added (${locale})`);
    }
  }

  if (!group) { log(`${label} is ready in TestFlight (pass a group to add it to one)`); return; }

  // 4. The group.
  const g = await c.api("GET", `/v1/apps/${c.appId}/betaGroups?limit=200&fields[betaGroups]=name,isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled,publicLink`);
  const grp = g.data.find((x) => x.attributes.name === group);
  need(grp, `no TestFlight group named '${group}' (have: ${g.data.map((x) => x.attributes.name).join(", ")})`);
  const external = !grp.attributes.isInternalGroup;
  if (dryRun) dry(`add ${label} to ${external ? "external" : "internal"} group '${group}'`);
  else {
    try {
      await c.api("POST", `/v1/betaGroups/${grp.id}/relationships/builds`, { data: [{ type: "builds", id: b.id }] });
      log(`${label} added to '${group}'`);
    } catch (e) {
      if (!external && grp.attributes.hasAccessToAllBuilds) log(`'${group}' sees every build; ${label} is in it`);
      else if (e.status !== 409) throw e;
      else log(`${label} was already in '${group}'`);
    }
  }

  // 5. Beta App Review: external testers only get it after Apple approves.
  if (!external) return;
  if (!submit) { log("external group: not submitted to Beta App Review"); return; }
  const before = await c.api("GET", `/v1/builds/${b.id}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`);
  const stateBefore = before.data.attributes.externalBuildState;
  if (["WAITING_FOR_BETA_REVIEW", "IN_BETA_REVIEW", "BETA_APPROVED", "IN_BETA_TESTING"].includes(stateBefore)) {
    log(`${label} needs no Beta App Review submission (external state: ${stateBefore})`);
  } else if (dryRun) dry(`submit ${label} to Beta App Review`);
  else {
    try {
      await c.api("POST", "/v1/betaAppReviewSubmissions", { data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type: "builds", id: b.id } } } } });
      log(`${label} submitted to Beta App Review`);
    } catch (e) {
      if (e.status !== 409) throw e;
      log(`${label} was already submitted to Beta App Review (Apple reviews one build per version at a time; the next one goes after)`);
    }
  }
  if (!dryRun) {
    const d = await c.api("GET", `/v1/builds/${b.id}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`);
    log(`external state: ${d.data.attributes.externalBuildState}${grp.attributes.publicLinkEnabled && grp.attributes.publicLink ? ` · public link ${grp.attributes.publicLink}` : ""}`);
  }
}

// ---------------------------------------------------------------------------
// screenshots: every screenshot of a version, per locale and display size,
// must be COMPLETE. An upload that answered 200 can sit in UPLOAD_COMPLETE
// forever, and App Store Connect shows an empty slot with a cloud.
// ---------------------------------------------------------------------------

export async function screenshots({ version, c = client(), log = console.log }) {
  need(VERSION_RE.test(version || ""), "screenshots: version x.y.z is required");
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=50&filter[platform]=IOS&filter[versionString]=${version}`)).data;
  need(vs.length, `no App Store version ${version}`);
  const problems = [];
  const locs = (await c.api("GET", `/v1/appStoreVersions/${vs[0].id}/appStoreVersionLocalizations?limit=50`)).data;
  for (const l of locs) {
    const sets = (await c.api("GET", `/v1/appStoreVersionLocalizations/${l.id}/appScreenshotSets?limit=50`)).data;
    if (!sets.length) problems.push(`${l.attributes.locale}: no screenshots at all`);
    for (const s of sets) {
      const shots = (await c.api("GET", `/v1/appScreenshotSets/${s.id}/appScreenshots?limit=50&fields[appScreenshots]=fileName,assetDeliveryState`)).data;
      const done = shots.filter((x) => x.attributes.assetDeliveryState?.state === "COMPLETE").length;
      log(`  ${l.attributes.locale}  ${s.attributes.screenshotDisplayType}  ${done}/${shots.length} COMPLETE`);
      if (!shots.length) problems.push(`${l.attributes.locale} ${s.attributes.screenshotDisplayType}: empty set`);
      else if (done < shots.length) problems.push(`${l.attributes.locale} ${s.attributes.screenshotDisplayType}: ${shots.length - done} not processed (delete and upload again)`);
    }
  }
  if (problems.length) throw new Error(`screenshots of ${version} are not ready:\n  ${problems.join("\n  ")}`);
  log(`screenshots of ${version}: all processed`);
}

// ---------------------------------------------------------------------------
// submit: App Store review for a version whose listing is the same as another
// one (by default the live one). Creates the version if missing, copies the
// texts, assigns the build, keeps the release type, checks the screenshots and
// submits. New What's New only when you pass it.
// ---------------------------------------------------------------------------

const STORE_FIELDS = ["description", "keywords", "whatsNew", "promotionalText", "marketingUrl", "supportUrl"];

export async function submit({ version, build, like = "", release = "", whatsNew = {}, send = true, dryRun = false, c = client(), log = console.log }) {
  need(VERSION_RE.test(version || ""), "submit: version x.y.z is required");
  need(/^\d+$/.test(String(build || "")), "submit: build N is required");
  need(!like || VERSION_RE.test(like), "submit: like is x.y.z");
  need(!release || ["manual", "after-approval"].includes(release), "submit: release is manual | after-approval");
  const dry = (what) => log(`[dry-run] would ${what}`);
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=20&filter[platform]=IOS`)).data;
  const prev = like ? vs.find((v) => v.attributes.versionString === like) : vs.find((v) => v.attributes.appStoreState === "READY_FOR_SALE");
  need(prev, `no version to copy the listing from (${like || "the live one"})`);
  const releaseType = release === "after-approval" ? "AFTER_APPROVAL" : release === "manual" ? "MANUAL" : prev.attributes.releaseType || "MANUAL";
  log(`listing like ${prev.attributes.versionString} (${prev.attributes.appStoreState}); release ${releaseType}`);
  const b = await findBuild(c, version, build);
  need(b, `Apple has no build ${version} (${build})`);
  need(b.attributes.processingState === "VALID", `${version} (${build}) is ${b.attributes.processingState}, not VALID`);
  let cur = vs.find((v) => v.attributes.versionString === version);
  need(!cur || ["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"].includes(cur.attributes.appStoreState),
    `${version} is already ${cur?.attributes.appStoreState}`);
  if (!cur) {
    if (dryRun) dry(`create App Store version ${version}`);
    else {
      cur = (await c.api("POST", "/v1/appStoreVersions", {
        data: { type: "appStoreVersions", attributes: { platform: "IOS", versionString: version, releaseType, copyright: prev.attributes.copyright }, relationships: { app: { data: { type: "apps", id: c.appId } } } },
      })).data;
      log(`App Store version ${version} created`);
    }
  }
  if (cur && !dryRun) {
    await c.api("PATCH", `/v1/appStoreVersions/${cur.id}`, { data: { type: "appStoreVersions", id: cur.id, attributes: { releaseType } } });
    await c.api("PATCH", `/v1/appStoreVersions/${cur.id}/relationships/build`, { data: { type: "builds", id: b.id } });
    log(`build ${build} assigned to ${version}`);
  } else dry(`assign build ${build}, release ${releaseType}`);

  const locsOf = async (id) => (await c.api("GET", `/v1/appStoreVersions/${id}/appStoreVersionLocalizations?limit=50`)).data;
  const prevLocs = await locsOf(prev.id);
  const curLocs = cur ? await locsOf(cur.id) : [];
  for (const p of prevLocs) {
    const loc = p.attributes.locale;
    const k = curLocs.find((x) => x.attributes.locale === loc);
    const attrs = {};
    for (const f of STORE_FIELDS) if (p.attributes[f] != null) attrs[f] = p.attributes[f];
    if (whatsNew[loc]) attrs.whatsNew = whatsNew[loc];
    const changed = Object.fromEntries(Object.entries(attrs).filter(([key, val]) => !k || k.attributes[key] !== val));
    if (!Object.keys(changed).length) { log(`${loc}: texts already the same`); continue; }
    if (dryRun || !cur) { dry(`set ${loc}: ${Object.keys(changed).join(", ")}`); continue; }
    if (k) await c.api("PATCH", `/v1/appStoreVersionLocalizations/${k.id}`, { data: { type: "appStoreVersionLocalizations", id: k.id, attributes: changed } });
    else await c.api("POST", "/v1/appStoreVersionLocalizations", { data: { type: "appStoreVersionLocalizations", attributes: { locale: loc, ...changed }, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: cur.id } } } } });
    log(`${loc}: ${Object.keys(changed).join(", ")}`);
  }
  if (!cur) return;
  await screenshots({ version, c, log });
  if (!send) { log("ready in App Store Connect, not submitted"); return; }
  if (dryRun) { dry(`submit ${version} (${build}) to App Review`); return; }
  const rs = (await c.api("POST", "/v1/reviewSubmissions", { data: { type: "reviewSubmissions", attributes: { platform: "IOS" }, relationships: { app: { data: { type: "apps", id: c.appId } } } } })).data;
  await c.api("POST", "/v1/reviewSubmissionItems", { data: { type: "reviewSubmissionItems", relationships: { reviewSubmission: { data: { type: "reviewSubmissions", id: rs.id } }, appStoreVersion: { data: { type: "appStoreVersions", id: cur.id } } } } });
  await c.api("PATCH", `/v1/reviewSubmissions/${rs.id}`, { data: { type: "reviewSubmissions", id: rs.id, attributes: { submitted: true } } });
  log(`${version} (${build}) submitted to App Review (${releaseType === "MANUAL" ? "release it by hand once approved" : "goes live once approved"})`);
  log(`next: put this build in TestFlight External (external-first), then open the ${bumpVersion(version)} beta train`);
}

// ---------------------------------------------------------------------------
// external-first: the build you sent to the App Store goes to the external
// TestFlight group BEFORE any build of the next version reaches Apple. Once a
// newer version has a build, Apple closes the older ones for external beta
// (422 «This version and prior versions are closed for beta review submission»).
// ---------------------------------------------------------------------------

const IN_STORE_FLOW = ["WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE", "PROCESSING_FOR_APP_STORE", "READY_FOR_SALE"];

async function storeBuild(c) {
  const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=10&filter[platform]=IOS&include=build&fields[appStoreVersions]=versionString,appStoreState,build&fields[builds]=version`)).data;
  const v = vs.find((x) => IN_STORE_FLOW.includes(x.attributes.appStoreState) && x.relationships?.build?.data);
  if (!v) return null;
  const b = (await c.api("GET", `/v1/appStoreVersions/${v.id}/build?fields[builds]=version`)).data;
  return { version: v.attributes.versionString, state: v.attributes.appStoreState, build: b?.attributes?.version };
}

export async function externalFirst({ dryRun = false, c = client(), log = console.log } = {}) {
  const s = await storeBuild(c);
  if (!s?.build) { log("no version in review or live with a build; nothing to do"); return null; }
  log(`App Store build: ${s.version} (${s.build}), ${s.state}`);
  const next = bumpVersion(s.version);
  const nextMax = await maxBuild({ version: next, c });
  if (nextMax > 0) {
    log(`Apple already has ${next} (build ${nextMax}): ${s.version} is closed for external beta. Too late for this one; next time run external-first right after submit.`);
    return s;
  }
  await testflight({ version: s.version, build: s.build, group: c.cfg.externalGroup, notes: `${s.version} (${s.build}) · same build as the App Store`, dryRun, c, log });
  return s;
}

// ---------------------------------------------------------------------------
// watch: follow a version through App Review until Apple decides. Read-only.
// Returns (and prints) the state it ended on. Apple's API does not expose the
// Resolution Center messages, so on a rejection the human pastes the message
// to the agent (skills/release-review, "After the submit").
// ---------------------------------------------------------------------------

const REVIEW_WAITING = ["WAITING_FOR_REVIEW", "IN_REVIEW", "PROCESSING_FOR_APP_STORE"];
const REVIEW_NEXT = {
  PENDING_DEVELOPER_RELEASE: "approved; release it by hand in App Store Connect when you want it live",
  PENDING_APPLE_RELEASE: "approved; Apple releases it on the date you set",
  READY_FOR_SALE: "approved and live",
  REJECTED: "rejected: open App Store Connect › the version › App Review, paste the message to your agent",
  METADATA_REJECTED: "metadata rejected: the binary is fine, the listing is not. Paste the message to your agent",
  INVALID_BINARY: "invalid binary: re-cut the build",
  DEVELOPER_REJECTED: "you pulled it from review",
};

export async function watch({ version, everyMinutes = 10, once = false, c = client(), log = console.log }) {
  need(VERSION_RE.test(version || ""), "watch: version x.y.z is required");
  let last = "";
  for (;;) {
    const vs = (await c.api("GET", `/v1/apps/${c.appId}/appStoreVersions?limit=5&filter[platform]=IOS&filter[versionString]=${version}&fields[appStoreVersions]=appStoreState`)).data;
    need(vs.length, `no App Store version ${version}`);
    const state = vs[0].attributes.appStoreState;
    if (state !== last) { log(`${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC  ${version}  ${state}`); last = state; }
    if (!REVIEW_WAITING.includes(state) || once) {
      if (REVIEW_NEXT[state]) log(`next: ${REVIEW_NEXT[state]}`);
      return state;
    }
    await sleep(everyMinutes * 60_000);
  }
}

// ---------------------------------------------------------------------------
// train-plan: read-only. After a submit, what the next beta train would be:
// the next patch version, whether Apple already has builds of it, and whether
// the App Store build is already in external TestFlight. Cutting it is a
// release (scripts/release.sh --next-beta) and always asks a human first.
// ---------------------------------------------------------------------------

export async function trainPlan({ c = client(), log = console.log } = {}) {
  const s = await storeBuild(c);
  if (!s?.build) { log("no version in review or live; no train to open"); return; }
  const next = bumpVersion(s.version);
  const nextMax = await maxBuild({ version: next, c });
  const b = await findBuild(c, s.version, s.build);
  const d = b ? (await c.api("GET", `/v1/builds/${b.id}/buildBetaDetail?fields[buildBetaDetails]=externalBuildState`)).data.attributes.externalBuildState : "?";
  log(`App Store build: ${s.version} (${s.build}), ${s.state}; external TestFlight: ${d}`);
  if (nextMax > 0) { log(`the ${next} train is already open at Apple (up to build ${nextMax}); new test builds: a normal release with the same version`); return; }
  const inExternal = ["WAITING_FOR_BETA_REVIEW", "IN_BETA_REVIEW", "BETA_APPROVED", "IN_BETA_TESTING"].includes(d);
  if (!inExternal) log(`first: external-first (put ${s.version} (${s.build}) in ${c.cfg.externalGroup}), or ${s.version} closes for external beta when ${next} arrives`);
  log(`proposal: cut ${next} and send it to ${c.cfg.externalGroup} now, so its Beta App Review runs while Apple reviews ${s.version}. Ask a human first, then: scripts/release.sh --next-beta`);
}
