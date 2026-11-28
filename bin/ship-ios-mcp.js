#!/usr/bin/env node
// ship-ios as an MCP server (stdio). Same commands as the CLI, as tools an
// agent can call. No dependencies: newline-delimited JSON-RPC 2.0 on stdin/stdout.
//
// Safety, on purpose:
// - Every tool that changes something at Apple runs as a dry run unless the
//   agent passes dry_run: false.
// - Submitting to App Review also needs confirm: "<version> (<build>)", which
//   the agent only has after a human said yes to that exact build.
// - Logs never go to stdout (that is the protocol); they come back as the
//   tool's text.

import * as asc from "../src/asc.js";
import * as brief from "../src/brief.js";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const str = (description) => ({ type: "string", description });
const ver = str("Version, x.y.z");
const bld = str("Build number, e.g. \"108\"");
const dry = { type: "boolean", description: "Default true: only read and say what would change. Pass false to do it.", default: true };

const TOOLS = [
  {
    name: "asc_status",
    description: "App Store versions with their review state and the latest builds with processing and external TestFlight state. Read-only.",
    inputSchema: { type: "object", properties: {} },
    run: (_, log) => asc.status({ log }),
  },
  {
    name: "asc_history",
    description: "Every App Review submission, oldest first: when it was sent and what happened to the version. Read-only.",
    inputSchema: { type: "object", properties: {} },
    run: (_, log) => asc.history({ log }),
  },
  {
    name: "asc_max_build",
    description: "Highest build number Apple has for a version (or the whole app). Start the next build above it. Read-only.",
    inputSchema: { type: "object", properties: { version: ver } },
    run: async (a, log) => log(String(await asc.maxBuild({ version: a.version || "" }))),
  },
  {
    name: "asc_screenshots",
    description: "Checks every screenshot of a version, per locale and display size, is processed (COMPLETE). Fails listing the ones that are not. Read-only.",
    inputSchema: { type: "object", properties: { version: ver }, required: ["version"] },
    run: (a, log) => asc.screenshots({ version: a.version, log }),
  },
  {
    name: "asc_train_plan",
    description: "After a version goes to App Review: what the next beta train would be (next patch version, whether Apple has it, whether the App Store build is in external TestFlight). Read-only. Cutting the train is a release and needs a human's yes.",
    inputSchema: { type: "object", properties: {} },
    run: (_, log) => asc.trainPlan({ log }),
  },
  {
    name: "asc_preflight",
    description: "Read-only verdict on a version before or during App Review: changes since the live build, permission/entitlement/privacy lines, listing vs live, screenshots processed, demo account and reviewer notes, and an approval risk (LOW, MEDIUM, HIGH) with the reasons.",
    inputSchema: { type: "object", properties: { version: ver, repo: str("Path to the app's git repo"), path: str("Folder of the iOS app inside the repo"), since: str("Git ref of the live build"), to: str("Git ref of this release (default HEAD)") }, required: ["version"] },
    run: (a, log) => brief.preflight({ version: a.version, repo: a.repo || process.cwd(), path: a.path || ".", since: a.since || "", to: a.to || "HEAD", log }),
  },
  {
    name: "asc_review_brief",
    description: "Read-only. Everything needed to review a release before Apple does: commits and files since the live App Store build, changed permission/entitlement/privacy lines, the live listing per locale, the current notes to the reviewer, and the diff. Follow skills/release-review/SKILL.md with it.",
    inputSchema: { type: "object", properties: { repo: str("Path to the app's git repo (default: the server's cwd)"), path: str("Folder of the iOS app inside the repo (default: .)"), since: str("Git ref of the live build (default: the newest tag of the live version)"), to: str("Git ref of the release being reviewed (default: HEAD)") } },
    run: (a, log) => brief.reviewBrief({ repo: a.repo || process.cwd(), path: a.path || ".", since: a.since || "", to: a.to || "HEAD", log }),
  },
  {
    name: "asc_review_notes",
    description: "Writes the notes the App Review team reads for a version (App Review Information › Notes). Show the human the notes first. Dry run unless dry_run: false.",
    inputSchema: { type: "object", properties: { version: ver, notes: str("Plain text, under 4000 characters, no credentials"), dry_run: dry }, required: ["version", "notes"] },
    run: (a, log) => brief.reviewNotes({ version: a.version, notes: a.notes, dryRun: a.dry_run !== false, log }),
  },
  {
    name: "asc_review_state",
    description: "Read-only. Where a version is in App Review right now and what to do next (approved: the human releases it; rejected: ask the human to paste Apple's message, then draft the fix and the reply). Call it again later to keep watching; Apple's API does not expose the reviewer's messages.",
    inputSchema: { type: "object", properties: { version: ver }, required: ["version"] },
    run: (a, log) => asc.watch({ version: a.version, once: true, log }),
  },
  {
    name: "asc_testflight",
    description: "Waits for a build to finish processing, writes What to Test (first line: a name testers recognize, then what changed), adds it to a TestFlight group and, for an external group, submits it to Beta App Review.",
    inputSchema: {
      type: "object",
      properties: { version: ver, build: bld, group: str("TestFlight group name"), notes: str("What to Test"), locale: str("Default en-US"), submit_beta_review: { type: "boolean", default: true }, wait_minutes: { type: "number", default: 30 }, dry_run: dry },
      required: ["version", "build"],
    },
    run: (a, log) => asc.testflight({ version: a.version, build: a.build, group: a.group, notes: a.notes, locale: a.locale, submit: a.submit_beta_review !== false, waitMinutes: a.wait_minutes ?? 30, dryRun: a.dry_run !== false, log }),
  },
  {
    name: "asc_external_first",
    description: "Puts the build in App Review (or live) into the external TestFlight group before any build of the next version reaches Apple, which would close it for external beta forever.",
    inputSchema: { type: "object", properties: { dry_run: dry } },
    run: (a, log) => asc.externalFirst({ dryRun: a.dry_run !== false, log }),
  },
  {
    name: "asc_submit_for_review",
    description: "Sends a version to App Store review with the listing of another version (default: the live one): creates the version if missing, copies description, keywords, What's New, promo text and URLs, assigns the build, keeps the release type, checks screenshots and submits. ASK THE HUMAN FIRST. To really submit pass dry_run: false and confirm: \"<version> (<build>)\".",
    inputSchema: {
      type: "object",
      properties: {
        version: ver, build: bld,
        like: str("Copy the listing of this version (default: the live one)"),
        release: { type: "string", enum: ["manual", "after-approval"], description: "Default: same as the version it copies" },
        whats_new: { type: "object", description: "Only when the release has news to announce: { \"en-US\": \"…\", \"es-MX\": \"…\" }", additionalProperties: { type: "string" } },
        submit: { type: "boolean", default: true, description: "false leaves it ready in App Store Connect without sending" },
        confirm: str("\"<version> (<build>)\", exactly, after a human said yes"),
        dry_run: dry,
      },
      required: ["version", "build"],
    },
    run: (a, log) => {
      const dryRun = a.dry_run !== false;
      if (!dryRun && a.submit !== false && a.confirm !== `${a.version} (${a.build})`) {
        throw new Error(`not submitted: pass confirm: "${a.version} (${a.build})" once a human approved this exact build`);
      }
      return asc.submit({ version: a.version, build: a.build, like: a.like, release: a.release, whatsNew: a.whats_new || {}, send: a.submit !== false, dryRun, log });
    },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled): nothing to answer
  if (method === "initialize") {
    const asked = params.protocolVersion;
    return reply(id, {
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "ship-ios", version: "0.1.0" },
      instructions: "App Store Connect release tools. Read-only tools are safe. Tools that change something default to dry_run; show the human the dry run and get a yes before running it for real. Never submit to App Review without the human's yes to the exact version and build.",
    });
  }
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: TOOLS.map(({ run, ...t }) => t) });
  if (method === "tools/call") {
    const tool = TOOLS.find((t) => t.name === params.name);
    if (!tool) return fail(id, -32602, `unknown tool ${params.name}`);
    const lines = [];
    try {
      await tool.run(params.arguments || {}, (l) => lines.push(String(l)));
      return reply(id, { content: [{ type: "text", text: lines.join("\n") || "done" }] });
    } catch (e) {
      lines.push(`error: ${e.message}`);
      return reply(id, { content: [{ type: "text", text: lines.join("\n") }], isError: true });
    }
  }
  return fail(id, -32601, `method not found: ${method}`);
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); continue; }
    handle(msg).catch((e) => msg.id !== undefined && fail(msg.id, -32603, e.message));
  }
});
