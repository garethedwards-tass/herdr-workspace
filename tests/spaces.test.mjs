// The Spaces list's git side: a place's repo and branch, worktree lists, the rows in order
// (worktree spaces under their repository, checkouts without a space after them), and labels.
// Run: cd tests && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { state } from "./stubs/herdr.mjs";
import { place, probe, repoName, parseWorktrees, arrange, tail, linkLabel, countStatus, workIn, checkoutAt, hasWork, workText, issueBranch, parseRefs, addArgs, worktreePath, parseStatus, switchArgs, diverged, switchRisk, stashMessage } from "../herdr-ranch-spaces/mods/herdr-ranch-spaces/git.js";
import { source, looksLikeKey } from "../herdr-ranch-spaces/mods/herdr-ranch-spaces/issues.js";
import { resolveFolder, tilde, splitTyped, suggestions } from "../herdr-ranch-spaces/mods/herdr-ranch-spaces/new-space.js";
import { accountOf, setAccount, addAccount, updateAccount, removeAccount, checkAccount, envScript, argvAs, runAs, parseGhAccounts, defaultLabel, defaultLetter, setDefaultLabel, defaultGhUser, setDefaultGhUser, launchAs, defaultBadge, accountColor, accountLetter, ghAs, ghUserOf } from "../shared/accounts.js";

test("place: the first terminal's live folder, else the space's folder", () => {
  const s = { folder: "/made", tabs: [{ id: "t1" }] };
  assert.equal(place(s, [{ tab: "t1", cwd: "/now" }]), "/now");
  assert.equal(place(s, [{ tab: "t2", cwd: "/else" }]), "/made");
});

test("probe: a main checkout, a worktree, and outside git", async () => {
  const answer = (map) => (cmd, args) => { for (const [k, v] of Object.entries(map)) if (args.join(" ").includes(k)) return v; return { code: 1, stdout: "", stderr: "" }; };
  state.exec = answer({
    "--show-toplevel": { code: 0, stdout: "/w/herdr/feat-x\n" }, "--git-common-dir": { code: 0, stdout: "/src/herdr/.git\n" },
    "symbolic-ref": { code: 0, stdout: "refs/heads/feat/x\n" }, "rev-list": { code: 0, stdout: "2\t1\n" },
  });
  assert.deepEqual(await probe("/w/herdr/feat-x", null), { name: "herdr", branch: "feat/x", ahead: 2, behind: 1, repo: JSON.stringify([null, "/src/herdr/.git"]), main: "/src/herdr", top: "/w/herdr/feat-x", linked: true });
  state.exec = answer({ "--show-toplevel": { code: 0, stdout: "/src/herdr\n" }, "--git-common-dir": { code: 0, stdout: "/src/herdr/.git\n" }, "symbolic-ref": { code: 1, stdout: "" } });
  const main = await probe("/src/herdr", null);
  assert.equal(main.linked, false); assert.equal(main.branch, null); assert.equal(main.ahead, 0);
  state.exec = () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
  assert.equal(await probe("/tmp", null), null);
  state.exec = () => ({ code: 1, stdout: "", stderr: "connection lost" });
  await assert.rejects(probe("/x", "box"));
  state.exec = null;
});

test("parseWorktrees: main first, prunable and bare left out", () => {
  const got = parseWorktrees("worktree /src/r\nHEAD a\nbranch refs/heads/main\n\nworktree /w/r/feat\nHEAD b\nbranch refs/heads/feat/a\nlocked\n\nworktree /w/r/gone\nHEAD c\nbranch refs/heads/gone\nprunable gitdir file points to non-existent location\n\nworktree /w/r/det\nHEAD d\ndetached\n");
  assert.deepEqual(got, [
    { path: "/src/r", branch: "main", main: true, locked: false },
    { path: "/w/r/feat", branch: "feat/a", main: false, locked: true },
    { path: "/w/r/det", branch: null, main: false, locked: false },
  ]);
});

