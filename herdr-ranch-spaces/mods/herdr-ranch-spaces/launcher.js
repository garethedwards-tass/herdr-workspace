// Claude Code from Herdr's own menus (⌘T, a split, New agent) as the space's account.
// Herdr starts an agent with its `run` from programs.json, with no say in its environment, so
// "claude"'s run becomes a small sh script that sources launch.sh (written here from the accounts,
// accounts.js) and then runs claude. launch.sh finds the terminal's space (`hc get`, its
// herdr.space label), else the repository (git's common dir), and exports that account as
// accounts.js envScript does. A machine without launch.sh (another machine) runs claude plainly.
// A terminal started as an account already (HERDR_RANCH_ACCOUNT: Start agent, New space) keeps it.
// Agents' autoAccount (herdr-ranch-agents/extras.js) still restarts one that slipped through.

import { appHome, readTextFile, writeTextFile, exec, shared } from "herdr";
import { envScript, defaultGhUser } from "./accounts.js";

const MARK = "herdr-ranch/launch.sh";
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export const launchFile = (home) => `${home}/data/herdr-ranch/launch.sh`;

// programs.json's run for claude: launch.sh when there is one, then claude with Herdr's arguments.
export const claudeRun = (home) => ["sh", "-c", `f=${q(launchFile(home))}; [ -n "$HERDR_RANCH_ACCOUNT" ] || [ ! -r "$f" ] || . "$f"; exec claude "$@"`, "sh"];

// The script for the accounts (shared "ranch-accounts"): a space's own entry first, then the
// repository's (worktrees follow it), else the default's GitHub login.
export function launchScript(all) {
  const list = all?.accounts ?? [], byId = new Map(list.map((a) => [a.id, a]));
  const gh = String(all?.defaultGhUser ?? "").trim();
  const dflt = gh ? envScript({ ghUser: gh }) : ":";
  const env = (id) => { const a = id ? byId.get(id) : null; return a ? envScript(a) : dflt; };
  const entries = Object.entries(all?.spaces ?? {}).filter(([id, s]) => /^[\w-]+$/.test(id) && (!s.account || byId.has(s.account)));
  const spaces = entries.map(([id, s]) => `  ${id}) ${env(s.account)} ;;`);
  const mains = new Map();
  for (const [, s] of entries) if (s.account && s.main && !s.on && !mains.has(s.main)) mains.set(s.main, env(s.account));
  return [
    "# Written by Herdr Ranch (Spaces, launcher.js) from your accounts; rewritten when they change.",
    "# Sourced before Claude Code starts from Herdr's menus: exports the space's account.",
    `__sp=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | sed -n 's/.*"herdr\\.space":"\\([^"]*\\)".*/\\1/p')`,
    "__m=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null); __m=${__m%/.git}",
    'case "$__sp" in',
    ...spaces,
    '  *) case "$__m" in',
    ...[...mains].map(([m, e]) => `    ${q(m)}) ${e} ;;`),
    `    *) ${dflt} ;;`,
    "  esac ;;",
    "esac",
    "unset __sp __m",
    "",
  ].join("\n");
}

// programs.json with claude's run set to ours. null: leave it (your own run for claude, or bad JSON).
export function withClaudeRun(text, home) {
  let d;
  try { d = text ? JSON.parse(text) : {}; } catch { return null; }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  const mine = claudeRun(home), cur = d.programs?.claude?.run;
  if (cur && !(Array.isArray(cur) && cur.join(" ").includes(MARK))) return null;
  if (JSON.stringify(cur) === JSON.stringify(mine)) return text;
  return `${JSON.stringify({ ...d, programs: { ...(d.programs ?? {}), claude: { ...(d.programs?.claude ?? {}), run: mine } } }, null, 2)}\n`;
}

// Keeps launch.sh and programs.json in step with the accounts; call it now and then.
let last = null;
export async function syncLauncher() {
  const all = shared("ranch-accounts") ?? {}, key = JSON.stringify([all, defaultGhUser()]);
  if (key === last) return;
  const home = appHome(), file = launchFile(home), script = launchScript(all);
  await exec("mkdir", ["-p", `${home}/data/herdr-ranch`]);
  const old = await readTextFile(file);
  if (old !== script) await writeTextFile(file, script, old);
  const pfile = `${home}/programs.json`, ptext = await readTextFile(pfile);
  const next = withClaudeRun(ptext, home);
  if (next != null && next !== ptext) await writeTextFile(pfile, next, ptext);
  last = key;
}
