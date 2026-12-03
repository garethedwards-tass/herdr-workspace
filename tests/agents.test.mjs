// The Agents list's Claude Code side: session records folded into stats, tasks and subagents.
// Run: cd tests && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyState, apply, totals, windowOf, tokens, parseFirstRead, pickSession, subagentOf, taskList, projectDir, utf8Length, configDirs } from "../herdr-ranch-agents/mods/herdr-ranch-agents/claude.js";
import { modelName, agentAccount, byAccount, badgeText, runningAccount, accountTarget } from "../herdr-ranch-agents/mods/herdr-ranch-agents/extras.js";
import { state as herdr } from "./stubs/herdr.mjs";

const reply = (id, usage, content = [], extra = {}) => ({ type: "assistant", requestedModel: "claude-opus-5-5", effort: "medium", ...extra, message: { id, model: "claude-opus-5-5", usage, content } });
const u = (input, cacheWrite, cacheRead, output) => ({ input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output });

test("apply: model, effort, title, mode, context and usage counted once per reply", () => {
  const st = apply(emptyState(), [
    { type: "ai-title", aiTitle: "Fix the build" }, { type: "mode", mode: "plan" },
    reply("msg_1", u(10, 100, 1000, 50)), reply("msg_1", u(10, 100, 1000, 60)), reply("msg_2", u(2, 20, 2000, 5)),
    { type: "assistant", isSidechain: true, message: { id: "msg_s", model: "claude-haiku-5-5", usage: u(1, 1, 1, 1) } },
  ]);
  assert.deepEqual([st.title, st.mode, st.model, st.effort, st.context], ["Fix the build", "plan", "claude-opus-5-5", "medium", 2022]);
  assert.deepEqual(totals(st), { input: 12, cacheRead: 3000, cacheWrite: 120, output: 65, replies: 2 });
});

test("apply: tasks from TaskCreate results and TaskUpdate, subagents done when their call returns", () => {
  const st = apply(emptyState(), [
    reply("m1", null, [{ type: "tool_use", id: "c1", name: "TaskCreate", input: { subject: "Write tests" } }, { type: "tool_use", id: "c2", name: "TaskCreate", input: { subject: "Ship" } }]),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c1", content: "Task #1 created successfully: Write tests" }, { type: "tool_result", tool_use_id: "c2", content: [{ type: "text", text: "Task #2 created successfully: Ship" }] }] } },
    reply("m2", null, [{ type: "tool_use", id: "u1", name: "TaskUpdate", input: { taskId: "1", status: "completed" } }, { type: "tool_use", id: "u2", name: "TaskUpdate", input: { taskId: "2", status: "in_progress" } }]),
    reply("m3", null, [{ type: "tool_use", id: "a1", name: "Agent", input: { description: "Find it", subagent_type: "Explore" } }, { type: "tool_use", id: "a2", name: "Agent", input: { description: "Watch", run_in_background: true } }]),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a1", content: "found" }, { type: "tool_result", tool_use_id: "a2", content: "started" }] } },
  ]);
  const tl = taskList(st);
  assert.deepEqual(tl.list.map((t) => [t.id, t.subject, t.status]), [["1", "Write tests", "completed"], ["2", "Ship", "in_progress"]]);
  assert.equal(tl.done, 1); assert.equal(tl.active.subject, "Ship");
  assert.deepEqual([...st.agents.values()].map((a) => [a.type, a.done]), [["Explore", true], ["general-purpose", false]]);
  apply(st, [reply("m4", null, [{ type: "tool_use", id: "u3", name: "TaskUpdate", input: { taskId: "2", status: "deleted" } }])]);
  assert.equal(taskList(st).list.length, 1);
});

test("parseFirstRead: sections, and usage paired with its reply's id", () => {
  const out = ["SIZE\t1234", "LINES", JSON.stringify({ type: "ai-title", aiTitle: "T" }), "LAST", JSON.stringify(reply("msg_9", u(1, 2, 3, 4))), "USAGE",
    '"id":"msg_1"', '"usage":{"input_tokens":5,"cache_creation_input_tokens":6,"cache_read_input_tokens":7,"output_tokens":8', '"id":"msg_9"', '"usage":{"input_tokens":1,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4'].join("\n");
  const { st, size } = parseFirstRead(out);
  assert.equal(size, 1234); assert.equal(st.title, "T"); assert.equal(st.context, 6);
  assert.deepEqual(totals(st), { input: 6, cacheRead: 10, cacheWrite: 8, output: 12, replies: 2 });
});