test("arrange: worktree spaces under their repo, checkouts without a space folded after them", () => {
  const R = JSON.stringify([null, "/src/r/.git"]);
  const g = (top, linked) => ({ name: "r", branch: "b", repo: R, main: "/src/r", top, linked });
  const list = [
    { w: { id: "a", machine: null }, i: 0, g: g("/w/r/a", true), at: "/w/r/a/sub" },
    { w: { id: "m", machine: null }, i: 1, g: g("/src/r", false), at: "/src/r" },
    { w: { id: "x", machine: null }, i: 2, g: null, at: "/tmp" },
  ];
  const trees = { [R]: [{ path: "/src/r", main: true }, { path: "/w/r/a" }, { path: "/w/r/b", branch: "b" }, { path: "/w/r/c", branch: "c" }] };
  const shape = (rows) => rows.map((r) => [r.kind, r.w?.id ?? r.c?.path ?? r.count, r.tree]);
  assert.deepEqual(shape(arrange(list, trees)), [["space", "m", null], ["space", "a", "├─"], ["more", 2, "└─"], ["space", "x", null]]);
  assert.deepEqual(shape(arrange(list, trees, new Set([R]))), [["space", "m", null], ["space", "a", "├─"], ["more", 2, "├─"], ["loose", "/w/r/b", "├─"], ["loose", "/w/r/c", "└─"], ["space", "x", null]]);
  const rows = arrange(list, trees);
  assert.equal(rows[0].children, 2);
  assert.deepEqual(rows.slice(1, 3).map((r) => r.parent), ["m", "m"]);
  assert.equal(rows[3].parent, undefined);
  // No main checkout space: the worktree space stays where it is, with nothing under it.
  assert.deepEqual(shape(arrange([list[0], list[2]], trees)), [["space", "a", null], ["space", "x", null]]);
});

test("tail: only what the name doesn't say", () => {
  assert.equal(tail({ name: "herdr", branch: "spike" }, null, "work"), "herdr · spike");
  assert.equal(tail({ name: "herdr", branch: "main" }, null, "herdr"), "main");
  assert.equal(tail({ name: "herdr", branch: "master" }, null, "work"), "herdr · master");
  assert.equal(tail({ name: "herdr", branch: "spike" }, "├─", "spike"), "spike");
  assert.equal(tail({ name: "herdr", branch: null }, "└─", "x"), "detached");
  assert.equal(tail(null, null, "x"), "");
});

test("linkLabel: the issue tracker's key, else the GitHub repository", () => {
  assert.equal(linkLabel({ github: "o/repo", jira: { site: "s", key: "ACME" } }), "ACME");
  assert.equal(linkLabel({ github: "o/repo", jira: { site: "s", key: "ACME" }, issues: "github" }), "repo");
  assert.equal(linkLabel({ issues: "linear", linear: { key: "ENG" } }), "ENG");
  assert.equal(linkLabel(null), "");
});

test("work: uncommitted files and commits on no remote, read without writing under .git", async () => {
  assert.equal(countStatus(" M a.js\0?? b.txt\0"), 2);
  assert.equal(countStatus(""), 0);
  const ran = [];
  state.exec = (cmd, args) => { ran.push(args); return args.includes("status") ? { code: 0, stdout: " M a\0" } : { code: 0, stdout: "3\n" }; };
  assert.deepEqual(await workIn("/w/x", null, true), { changes: 1, unpushed: 3 });
  assert.ok(ran.find((a) => a.includes("status"))[0] === "--no-optional-locks");
  assert.ok(ran.some((a) => a.join(" ") === "rev-list --count HEAD --not --remotes"));
  // No remote: nothing counts as unpushed.
  assert.deepEqual(await workIn("/w/x", null, false), { changes: 1, unpushed: 0 });
  state.exec = null;
  assert.equal(hasWork({ changes: 0, unpushed: 0 }), false);
  assert.equal(workText({ changes: 1, unpushed: 2 }), "1 uncommitted file · 2 commits not pushed anywhere");
  assert.equal(checkoutAt([{ path: "/src/r" }, { path: "/src/r/.claude/worktrees/a" }], "/src/r/.claude/worktrees/a/sub").path, "/src/r/.claude/worktrees/a");
});

test("arrange: the fold counts the worktrees with work", () => {
  const R = JSON.stringify([null, "/src/r/.git"]);
  const list = [{ w: { id: "m", machine: null }, i: 0, g: { repo: R, main: "/src/r", linked: false }, at: "/src/r" }];
  const trees = { [R]: [{ path: "/src/r", main: true }, { path: "/w/a", changes: 2 }, { path: "/w/b", changes: 0, unpushed: 0 }, { path: "/w/c", changes: 0, unpushed: 1 }] };
  const more = arrange(list, trees).find((r) => r.kind === "more");
  assert.equal(more.count, 3); assert.equal(more.busy, 2);
  assert.equal(more.dirty, 1); assert.equal(more.unpushed, 1);
  assert.equal(arrange(list, trees, new Set([R])).find((r) => r.kind === "loose").main, "/src/r");
});

