#!/usr/bin/env node
// ship-ios: the App Store Connect side of a release, from the terminal.
//
//   ship-ios status
//   ship-ios history
//   ship-ios versions
//   ship-ios cadence [--month YYYY-MM]
//   ship-ios max-build [--version x.y.z]
//   ship-ios testflight --version x.y.z --build N [--group NAME] [--notes TEXT | --notes-file F] [--locale en-US] [--no-submit] [--wait-minutes 30] [--dry-run]
//   ship-ios screenshots --version x.y.z
//   ship-ios submit --version x.y.z --build N [--like x.y.z] [--release manual|after-approval] [--locale L --whats-new TEXT]… [--no-submit] [--dry-run]
//   ship-ios external-first [--dry-run]
//   ship-ios train-plan
//   ship-ios watch --version x.y.z [--every-minutes 10] [--once]
//   ship-ios preflight --version x.y.z [--repo DIR] [--path SUBDIR] [--since REF] [--to REF]
//   ship-ios review-brief [--repo DIR] [--path SUBDIR] [--since REF] [--to REF]
//   ship-ios review-notes --version x.y.z (--notes TEXT | --notes-file F) [--apply]
//   ship-ios registry add|mark …   (RELEASES.md, see src/registry.js)

import { readFileSync } from "node:fs";
import * as asc from "../src/asc.js";
import * as registry from "../src/registry.js";
import * as brief from "../src/brief.js";

function parse(argv) {
  const o = { whatsNew: {} };
  let locale = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v == null) throw new Error(`${a} needs a value`); return v; };
    if (a === "--version") o.version = next();
    else if (a === "--build") o.build = next();
    else if (a === "--group") o.group = next();
    else if (a === "--notes") o.notes = next();
    else if (a === "--notes-file") o.notes = readFileSync(next(), "utf8").trim();
    else if (a === "--locale") { locale = next(); o.locale = locale; }
    else if (a === "--whats-new") { if (!locale) throw new Error("--locale before --whats-new"); o.whatsNew[locale] = next(); }
    else if (a === "--like") o.like = next();
    else if (a === "--release") o.release = next();
    else if (a === "--wait-minutes") o.waitMinutes = Number(next());
    else if (a === "--no-submit") { o.submit = false; o.send = false; }
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--apply") o.apply = true;
    else if (a === "--every-minutes") o.everyMinutes = Number(next());
    else if (a === "--once") o.once = true;
    else if (a === "--month") o.month = next();
    else if (a === "--repo") o.repo = next();
    else if (a === "--path") o.path = next();
    else if (a === "--since") o.since = next();
    else if (a === "--to") o.to = next();
    else throw new Error(`unknown flag '${a}'`);
  }
  return o;
}

const COMMANDS = {
  status: () => asc.status(),
  history: () => asc.history(),
  versions: () => asc.versions(),
  cadence: (o) => asc.cadence(o.month ? { month: o.month } : {}),
  "max-build": async (o) => console.log(String(await asc.maxBuild({ version: o.version || "" }))),
  testflight: (o) => asc.testflight(o),
  screenshots: (o) => asc.screenshots(o),
  submit: (o) => asc.submit(o),
  "external-first": (o) => asc.externalFirst(o),
  "train-plan": () => asc.trainPlan(),
  watch: (o) => asc.watch(o),
  preflight: (o) => brief.preflight({ version: o.version, repo: o.repo, path: o.path, since: o.since, to: o.to }),
  "review-brief": (o) => brief.reviewBrief({ repo: o.repo, path: o.path, since: o.since, to: o.to }),
  "review-notes": (o) => brief.reviewNotes({ version: o.version, notes: o.notes, dryRun: !o.apply }),
};

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "registry") {
  // ship-ios registry add <file> <version> <build> [commit] [state] [note]
  // ship-ios registry mark <file> <build> <state> [note]
  const [sub, file, ...args] = rest;
  try {
    if (sub === "add") registry.add(file, ...args);
    else if (sub === "mark") console.log(registry.mark(file, ...args));
    else throw new Error("registry add <file> <version> <build> [commit] [state] [note] | registry mark <file> <build> <state> [note]");
  } catch (e) { console.error(`ship-ios — ${e.message}`); process.exit(1); }
  process.exit(0);
}
if (!COMMANDS[cmd]) {
  console.error(`usage: ship-ios ${Object.keys(COMMANDS).join(" | ")}  (see README)`);
  process.exit(2);
}
try {
  await COMMANDS[cmd](parse(rest));
} catch (e) {
  console.error(`ship-ios — ${e.message}`);
  process.exit(1);
}