test("pickSession, subagentOf, windows, names and paths", () => {
  const a = { sessionId: "a", name: "x", title: "Fix the build" }, b = { sessionId: "b", name: "Other" };
  assert.equal(pickSession([a], "anything"), a);
  assert.equal(pickSession([a, b], "✳ Fix the build"), a);
  assert.equal(pickSession([a, b], "Other"), b);
  assert.equal(pickSession([a, b], "nope"), null);
  assert.equal(subagentOf({ toolUseId: "t1", finished: false }, new Set(["t1"])).done, false);
  assert.equal(subagentOf({ toolUseId: "t1" }, new Set(["t1"])).done, true);
  assert.equal(subagentOf({ toolUseId: "t1", requestShape: "background" }, new Set(["t1"])).done, false);
  // A forked skill (/code-review): no toolUseId nor finished; done once its own turn ended.
  assert.equal(subagentOf({ name: "code-review" }, new Set()).done, false);
  assert.equal(subagentOf({ name: "code-review", stopped: true }, new Set()).done, true);
  assert.equal(subagentOf({ name: "code-review" }, new Set()).description, "code-review");
  assert.equal(windowOf({ requested: "claude-opus-5-5[1m]" }), 1_000_000);
  assert.equal(windowOf({ requested: "claude-opus-5-5" }), 200_000);
  assert.deepEqual([tokens(812), tokens(45300), tokens(1_234_567), tokens(34_000_000)], ["812", "45.3k", "1.2M", "34M"]);
  assert.equal(modelName("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName("claude-sonnet-5-5[1m]"), "Sonnet 5.5 (1M)");
  assert.equal(projectDir("/Users/me/.claude", "/Users/me/.config/herdr-app"), "/Users/me/.claude/projects/-Users-me--config-herdr-app");
  assert.deepEqual(configDirs("/Users/me", { accounts: [{ claudeDir: "~/.claude-work" }, { ghUser: "x" }, { claudeDir: "/opt/c" }, { claudeDir: "~/.claude" }] }), ["/Users/me/.claude", "/Users/me/.claude-work", "/opt/c"]);
  assert.equal(utf8Length("a·€😀"), 1 + 2 + 3 + 4);
});

import { keysFor, promptText, subagentsRunning, stopOffered, busyTitle, busyScreen, vimInsert, resumeArgs, helpArity, envVar, setupFor, scriptFor , restartOffered, restartInMenu, exitOffered, agentEntry } from "../herdr-ranch-agents/mods/herdr-ranch-agents/revive.js";

test("revive: typable keys, the prompt, background agents, /stop, busy, vim", () => {
  assert.deepEqual(keysFor("sh /Users/a.b/x-1=2"), ["s", "h", "space", "/", "shift+u", "s", "e", "r", "s", "/", "a", ".", "b", "/", "x", "-", "1", "=", "2"]);
  assert.equal(keysFor("echo $HOME"), null);
  assert.equal(keysFor("a_b"), null);
  const screen = "  some reply\n───\n❯ carry on with both\n───\n  ⏵⏵ auto mode on · ← 1 agent · PR #2";
  assert.equal(promptText(screen), "carry on with both");
  assert.equal(promptText("❯ \n"), "");
  assert.equal(promptText("no prompt"), null);
  assert.equal(stopOffered("❯ /stop\n  ❯ /stop      Stop this background session; transcript and worktree are kept"), true);
  assert.equal(stopOffered("  ❯ /status   Show status"), false);
  assert.equal(busyTitle("◑ ACME-1 fix"), true);
  assert.equal(busyTitle("✳ Docker setup"), false);
  assert.equal(busyTitle("ACME-10497 product impact"), false);
  assert.equal(busyTitle(""), false);
  assert.equal(busyScreen("✻ Working… (12s · esc to interrupt)\n❯ \n"), true);
  assert.equal(busyScreen("✻ Worked for 9m\n❯ \n"), false);
  assert.equal(vimInsert("❯ draft\n  -- INSERT -- ⏵⏵ auto mode on"), true);
  assert.equal(vimInsert("❯ draft\n  ⏵⏵ auto mode on"), false);
});

test("revive: Claude Code's options again, with --resume, and nothing it can't read the same way", () => {
  const R = (args) => resumeArgs(args, "ID");
  assert.deepEqual(R(["--model", "opus", "--effort", "high", "--permission-mode=acceptEdits", "--dangerously-skip-permissions", "Plan the work"]),
    ["--model", "opus", "--effort", "high", "--permission-mode=acceptEdits", "--dangerously-skip-permissions", "--resume", "ID"]);
  // Session choices go, an optional -r value too (and only when it is one).
  assert.deepEqual(R(["--continue", "--fork-session", "-r", "old", "--session-id", "x"]), ["--resume", "ID"]);
  assert.deepEqual(R(["-r", "--dangerously-skip-permissions"]), ["--dangerously-skip-permissions", "--resume", "ID"]);
  assert.deepEqual(R(["--resume", "--model", "opus"]), ["--model", "opus", "--resume", "ID"]);
  // Several values, all kept; short names; = forms.
  assert.deepEqual(R(["--add-dir", "../api", "../web", "--allowedTools", "Bash", "Edit"]), ["--add-dir", "../api", "../web", "--allowedTools", "Bash", "Edit", "--resume", "ID"]);
  assert.deepEqual(R(["-n", "auth work", "--model=us.anthropic.claude:1"]), ["-n", "auth work", "--model=us.anthropic.claude:1", "--resume", "ID"]);
  assert.deepEqual(R(["--append-system-prompt", "line one\nline two"]), ["--append-system-prompt", "line one\nline two", "--resume", "ID"]);
  // An option it doesn't know: refuse, rather than read its value as a prompt; and options whose
  // session can't be resumed. A worktree is a session's folder: the script goes there instead.
  assert.throws(() => R(["--brand-new-flag", "value"]), /--brand-new-flag/);
  assert.throws(() => R(["-p", "hi"]), /--print/);
  assert.throws(() => R(["--no-session-persistence"]), /isn't saved/);
  assert.deepEqual(R(["-w", "feature", "--model", "opus"]), ["--model", "opus", "--resume", "ID"]);
});

test("revive: the option table from claude --help (wrapped description lines don't count)", () => {
  const t = helpArity(`Options:
  --add-dir <directories...>            Additional directories
  --bg, --background                    Start in the background and with
                                        --resume <session-id>, continues that
  --plugin-dir <path>                   Load a plugin (repeat:
                                        --plugin-dir A --plugin-dir B.zip)
  -r, --resume [value]                  Resume a conversation
  -n, --name <name>                     Set a display name
  --verbose                             Override verbose mode`);
  assert.deepEqual(t, { "--add-dir": "*", "--bg": 0, "--background": 0, "--plugin-dir": 1, "-r": "?", "--resume": "?", "-n": 1, "--name": 1, "--verbose": 0 });
  assert.deepEqual(resumeArgs(["--plugin-dir", "x", "--verbose", "hi"], "ID", t), ["--plugin-dir", "x", "--verbose", "--resume", "ID"]);
});

test("revive: the account from the session's config folder; HERDR_RANCH_ACCOUNT only when it agrees", () => {
  const home = "/Users/a";
  const list = [{ id: "personal-1", claudeDir: "~/.claude-personal", ghUser: "octo" }, { id: "gh-2", ghUser: "work" }];
  // The usual folder: unset whatever the shell has; a GitHub-only account named by Claude Code adds its login.
  assert.equal(setupFor({ configDir: `${home}/.claude`, home, list }), "unset CLAUDE_CONFIG_DIR");
  assert.match(setupFor({ configDir: `${home}/.claude`, home, list, defaultGh: "me" }), /^unset CLAUDE_CONFIG_DIR; GH_TOKEN=\$\(gh auth token --user 'me'/);
  assert.equal(setupFor({ configDir: `${home}/.claude`, home, named: "gh-2", list }),
    `export HERDR_RANCH_ACCOUNT=gh-2; GH_TOKEN=$(gh auth token --user 'work' 2>/dev/null) && export GH_TOKEN || echo 'herdr-ranch: no gh token for work (gh auth login)' >&2; unset CLAUDE_CONFIG_DIR`);
  // An account's folder: that account, whatever Claude Code names (a stale inherited name can't win).
  assert.match(setupFor({ configDir: `${home}/.claude-personal`, home, named: "gh-2", list }), /^export HERDR_RANCH_ACCOUNT=personal-1; export CLAUDE_CONFIG_DIR="\$HOME"'\/\.claude-personal'; GH_TOKEN/);
  // A folder no account has (spaces included): just that folder.
  assert.equal(setupFor({ configDir: "/opt/claude cfg", home, list }), "export CLAUDE_CONFIG_DIR='/opt/claude cfg'");

  // Environment only after the arguments, so argument text can't pass for it.
  const argv = ["claude", "why is HERDR_RANCH_ACCOUNT=x empty"];
  assert.equal(envVar("claude why is HERDR_RANCH_ACCOUNT=x empty TERM=y HERDR_RANCH_ACCOUNT=real-1\n", argv, "HERDR_RANCH_ACCOUNT"), "real-1");
  assert.equal(envVar("claude why is HERDR_RANCH_ACCOUNT=x empty TERM=y", argv, "HERDR_RANCH_ACCOUNT"), undefined);
  assert.equal(envVar("something else", argv, "TERM"), undefined);

  const s = scriptFor("/w/my repo", "unset CLAUDE_CONFIG_DIR", ["--model", "opus", "--resume", "abc-1"]);
  assert.ok(s.endsWith("cd '/w/my repo' || exit 1\nunset CLAUDE_CONFIG_DIR\nexec claude '--model' 'opus' '--resume' 'abc-1'\n"));
});

test("apply: a reply Claude Code wrote itself (a usage limit) keeps the model and context, and says what stopped it", () => {
  const limit = { type: "assistant", isApiErrorMessage: true, timestamp: "2026-11-17T02:00:00Z", message: { id: "x-1", model: "<synthetic>", usage: u(0, 0, 0, 0), content: [{ type: "text", text: "You've hit your 5-hour limit · resets 3:30pm" }] } };
  const st = apply(emptyState(), [reply("msg_1", u(2, 100, 1000, 5)), limit]);
  assert.deepEqual([st.model, st.context, st.apiError?.text], ["claude-opus-5-5", 1102, "You've hit your 5-hour limit · resets 3:30pm"]);
  apply(st, [reply("msg_2", u(1, 10, 2000, 5))]);
  assert.equal(st.apiError, null);
  const first = parseFirstRead(["SIZE\t10", "LINES", "LAST", JSON.stringify(reply("msg_1", u(2, 100, 1000, 5))), JSON.stringify(limit), "USAGE"].join("\n")).st;
  assert.deepEqual([first.context, Boolean(first.apiError)], [1102, true]);
});

test("pickSession: several sessions in one folder, the terminal's own process wins", () => {
  const list = [{ pid: 65177, sessionId: "bg", title: "Old" }, { pid: 30972, sessionId: "mine", title: "Other" }];
  assert.equal(pickSession(list, "Nothing alike", 30972).sessionId, "mine");
  assert.equal(pickSession(list, "Nothing alike"), null);
  assert.equal(pickSession(list, "Old", 1).sessionId, "bg");
});

test("restartOffered and restartInMenu: Claude Code's own /restart", () => {
  const footer = "  ✔ Update installed · /restart to apply\n──\n❯ \n──\n  ⏵⏵ auto mode on";
  assert.ok(restartOffered(footer));
  assert.ok(!restartOffered("  ✔ Update installed · Restart to update\n❯ \n"));
  assert.ok(restartInMenu("❯ /restart\n──\n❯ /restart     Restart Claude Code\n  /resume"));
  assert.ok(!restartInMenu("❯ /restart\n──\n  No commands match"));
});

test("promptText and the menus: Claude Code's no-break space after ❯", () => {
  assert.equal(promptText("──\n❯\u00a0x\n──"), "x");
  assert.equal(promptText("──\n❯\u00a0\n──"), "");
  assert.equal(stopOffered("❯\u00a0/stop\n  ❯\u00a0/stop      Stop this background session"), true);
  assert.ok(restartInMenu("❯\u00a0/restart\n  ❯\u00a0/restart    Restart Claude Code"));
});

test("exitOffered: /exit highlighted in the slash menu, not the typed prompt", () => {
  assert.ok(exitOffered("❯\u00a0/exit\n──\n  ❯ /exit      Exit the REPL"));
  assert.ok(!exitOffered("❯\u00a0/exit\n──\n  No commands match"));
});

test("agentEntry: the session's kind from claude agents --json", () => {
  const list = [{ pid: 10, sessionId: "a", kind: "interactive" }, { id: "dabfc713", sessionId: "b", kind: "background" }];
  assert.equal(agentEntry(list, "b", 99).id, "dabfc713");
  assert.equal(agentEntry(list, "zzz", 10).kind, "interactive");
  assert.equal(agentEntry(list, "zzz", 11), null);
  assert.equal(agentEntry(null, "a", 10), null);
});

test("menu matches stay on one line: the typed prompt with padding or a blank line isn't the menu", () => {
  assert.ok(!exitOffered("❯ /exit\n\n  No commands match"));
  assert.ok(!exitOffered("❯ /exit   \n──"));
  assert.ok(!restartInMenu("❯ /restart\n\n  No commands match"));
  assert.ok(!stopOffered("❯ /stop\nStop this background session"));
  assert.ok(exitOffered("❯ /exit\n──\n  ❯ /exit      Exit the REPL"));
});

test("subagentsRunning: by the session's records, never the footer's machine-wide count", () => {
  assert.equal(subagentsRunning([]), false);
  assert.equal(subagentsRunning(null), false);
  assert.equal(subagentsRunning([{ done: true }]), false);
  assert.equal(subagentsRunning([{ done: true }, { done: false }]), true);
});

test("byAccount: agents by their space's account, else their repository's; a removed account shows all", () => {
  herdr.shared["ranch-accounts"] = {
    accounts: [{ id: "work", label: "Work" }, { id: "home", label: "Home" }],
    spaces: { s1: { account: "work", main: "/r/a", on: null }, s9: { account: "home", main: "/r/b", on: null } },
  };
  const v = {
    folders: { t1: "/r/a", t2: "/r/b/wt", t3: "/r/c", "vps/t4": "/r/b" },
    wt: new Map([["/r/a", { info: { main: "/r/a" } }], ["/r/b/wt", { info: { main: "/r/b" } }], ["/r/c", { info: { main: "/r/c" } }]]),
  };
  const list = [{ address: "t1", space: "s1" }, { address: "t2", space: "s2" }, { address: "t3", space: "s3" }, { address: "vps/t4", space: "s4" }];
  assert.deepEqual(list.map((a) => agentAccount(v, a)), ["work", "home", "none", "none"]);
  const shown = (f) => byAccount({ ...v, accountFilter: f }, list).map((a) => a.address);
  assert.deepEqual(shown(null), ["t1", "t2", "t3", "vps/t4"]);
  assert.deepEqual(shown("work"), ["t1"]);
  assert.deepEqual(shown("home"), ["t2"]);
  assert.deepEqual(shown("none"), ["t3", "vps/t4"]);
  assert.deepEqual(shown("gone"), ["t1", "t2", "t3", "vps/t4"]);
  delete herdr.shared["ranch-accounts"];
});

test("badgeText: the Dock badge counts agents that need you, none is no badge", () => {
  assert.equal(badgeText([]), null);
  assert.equal(badgeText([{ status: "working" }, { status: "done" }]), null);
  assert.equal(badgeText([{ status: "blocked" }, { status: "idle" }, { status: "blocked" }]), "2");
});

test("prices: the longest key a model starts with sets its price; the cost counts cache at its own rate", async () => {
  const { priceFor, costOf } = await import("../herdr-ranch-agents/mods/herdr-ranch-agents/prices.js");
  const prices = { "gpt-6": { input: 1, output: 8 }, "gpt-6.2-sol": { input: 2, cacheRead: 0.5, output: 10 }, "Gemini 4": { input: 3, output: 9 }, bad: { input: "x" } };
  assert.equal(priceFor(prices, "gpt-6.2-sol").input, 2);
  assert.equal(priceFor(prices, "gpt-6.1-luna").input, 1);
  assert.equal(priceFor(prices, "Gemini 4 Neon").output, 9);
  assert.equal(priceFor(prices, "claude-opus"), null);
  assert.equal(priceFor(prices, "bad-model"), null);
  assert.equal(priceFor({}, "gpt-6"), null);
  assert.equal(costOf({ input: 1e6, cacheRead: 2e6, output: 1e6 }, prices["gpt-6.2-sol"]), 2 + 1 + 10);
  assert.equal(costOf({ input: 1e6, cacheRead: 1e6, output: 0 }, prices["gpt-6"]), 2);
  assert.equal(costOf(null, prices["gpt-6"]), null);
  assert.equal(costOf({ input: 1 }, null), null);
});

// Resume after a restart (resume.js).
import { readRecord, recordLabels, etimeMs, autoArgs, emptyPrompt, decide, resumeScript } from "../herdr-ranch-agents/mods/herdr-ranch-agents/resume.js";
import { STATIC } from "../herdr-ranch-agents/mods/herdr-ranch-agents/revive.js";

test("resume: a record survives its labels, and junk args are refused", () => {
  const labels = Object.fromEntries(recordLabels({ id: "abc-1", config: "/Users/test/.claude", cwd: "/w", args: ["--model", "opus"], account: null, shell: 42, since: "Wed 25 Nov 14:36:17 2026", at: 5 }).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]).filter(([, v]) => v));
  const r = readRecord(labels);
  assert.deepEqual([r.id, r.config, r.cwd, r.args, r.account, r.shell, r.at, r.resumed, r.auto], ["abc-1", "/Users/test/.claude", "/w", ["--model", "opus"], null, "42", 5, null, true]);
  assert.equal(readRecord({ ...labels, "ranch.resume.args": '[1,"x"]' }).args, null);
  assert.equal(readRecord({ ...labels, "ranch.resume.auto": "off" }).auto, false);
  assert.equal(readRecord({ where: "x" }), null);
});

test("resume: etime", () => {
  assert.equal(etimeMs("   01:05"), 65_000);
  assert.equal(etimeMs("02:00:01"), 7_201_000);
  assert.equal(etimeMs("1-00:00:00"), 86_400_000);
  assert.equal(etimeMs("soon"), null);
});

test("resume: an automatic resume leaves out options that lift approvals or load settings", () => {
  const { args, dropped } = autoArgs(["--model", "opus", "--dangerously-skip-permissions", "--permission-mode", "bypassPermissions", "--settings", "x.json", "--add-dir", "/a", "/b"], STATIC);
  assert.deepEqual(args, ["--model", "opus"]);
  assert.deepEqual(dropped, ["--dangerously-skip-permissions", "--permission-mode bypassPermissions", "--settings x.json", "--add-dir /a /b"]);
  assert.deepEqual(autoArgs(["--permission-mode=plan"], STATIC).args, ["--permission-mode=plan"]);
});

test("resume: an empty prompt takes a typed x and nothing else", () => {
  assert.ok(emptyPrompt("last\n➜  tassdocker git:(main)\n\n", "last\n➜  tassdocker git:(main) x\n"));
  assert.ok(emptyPrompt("% ", "% x"));
  assert.ok(emptyPrompt("❯            main", "❯ x          main"));
  assert.ok(!emptyPrompt("% ", "% "));
  assert.ok(!emptyPrompt("% ", "%\nx"));
});

test("resume: same shell forgets after a while, a new shell resumes, an old one waits for a click", () => {
  const rec = { id: "a", shell: "10", since: "S", auto: true, failed: null, resumed: null };
  const g = (pid, fg = pid) => ({ state: "live", pid, foreground: { pid: fg } });
  assert.equal(decide(rec, g(10, 11), "S", 0, 100_000, null), null); // something in front
  assert.equal(decide(rec, g(10), "S", 0, 100_000, null), "gone");
  assert.equal(decide(rec, g(10), "S", 0, 100_000, 80_000), "forget");
  assert.equal(decide({ ...rec, resumed: 90_000 }, g(10), "S", 0, 100_000, 0), null);
  assert.equal(decide(rec, g(20), "T", 30_000, 100_000, null), "resume");
  assert.equal(decide(rec, g(10), "T", 30_000, 100_000, null), "resume"); // a reused pid, a new start
  assert.equal(decide(rec, g(20), "T", 3_600_000, 100_000, null), "lost");
  assert.equal(decide({ ...rec, auto: false }, g(20), "T", 1000, 100_000, null), "lost");
  assert.equal(decide({ ...rec, failed: 1 }, g(20), "T", 1000, 100_000, null), "lost");
});

test("resume: the script quotes everything and says what it left out", () => {
  const s = resumeScript({ cwd: "/w/it's", setup: "unset CLAUDE_CONFIG_DIR", args: ["--model", "opus", "--resume", "abc"], id: "abcdef1234", dropped: ["--dangerously-skip-permissions"] });
  assert.match(s, /cd '\/w\/it'\\''s' \|\| exit 1/);
  assert.match(s, /exec claude '--model' 'opus' '--resume' 'abc'/);
  assert.match(s, /'abcdef12'/);
  assert.match(s, /without %s.*'--dangerously-skip-permissions'/);
});

test("runningAccount: the account whose Claude Code folder holds the session, else its space's", () => {
  herdr.shared["ranch-accounts"] = {
    accounts: [{ id: "work", label: "Work", claudeDir: "~/.claude-work" }, { id: "gh", label: "GitHub only", ghUser: "me" }],
    spaces: { s1: { account: "work", main: null, on: null }, s2: { account: "gh", main: null, on: null } },
  };
  const v = { claude: new Map([["t1", { configDir: "/Users/test/.claude" }], ["t2", { configDir: "/Users/test/.claude-work" }], ["t3", { configDir: "/Users/test/.claude" }], ["t5", { configDir: "/elsewhere" }]]) };
  const at = (address, space) => runningAccount(v, { address, space });
  assert.deepEqual(at("t1", "s1"), { id: "none", sure: true }); // a Work space, running on the usual login
  assert.deepEqual(at("t2", "s9"), { id: "work", sure: true });
  assert.deepEqual(at("t3", "s2"), { id: "gh", sure: true }); // a GitHub-only account uses the usual Claude Code folder
  assert.deepEqual(at("t4", "s1"), { id: "work", sure: false }); // not read yet: its space's
  assert.deepEqual(at("t5", "s1"), { id: "work", sure: false }); // a folder no account names
  assert.deepEqual(byAccount({ ...v, accountFilter: "work" }, [{ address: "t1", space: "s1" }, { address: "t2", space: "s9" }]).map((a) => a.address), ["t2"]);
  delete herdr.shared["ranch-accounts"];
});

test("accountTarget: the space's account to restart into, only when it runs as another", () => {
  herdr.shared["ranch-accounts"] = {
    accounts: [{ id: "personal", label: "Personal", claudeDir: "~/.claude-personal" }],
    defaultLabel: "Work",
    spaces: { sp: { account: "personal", main: null, on: null } },
  };
  const v = { claude: new Map([["t1", { configDir: "/Users/test/.claude" }], ["t2", { configDir: "/Users/test/.claude-personal" }], ["t3", { configDir: "/Users/test/.claude-personal" }]]) };
  assert.deepEqual(accountTarget(v, { address: "t1", space: "sp" }), { configDir: "/Users/test/.claude-personal", account: { id: "personal", label: "Personal", claudeDir: "~/.claude-personal" }, label: "Personal" });
  assert.equal(accountTarget(v, { address: "t2", space: "sp" }), null);
  assert.deepEqual(accountTarget(v, { address: "t3", space: "sw" }), { configDir: "/Users/test/.claude", account: null, label: "Work" });
  assert.equal(accountTarget(v, { address: "t9", space: "sp" }), null); // not read yet
  delete herdr.shared["ranch-accounts"];
});

test("moveScript: copies a conversation and its subagents, never over one; 3 when there's none", async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { moveScript } = await import("../herdr-ranch-agents/mods/herdr-ranch-agents/revive.js");
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "move-")), src = `${root}/a/p`, dst = `${root}/b/p`;
  fs.mkdirSync(`${src}/id1/subagents`, { recursive: true });
  fs.writeFileSync(`${src}/id1.jsonl`, "one\n"); fs.writeFileSync(`${src}/id1/subagents/x.jsonl`, "sub\n");
  const run = (id) => spawnSync("sh", ["-c", moveScript, "sh", src, dst, id]).status;
  assert.equal(run("id1"), 0);
  assert.equal(fs.readFileSync(`${dst}/id1.jsonl`, "utf8"), "one\n");
  assert.equal(fs.readFileSync(`${dst}/id1/subagents/x.jsonl`, "utf8"), "sub\n");
  fs.writeFileSync(`${dst}/id1.jsonl`, "kept\n");
  assert.equal(run("id1"), 0);
  assert.equal(fs.readFileSync(`${dst}/id1.jsonl`, "utf8"), "kept\n");
  assert.equal(run("none"), 3);
  execFileSync("rm", ["-rf", root]);
});