test("parseRefs: local branches with their checkouts, remote ones only without a local branch", () => {
  const got = parseRefs("refs/heads/main\t30\nrefs/remotes/origin/HEAD\t30\nrefs/remotes/origin/main\t30\nrefs/remotes/origin/feat/x\t20\nrefs/heads/ACME-1-a\t10\n", [{ path: "/w/t", branch: "ACME-1-a" }]);
  assert.deepEqual(got.map((b) => [b.name, b.remote, b.ref, b.path]), [["main", null, "main", null], ["feat/x", "origin", "origin/feat/x", null], ["ACME-1-a", null, "ACME-1-a", "/w/t"]]);
});

test("new worktree: branch names from issues, git worktree add's arguments, where it goes", () => {
  assert.equal(issueBranch("ACME-15439", "Request ID: add it to every log line, please"), "ACME-15439-request-id-add-it-to-every");
  assert.equal(issueBranch("#12", "Fix it"), "issue-12-fix-it");
  assert.equal(issueBranch("ENG-3", ""), "ENG-3");
  assert.deepEqual(addArgs("/p", { name: "a", exists: true }), ["worktree", "add", "/p", "a"]);
  assert.deepEqual(addArgs("/p", { name: "x", remote: "origin", ref: "origin/x" }), ["worktree", "add", "--track", "-b", "x", "/p", "origin/x"]);
  assert.deepEqual(addArgs("/p", { name: "n", fresh: true }), ["worktree", "add", "-b", "n", "/p", "HEAD"]);
  assert.equal(worktreePath("/Users/me", "webapp", "feat/a b"), "/Users/me/.herdr/worktrees/webapp/feat-a-b");
});

test("issues: which tracker a link reads, and what looks like a key", () => {
  assert.deepEqual(source({ jira: { site: "s.atlassian.net", key: "ACME" }, github: "o/r" }), { kind: "jira", site: "s.atlassian.net", project: "ACME" });
  assert.deepEqual(source({ jira: { site: "s", key: "T" }, issues: "github", github: "o/r" }), { kind: "github", repo: "o/r", ghUser: "" });
  assert.deepEqual(source({ github: "o/r" }, null, "me"), { kind: "github", repo: "o/r", ghUser: "me" });
  assert.deepEqual(source({ issues: "linear", linear: { teamId: "t1" } }), { kind: "linear", team: "t1" });
  assert.deepEqual(source(null, "o/detected"), { kind: "github", repo: "o/detected", ghUser: "" });
  assert.equal(source(null, null), null);
  assert.ok(looksLikeKey("ACME-12") && looksLikeKey("#4") && !looksLikeKey("acme") && !looksLikeKey("fix-12"));
});

test("parseStatus: branch, upstream, ahead/behind and the files by kind", () => {
  const st = parseStatus("## feat/x...origin/feat/x [ahead 2, behind 3]\0M  staged.js\0 M work.js\0MM both.js\0?? new.txt\0UU clash.cfc\0");
  assert.deepEqual([st.branch, st.upstream, st.ahead, st.behind, st.gone], ["feat/x", "origin/feat/x", 2, 3, false]);
  assert.deepEqual(st.files.map((f) => [f.path, f.kind]), [["staged.js", "staged"], ["work.js", "changed"], ["both.js", "both"], ["new.txt", "untracked"], ["clash.cfc", "conflict"]]);
  assert.deepEqual([parseStatus("## main\0").branch, parseStatus("## main\0").upstream], ["main", null]);
  assert.equal(parseStatus("## HEAD (no branch)\0").branch, null);
  assert.equal(parseStatus("## a...origin/a [gone]\0").gone, true);
  assert.equal(parseStatus("## No commits yet on main\0").branch, "main");
});

test("switchArgs and diverged: switching to local, remote and new branches; a pull that can't fast-forward", () => {
  assert.deepEqual(switchArgs({ name: "a" }), ["switch", "a"]);
  assert.deepEqual(switchArgs({ name: "x", remote: "origin", ref: "origin/x" }), ["switch", "--track", "-c", "x", "origin/x"]);
  assert.deepEqual(switchArgs({ name: "n", fresh: true }), ["switch", "-c", "n"]);
  assert.ok(diverged("fatal: Not possible to fast-forward, aborting."));
  assert.ok(!diverged("fatal: couldn't find remote ref"));
});

