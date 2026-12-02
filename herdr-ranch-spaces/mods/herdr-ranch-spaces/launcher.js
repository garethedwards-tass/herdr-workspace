// Claude Code from Herdr's own menus (⌘T, a split, New agent) as the space's account.
// Herdr starts an agent with its `run` from programs.json, with no say in its environment, so
// "claude"'s run becomes a small sh script that sources launch.sh (written here from the accounts,
// accounts.js) and then runs claude. launch.sh finds the terminal's space (`hc get`, its
// herdr.space label), else the repository (git's common dir), and exports that account as
// accounts.js envScript does. A machine without launch.sh (another machine) runs claude plainly.
// A terminal started as an account already (HERDR_RANCH_ACCOUNT: Start agent, New space) keeps it.
// Agents' autoAccount (herdr-ranch-agents/extras.js) still restarts one that slipped through.
//
// Resume (herdr-core 0.1.23+, OSC 7577): a plain start gets its conversation id up front
// (--session-id), and the script tells the core, signed with the terminal's OSC7577_TOKEN, how to
// bring it back: this same run with --ranch-resume <id>. After a reboot, a crash or a core stop the
// core runs that in the terminal: `claude --resume <id>` when the conversation has messages, else a
// fresh start with the same id. Claude Code ending normally (/exit) is forgotten by the core.
// Starts that pick their own conversation (--resume, --continue, --print, …) aren't announced, and
// a conversation switched inside Claude Code (/clear, /resume) comes back as the one it started with.

import { appHome, readTextFile, writeTextFile, exec, shared } from "herdr";
import { envScript, defaultGhUser } from "./accounts.js";

const MARK = "herdr-ranch/launch.sh";
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export const launchFile = (home) => `${home}/data/herdr-ranch/launch.sh`;

// programs.json's run for claude: launch.sh when there is one, then claude with Herdr's arguments.
export const claudeRun = (home) => ["sh", "-c", `f=${q(launchFile(home))}; [ -r "$f" ] && . "$f"; exec claude "$@"`, "sh"];

// The part of launch.sh that picks the conversation id and announces how to resume it.
export function resumeScript(home) {
  const b64 = '__b() { printf %s "$1" | base64 | tr -d "\\n"; }';
  return [
    b64,
    'if [ "$1" = --ranch-resume ]; then',
    '  __id=$2; shift 2',
    '  __f=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/$(printf %s "$PWD" | sed "s/[^a-zA-Z0-9]/-/g")/$__id.jsonl',
    '  if [ -f "$__f" ]; then set -- --resume "$__id" "$@"; else set -- --session-id "$__id" "$@"; fi',
    'else',
    '  __id=',
    '  for __a in "$@"; do case $__a in -r|--resume|--resume=*|-c|--continue|--session-id|--session-id=*|-p|--print|--fork-session|--from-pr|--from-pr=*) __id=-;; esac; done',
    '  if [ -z "$__id" ] && [ -n "$OSC7577_TOKEN" ]; then',
    '    __id=$(uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid 2>/dev/null) && __id=$(printf %s "$__id" | tr A-Z a-z) && set -- --session-id "$__id" "$@"',
    '  fi',
    'fi',
    'case "$__id" in ????????-????-????-????-????????????)',
    '  if [ -n "$OSC7577_TOKEN" ]; then',
    `    __run=${q(claudeRun(home)[2])}`,
    '    __body="pid=$$:time=$(date +%s):argv=$(__b sh),$(__b -c),$(__b "$__run"),$(__b sh),$(__b --ranch-resume),$(__b "$__id"):cwd=$(__b "$PWD")"',
    '    __mac=$(printf "%s:%s" "$__body" "$OSC7577_TOKEN" | { shasum -a 256 2>/dev/null || sha256sum; } | cut -c1-64)',
    '    printf "\\033]7577;%s:mac=%s\\033\\\\" "$__body" "$__mac"',
    '  fi ;;',
    'esac',
    'unset OSC7577_TOKEN __id __f __a __run __body __mac',
    'unset -f __b',
  ].join("\n");
}

// The script for the accounts (shared "ranch-accounts"): a space's own entry first, then the
// repository's (worktrees follow it), else the default's GitHub login.
export function launchScript(all, home) {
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
    "# Sourced before Claude Code starts from Herdr's menus: exports the space's account, and tells",
    "# the core how to resume the conversation after a restart (OSC 7577).",
    'if [ -z "$HERDR_RANCH_ACCOUNT" ]; then',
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
    "fi",
    resumeScript(home),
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
  const home = appHome(), file = launchFile(home), script = launchScript(all, home);
  await exec("mkdir", ["-p", `${home}/data/herdr-ranch`]);
  const old = await readTextFile(file);
  if (old !== script) await writeTextFile(file, script, old);
  const pfile = `${home}/programs.json`, ptext = await readTextFile(pfile);
  const next = withClaudeRun(ptext, home);
  if (next != null && next !== ptext) await writeTextFile(pfile, next, ptext);
  last = key;
}