import { claudeSteps, claudeTask, agySteps, agyTask, agyToolText, toolSummary } from "../herdr-ranch-agents/mods/herdr-ranch-agents/subview.js";
import { parseAgySubagents } from "../herdr-ranch-agents/mods/herdr-ranch-agents/antigravity.js";

test("a subagent's work: Claude Code's transcript", () => {
  const first = JSON.stringify({ type: "user", message: { role: "user", content: "Review PR 250" } });
  assert.equal(claudeTask(first), "Review PR 250");
  assert.equal(claudeTask(`{"type":"user","message":{"content":"Review the diff\\nline two`), "Review the diff\nline two"); // cut short
  const tail = ["cut short…", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Looking." }, { type: "tool_use", id: "u1", name: "Bash", input: { command: "gh pr diff 250", description: "Get the diff" } }], stop_reason: "tool_use" } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", is_error: true, content: "no" }] } })].join("\n");
  let r = claudeSteps(tail);
  assert.deepEqual(r.steps, [{ kind: "say", text: "Looking." }, { kind: "tool", name: "Bash", text: "Get the diff", error: true }]);
  assert.equal(r.done, false);
  r = claudeSteps(`${tail}\n${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Done." }], stop_reason: "end_turn" } })}`);
  assert.equal(r.done, true);
  assert.equal(toolSummary({ file_path: "/a/b.js" }), "/a/b.js");
});