test("switchRisk: tracked changes ask first, conflicts block, untracked files stay", () => {
  const st = parseStatus("## main\0M  a.js\0 M b.js\0?? n.txt\0");
  const r = switchRisk(st.files);
  assert.deepEqual([r.tracked.map((f) => f.path), r.conflicts.length, r.untracked], [["a.js", "b.js"], 0, 1]);
  assert.equal(switchRisk(parseStatus("## main\0UU c.js\0").files).conflicts.length, 1);
  assert.equal(switchRisk(parseStatus("## main\0?? n.txt\0").files).tracked.length, 0);
  assert.equal(stashMessage("main", "feat/x"), "herdr-ranch: main before switching to feat/x");
  assert.equal(stashMessage(null, "x"), "herdr-ranch: detached before switching to x");
});

test("accounts: per space, worktree spaces follow the repository's, removing clears its spaces", () => {
  state.shared["ranch-accounts"] = undefined;
  const work = addAccount({ label: "Work", claudeDir: "~/.claude-work", ghUser: "octo-work" });
  const repo = { main: "/src/r", on: null };
  setAccount({ id: "s1" }, repo, work);
  assert.equal(accountOf({ id: "s1" }, repo).label, "Work");
  assert.equal(accountOf({ id: "wt" }, repo).label, "Work");
  assert.equal(accountOf({ id: "other" }, { main: "/src/x", on: null }), null);
  setAccount({ id: "s1" }, repo, null);
  assert.equal(accountOf({ id: "s1" }, repo), null);
  setAccount({ id: "s1" }, repo, work);
  removeAccount(work.id);
  assert.equal(accountOf({ id: "s1" }, repo), null);
  assert.deepEqual(state.shared["ranch-accounts"], { accounts: [], spaces: {} });
});

test("accounts: checks, the sh that sets the variables (no token on the command line), gh's accounts", () => {
  assert.equal(checkAccount({ label: "Work", claudeDir: "~/.claude-work" }), "");
  assert.match(checkAccount({ label: "Work" }), /Claude Code folder, a GitHub user/);
  assert.match(checkAccount({ label: "x", claudeDir: "~/a'b" }), /folder/);
  assert.match(checkAccount({ label: "x", ghUser: "a b" }), /GitHub/);
  assert.equal(envScript({ id: "work-1", claudeDir: "~/.claude-work" }), `export HERDR_RANCH_ACCOUNT=work-1; export CLAUDE_CONFIG_DIR="$HOME"'/.claude-work'`);
  const sh = envScript({ claudeDir: "~/.claude-work", ghUser: "octo" });
  assert.equal(sh, `export CLAUDE_CONFIG_DIR="$HOME"'/.claude-work'; GH_TOKEN=$(gh auth token --user 'octo' 2>/dev/null) && export GH_TOKEN || echo 'herdr-ranch: no gh token for octo (gh auth login)' >&2`);
  const argv = argvAs({ claudeDir: "/opt/c" }, "claude");
  assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
  assert.match(argv[2], /^export CLAUDE_CONFIG_DIR='\/opt\/c'; claude; exec /);
  assert.deepEqual(parseGhAccounts("  ✓ Logged in to github.com account alice (keyring)\n  - Active account: true\n  ✓ Logged in to github.com account bob-2 (keyring)"), ["alice", "bob-2"]);
});

test("gitState: the git button's color, most pressing first", async () => {
  const { gitState } = await import("../herdr-ranch-spaces/mods/herdr-ranch-spaces/extras.js");
  const st = (c, g) => gitState(c, g).state;
  assert.equal(st(null, {}), "unknown");
  assert.equal(st({ changes: 2, unpushed: 0 }, { ahead: 0, behind: 3 }), "dirty");
  assert.equal(st({ changes: 0, unpushed: 0 }, { ahead: 0, behind: 3 }), "behind");
  assert.equal(st({ changes: 0, unpushed: 1 }, { ahead: 1, behind: 3 }), "diverged");
  assert.equal(st({ changes: 0, unpushed: 2 }, { ahead: 0, behind: 0 }), "ahead");
  assert.equal(st({ changes: 0, unpushed: 0 }, { ahead: 0, behind: 0 }), "sync");
  assert.equal(gitState({ changes: 0, unpushed: 0 }, {}).color, "ansi2");
});

