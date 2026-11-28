// RELEASES.md: one row per build you cut. Answer "which build is Apple
// reviewing / which one is live" from this file, never from memory.

import { readFileSync, writeFileSync, existsSync } from "node:fs";

const START = "<!-- releases:start -->";
const END = "<!-- releases:end -->";
const HEADER = "| Version | Build | Date | Commit | State | Notes |\n| --- | --- | --- | --- | --- | --- |";
export const STATES = ["cut", "archived", "uploaded", "in-review", "approved", "rejected", "live", "replaced", "do-not-use"];

const TEMPLATE = `# Releases

One row per build cut for the App Store. \`scripts/release.sh\` writes it; fix a note by hand if you must.

States: ${STATES.map((s) => `\`${s}\``).join(", ")}.

${START}
${HEADER}
${END}
`;

function load(file) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : TEMPLATE;
  const a = text.indexOf(START), b = text.indexOf(END);
  if (a < 0 || b < 0) throw new Error(`${file} has no ${START} … ${END} block`);
  const rows = text.slice(a + START.length, b).trim().split("\n").slice(2).filter(Boolean)
    .map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  return { text, a, b, rows };
}

function save(file, { text, a, b }, rows) {
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  writeFileSync(file, `${text.slice(0, a + START.length)}\n${HEADER}\n${body}${body ? "\n" : ""}${text.slice(b)}`);
}

export function add(file, version, build, commit = "—", state = "cut", note = "") {
  if (!STATES.includes(state)) throw new Error(`state is one of ${STATES.join(", ")}`);
  const r = load(file);
  const date = new Date().toISOString().slice(0, 10);
  const i = r.rows.findIndex((x) => x[0] === version && x[1] === String(build));
  const row = [version, String(build), date, commit, state, note];
  if (i >= 0) r.rows[i] = [version, String(build), r.rows[i][2], commit !== "—" ? commit : r.rows[i][3], state, note || r.rows[i][5]];
  else r.rows.unshift(row);
  save(file, r, r.rows);
}

export function mark(file, build, state, note = "") {
  if (!STATES.includes(state)) throw new Error(`state is one of ${STATES.join(", ")}`);
  const r = load(file);
  const row = r.rows.find((x) => x[1] === String(build));
  if (!row) throw new Error(`build ${build} is not in ${file}`);
  row[4] = state;
  if (note) row[5] = row[5] ? `${row[5]} ${note}` : note;
  save(file, r, r.rows);
  return row[0];
}