test("a subagent's work: agy's transcript and subagent list", () => {
  assert.equal(agyTask(JSON.stringify({ content: "<SYSTEM_MESSAGE>\n[Message] sender=x content=Review the Rust core\n- a\n</SYSTEM_MESSAGE>" })), "Review the Rust core\n- a");
  assert.equal(agyToolText({ CommandLine: '"ls -la"', toolSummary: '"List files"' }), "List files");
  assert.equal(agyToolText({ Path: '"/x/y.rs"' }), "/x/y.rs");
  const step = (o) => JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", ...o });
  const tail = [step({ content: "Starting", tool_calls: [{ name: "run_command", args: { CommandLine: '"find ."' } }] }), JSON.stringify({ source: "MODEL", type: "GENERIC", status: "DONE", content: "output" })].join("\n");
  let r = agySteps(tail, false);
  assert.deepEqual(r.steps, [{ kind: "say", text: "Starting" }, { kind: "tool", name: "run_command", text: "find ." }]);
  assert.equal(r.done, false);
  r = agySteps(`${tail}\n${step({ content: "All done" })}`, false);
  assert.equal(r.done, true);
  const id = "3d3851bd-4ec1-4f8f-b476-102cb78de006", rec = JSON.stringify({ conversationId: id, subagentDescriptor: { typeName: "research", role: "Rust Reviewer" }, state: "SUBAGENT_STATE_ALIVE" });
  const lines = [`-\t{"step_index":81,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE"\t5\t${rec}`, `T\t{"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE"\t5\t${rec}`,
    `-\t{"source":"MODEL","type":"GENERIC","status":"DONE"\t300\t${rec}`, `-\t{"source":"MODEL","type":"GENERIC","status":"DONE"\t5000\t${rec}`, "garbage"].join("\n");
  const subs = parseAgySubagents(lines, "/b");
  // Finished; mid-tools; cut off 5 min ago (parent working: still running); cut off long ago: stopped.
  assert.deepEqual(subs.map((s) => [s.type, s.description, s.done]), [["research", "Rust Reviewer", true], ["research", "Rust Reviewer", false], ["research", "Rust Reviewer", false], ["research", "Rust Reviewer", true]]);
  // Its parent idle: quiet for 5 minutes is stopped too.
  assert.equal(parseAgySubagents(lines, "/b", true)[2].done, true);
  assert.equal(subs[0].file, `/b/${id}/.system_generated/logs/transcript.jsonl`);
});