test("runAs: any program as an account, its arguments after the exports", () => {
  const argv = runAs({ claudeDir: "~/.claude-w" }, ["claude", "--model", "opus"]);
  assert.deepEqual(argv.slice(0, 2), ["sh", "-c"]);
  assert.match(argv[2], /^export CLAUDE_CONFIG_DIR="\$HOME"'\/\.claude-w'; exec "\$@"$/);
  assert.deepEqual(argv.slice(3), ["sh", "claude", "--model", "opus"]);
});

test("notPushed: commits on no remote, none without a remote", async () => {
  const { notPushed, parseCommits } = await import("../herdr-ranch-spaces/mods/herdr-ranch-spaces/git.js");
  assert.deepEqual(parseCommits("9d90a0d\tFix it\tGareth E\t1700000000\n"), [{ hash: "9d90a0d", subject: "Fix it", author: "Gareth E", at: 1700000000 }]);
  state.exec = (cmd, args) => (args[0] === "remote" ? { code: 0, stdout: "origin\n" } : { code: 0, stdout: "a1\tOne\tX\t1\nb2\tTwo\tY\t2\n" });
  assert.equal((await notPushed("/w", null)).length, 2);
  state.exec = (cmd, args) => (args[0] === "remote" ? { code: 0, stdout: "" } : { code: 0, stdout: "a1\tOne\tX\t1\n" });
  assert.deepEqual(await notPushed("/w", null), []);
  state.exec = null;
});

test("worktreesWithWork: a checkout not due keeps its last answer, without running git for it", async () => {
  const { worktreesWithWork } = await import("../herdr-ranch-spaces/mods/herdr-ranch-spaces/git.js");
  const ran = [];
  state.exec = (cmd, args, o) => {
    ran.push([o?.cwd, ...args].join(" "));
    if (args[0] === "worktree") return { code: 0, stdout: "worktree /r\nbranch refs/heads/main\n\nworktree /w/a\nbranch refs/heads/a\n\nworktree /w/b\nbranch refs/heads/b\n" };
    if (args[0] === "remote") return { code: 0, stdout: "origin\n" };
    if (args.includes("status")) return { code: 0, stdout: " M x\0" };
    return { code: 0, stdout: "2\n" };
  };
  const prev = [{ path: "/w/b", changes: 0, unpushed: 5, readAt: 1 }];
  const list = await worktreesWithWork("/r", null, prev, (p) => p !== "/w/b");
  assert.deepEqual(list.map((c) => [c.path, c.changes, c.unpushed]), [["/r", 1, 2], ["/w/a", 1, 2], ["/w/b", 0, 5]]);
  assert.ok(!ran.some((r) => r.startsWith("/w/b ")));
  state.exec = null;
});

import { readLanes } from "../herdr-ranch-spaces/mods/herdr-ranch-spaces/extras.js";

test("readLanes: each machine on its own; a failed read or a machine away drops its lanes", async () => {
  const line = "web_2\trunning\t/srv\t2\thttps://a.test/\tdb\tP-1\tP-1\tweb=/w/P-1\t2026-11-17 02:00:00 +1000 AEST";
  const flush = () => new Promise((r) => setTimeout(r, 0));
  state.spaces = [{ id: "s1", machine: null }, { id: "s2", machine: "box" }];
  state.machines = [{ name: "box", layout: "unavailable" }];
  const asked = [];
  state.exec = (cmd, args) => { asked.push(cmd); return { code: 0, stdout: line, stderr: "" }; };
  const v = { lanes: { box: [{ dir: "/old", lanes: [] }] }, lanesRead: {} };
  let changes = 0;
  readLanes(v, () => changes++);
  await flush();
  assert.equal(asked.length, 1, "the machine away isn't asked");
  assert.equal(v.lanes.box, undefined, "and its old lanes go");
  assert.equal(v.lanes[""][0].lanes[0].n, 2);
  readLanes(v, () => changes++);
  await flush();
  assert.equal(asked.length, 1, "not asked again within LANES_EVERY");
  v.lanesRead[""] = 1; // due again
  state.exec = () => ({ code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" });
  readLanes(v, () => changes++);
  await flush();
  assert.equal(v.lanes[""], undefined, "a failed read drops the lanes");
  assert.equal(changes, 3);
  state.exec = null; state.machines = []; state.spaces = [];
});

test("defaultLabel: Default until named; a name survives other account changes; empty goes back", () => {
  state.shared["ranch-accounts"] = { accounts: [], spaces: {} };
  assert.equal(defaultLabel(), "Default");
  setDefaultLabel("  Me  ");
  assert.equal(defaultLabel(), "Me");
  assert.equal(defaultLetter(), "M");
  const a = addAccount({ label: "Work", claudeDir: "~/.claude-work" });
  removeAccount(a.id);
  assert.equal(defaultLabel(), "Me");
  setDefaultLabel("");
  assert.equal(defaultLabel(), "Default");
  assert.equal("defaultLabel" in state.shared["ranch-accounts"], false);
});

test("new space: typed folders, ~ and suggestions", () => {
  const H = "/Users/test";
  assert.equal(resolveFolder("~", H), H);
  assert.equal(resolveFolder("~/dev", H), `${H}/dev`);
  assert.equal(resolveFolder("dev/x", H), `${H}/dev/x`);
  assert.equal(resolveFolder("/opt", H), "/opt");
  assert.equal(resolveFolder("  ", H), "");
  assert.equal(tilde(`${H}/dev/`, H), "~/dev");
  assert.equal(tilde("/opt/x", H), "/opt/x");
  assert.deepEqual(splitTyped("~/dev/her", H), [`${H}/dev`, "her"]);
  assert.deepEqual(splitTyped("~/dev/", H), [`${H}/dev`, ""]);
  assert.deepEqual(splitTyped("~", H), [H, ""]);
  assert.deepEqual(splitTyped("", H), [H, ""]);
  assert.deepEqual(splitTyped("/op", H), ["/", "op"]);
  const kids = ["herdr", "Zebra", "my-herdr", ".hidden"];
  const used = [`${H}/dev/herdr`, `${H}/work/app`];
  assert.deepEqual(suggestions("~/dev/her", H, kids, used), [`${H}/dev/herdr`, `${H}/dev/my-herdr`]);
  assert.deepEqual(suggestions("~/dev/.h", H, kids, []), [`${H}/dev/.hidden`]);
  assert.deepEqual(suggestions("", H, ["dev"], used), [...used, `${H}/dev`]);
  assert.deepEqual(suggestions("/op", H, ["opt", "usr"], []), ["/opt"]);
});

test("defaultGhUser: no account's terminals start as its GitHub login; an account keeps its own", () => {
  state.shared["ranch-accounts"] = { accounts: [], spaces: {} };
  assert.equal(launchAs(null), null);
  setDefaultGhUser(" octo-me ");
  assert.equal(defaultGhUser(), "octo-me");
  assert.deepEqual(launchAs(null), { ghUser: "octo-me" });
  assert.match(argvAs(launchAs(null))[2], /gh auth token --user 'octo-me'/);
  assert.doesNotMatch(argvAs(launchAs(null))[2], /HERDR_RANCH_ACCOUNT|CLAUDE_CONFIG_DIR/);
  const work = { id: "w", label: "Work", ghUser: "octo-work" };
  assert.equal(launchAs(work), work);
  setDefaultGhUser("");
  assert.equal(launchAs(null), null);
  assert.equal("defaultGhUser" in state.shared["ranch-accounts"], false);
});

test("defaultBadge: no letter while Default; once named, its letter on a neutral colour", () => {
  state.shared["ranch-accounts"] = { accounts: [], spaces: {} };
  assert.equal(defaultBadge(), null);
  setDefaultLabel("Gareth");
  const b = defaultBadge();
  assert.equal(accountLetter(b), "G");
  assert.equal(accountColor(b, { muted: "#999", ansi5: "#f0f" }), "#999");
  setDefaultLabel("");
});

test("ghAs: gh as a login through its token; plain gh for the active account; ghUserOf picks the login", async () => {
  state.shared["ranch-accounts"] = { accounts: [], spaces: {} };
  const seen = [];
  state.exec = (cmd, args) => { seen.push([cmd, args]); return { code: 0, stdout: "", stderr: "" }; };
  await ghAs("", ["repo", "list"]);
  await ghAs("octo-work", ["repo", "list"]);
  state.exec = null;
  assert.deepEqual(seen[0], ["gh", ["repo", "list"]]);
  assert.equal(seen[1][0], "sh");
  assert.match(seen[1][1][1], /gh auth token --user 'octo-work'.*exec gh "\$@"/);
  assert.deepEqual(seen[1][1].slice(2), ["sh", "repo", "list"]);
  assert.equal(ghUserOf({ ghUser: "w" }), "w");
  assert.equal(ghUserOf({ claudeDir: "~/.c" }), "");
  assert.equal(ghUserOf(null), "");
  setDefaultGhUser("me");
  assert.equal(ghUserOf(null), "me");
  setDefaultGhUser("");
});

test("accounts: a worktree of an account's repository can switch back to Default, for itself only", () => {
  state.shared["ranch-accounts"] = undefined;
  const personal = addAccount({ label: "Personal", ghUser: "me" });
  const repo = { main: "/src/clif", on: null };
  setAccount({ id: "main" }, repo, personal);
  assert.equal(accountOf({ id: "wt1" }, repo).label, "Personal");
  setAccount({ id: "wt1" }, repo, null);
  assert.equal(accountOf({ id: "wt1" }, repo), null);
  assert.equal(accountOf({ id: "wt2" }, repo).label, "Personal");
  assert.equal(accountOf({ id: "main" }, repo).label, "Personal");
  setAccount({ id: "main" }, repo, null);
  assert.equal(accountOf({ id: "main" }, repo), null);
  setAccount({ id: "wt1" }, repo, null);
  assert.deepEqual(Object.keys(state.shared["ranch-accounts"].spaces), []);
});

test("updateAccount: label, folder and login change in place; the id and its spaces stay", () => {
  state.shared["ranch-accounts"] = undefined;
  const a = addAccount({ label: "Personal", claudeDir: "~/.claude-p", ghUser: "me" });
  const repo = { main: "/src/r", on: null };
  setAccount({ id: "s1" }, repo, a);
  const b = updateAccount(a.id, { label: "Home", claudeDir: "", ghUser: "me2" });
  assert.deepEqual(b, { id: a.id, label: "Home", ghUser: "me2" });
  assert.equal(accountOf({ id: "s1" }, repo).label, "Home");
});

test("accounts: a Codex folder is a sign-in of its own; envScript exports CODEX_HOME", () => {
  assert.equal(checkAccount({ label: "Codex only", codexHome: "~/.codex-p" }), "");
  assert.match(checkAccount({ label: "x", codexHome: "codex" }), /Codex/);
  assert.match(checkAccount({ label: "x" }), /at least one/);
  assert.match(envScript({ codexHome: "~/.codex-p" }), /export CODEX_HOME="\$HOME"'\/\.codex-p'/);
  state.shared["ranch-accounts"] = undefined;
  const a = addAccount({ label: "P", codexHome: "~/.codex-p", claudeDir: "" });
  assert.deepEqual(a, { id: a.id, label: "P", codexHome: "~/.codex-p" });
});

test("repoName: a repo is named after its project folder, a bare one and a hidden .bare included (Herdr 0.1.17)", () => {
  assert.equal(repoName("/x/clif/.git"), "clif");
  assert.equal(repoName("/x/clif.git"), "clif");
  assert.equal(repoName("/x/clif/.bare"), "clif");
});

// launcher.js: Claude Code from Herdr's menus as the space's account, through launch.sh.
import { launchScript, withClaudeRun, claudeRun } from "../herdr-ranch-spaces/mods/herdr-ranch-spaces/launcher.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("launchScript: the space's account, else its repository's, else the default's GitHub login", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "launch-"))), repo = join(dir, "repo"), other = join(dir, "other"), bin = join(dir, "bin");
  for (const d of [repo, other, bin]) mkdirSync(d);
  for (const d of [repo, other]) execFileSync("git", ["init", "-q", d]);
  // hc answers with the terminal's labels; gh with a token per login.
  writeFileSync(join(bin, "hc"), '#!/bin/sh\n[ "$2" = t1 ] && echo \'{"labels":{"herdr.space":"sp1","where":"x"}}\'\n', { mode: 0o755 });
  writeFileSync(join(bin, "gh"), '#!/bin/sh\necho "tok-$4"\n', { mode: 0o755 });
  const all = {
    accounts: [{ id: "personal-1", label: "Personal", claudeDir: "~/.claude-personal", ghUser: "me" }],
    spaces: { sp1: { account: "personal-1", main: "/elsewhere", on: null }, sp2: { account: "personal-1", main: repo, on: null } },
    defaultGhUser: "work",
  };
  const file = join(dir, "launch.sh");
  writeFileSync(file, launchScript(all));
  const run = (cwd, term) => execFileSync("sh", ["-c", `. "$1"; printf '%s|%s|%s' "$CLAUDE_CONFIG_DIR" "$GH_TOKEN" "$HERDR_RANCH_ACCOUNT"`, "sh", file],
    { cwd, env: { PATH: `${bin}:${process.env.PATH}`, HOME: "/h", ...(term ? { HC_TERMINAL_ID: term } : {}) } }).toString();
  assert.equal(run(other, "t1"), "/h/.claude-personal|tok-me|personal-1"); // its space
  assert.equal(run(repo, null), "/h/.claude-personal|tok-me|personal-1"); // its repository
  assert.equal(run(other, null), "|tok-work|"); // neither: the default's login
});

test("withClaudeRun: sets claude's run, keeps the rest, leaves your own run alone", () => {
  const mine = claudeRun("/app");
  assert.deepEqual(JSON.parse(withClaudeRun(null, "/app")), { programs: { claude: { run: mine } } });
  const kept = JSON.parse(withClaudeRun('{"programs":{"lazygit":{"name":"Git"},"claude":{"name":"C"}},"shells":["xonsh"]}', "/app"));
  assert.deepEqual(kept, { programs: { lazygit: { name: "Git" }, claude: { name: "C", run: mine } }, shells: ["xonsh"] });
  assert.equal(withClaudeRun('{"programs":{"claude":{"run":["my-claude"]}}}', "/app"), null);
  assert.equal(withClaudeRun("{ bad", "/app"), null);
  const same = withClaudeRun(null, "/app");
  assert.equal(withClaudeRun(same, "/app"), same);
});

test("launch.sh resume: a plain start gets an id and a signed OSC 7577; --ranch-resume resumes or starts fresh", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "resume-"))), bin = join(dir, "bin"), cfg = join(dir, "cfg");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), '#!/bin/sh\necho "ARGS $*"\n', { mode: 0o755 });
  const file = join(dir, "launch.sh");
  writeFileSync(file, launchScript({}, "/app"));
  const run = (args, env) => execFileSync("sh", ["-c", `. ${file}; exec claude "$@"`, "sh", ...args],
    { cwd: dir, env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, HERDR_RANCH_ACCOUNT: "x", CLAUDE_CONFIG_DIR: cfg, ...env } }).toString();
  const out = run([], { OSC7577_TOKEN: "tok" });
  const m = /\x1b\]7577;(.*?):mac=([0-9a-f]{64})\x1b\\/.exec(out);
  assert.ok(m, out);
  assert.equal(createHash("sha256").update(`${m[1]}:tok`).digest("hex"), m[2]);
  const id = /ARGS --session-id ([0-9a-f-]{36})$/m.exec(out)?.[1];
  assert.ok(id, out);
  const f = Object.fromEntries(m[1].split(":").map((kv) => kv.split(/=(.*)/s).slice(0, 2)));
  const argv = f.argv.split(",").map((x) => Buffer.from(x, "base64").toString());
  assert.deepEqual([argv[0], argv[1], argv[3], argv[4], argv[5]], ["sh", "-c", "sh", "--ranch-resume", id]);
  assert.equal(Buffer.from(f.cwd, "base64").toString(), dir);
  // No token, or a start that picks its conversation: nothing announced, arguments untouched.
  assert.equal(run(["--continue"], { OSC7577_TOKEN: "tok" }).trim(), "ARGS --continue");
  assert.equal(run(["hi"], {}).trim(), "ARGS hi");
  // Back after a restart: fresh with the same id until it has messages, then --resume.
  assert.match(run(["--ranch-resume", id], {}), new RegExp(`ARGS --session-id ${id}$`, "m"));
  const proj = join(cfg, "projects", dir.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(proj, { recursive: true }); writeFileSync(join(proj, `${id}.jsonl`), "{}\n");
  assert.match(run(["--ranch-resume", id], {}), new RegExp(`ARGS --resume ${id}$`, "m"));
});
