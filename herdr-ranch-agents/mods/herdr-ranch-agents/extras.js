// What Herdr Ranch adds to Herdr's agents list (main.js is a copy of Herdr's own `agents` mod,
// changed only where it calls into this file; RECIPE.md lists those places): for each Claude Code
// agent on this computer, its context in use (a chip that opens a popup of stats), its task list
// and its running subagents, read from Claude Code's own files (claude.js).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, agents, terminals, home, shared, setShared, panes, spaces, run, notify, hc, setBadge, checking } from "herdr";
import { bringBack } from "./revive.js";
import { remember, watchRecords, startResume, autoOn, setAuto } from "./resume.js";
import { accounts, accountOf, defaultLabel, defaultBadge, defaultLetter, accountColor, accountLetter, accountParts, expand } from "./accounts.js";
import { worktreeProps, worktreeLines, WORKTREE_H } from "./worktree.js";
import { isCodex, refreshCodex, codexSnapshot, codexModel, codexShort, restartCodexAgent } from "./codex.js";
import { isAgy, refreshAgy, agySnapshot, agyShort, restartAgyAgent } from "./antigravity.js";
import { loadPrices, priceFor, costOf } from "./prices.js";
import { openSubagent } from "./subview.js";
import { liveSessions, configDirs, pickSession, projectDir, firstRead, readSince, subagents, apply, totals, windowOf, tokens, taskList } from "./claude.js";

export const MOD = "herdr-ranch-agents";
const SPIN = "mods/workspace-chrome/spinner.svg";
const TICK = 4000, SESSIONS_EVERY = 15000, IDLE_EVERY = 20000, STUCK = 90000;
const TASK_GLYPH = { completed: "☑", in_progress: "◐", pending: "☐" };

// Herdr's agents() lists only terminals whose agent is reporting a status right now. An agent that
// stopped reporting (Claude Code can go quiet mid-session) would drop off while it still runs.
// liveAgents() keeps it, from its pane: the list and the watcher both use it, so a quiet agent keeps
// its row, chip, tasks and subagents. Its status is the terminal's own word (error counts as
// blocked), "unknown" when it has none. agents()' order is kept; a quiet one goes after the last
// agent of its tab, else of its space or the spaces before it. Pass the snapshots the caller
// already read (each host read copies a whole list).
const WORD = { error: "blocked" };
const STATUSES = new Set(["blocked", "done", "working", "idle"]);
export function liveAgents(list, all = terminals(), ps = panes(), sp = spaces(), keep = null) {
  const have = new Set(list.map((a) => a.address));
  const tabs = new Map(sp.flatMap((s) => s.tabs.map((tb) => [tb.id, { s, tb }])));
  const spaceAt = new Map(sp.map((s, i) => [s.id, i]));
  const term = new Map(all.map((x) => [x.address, x]));
  const out = [...list];
  for (const p of ps) {
    // `keep`: terminals being brought back keep their row while the pane is a shell between two runs.
    if (!p.terminal || p.status || have.has(p.terminal) || !tabs.has(p.tab) || !(p.program?.agent || p.app || keep?.has(p.terminal))) continue;
    have.add(p.terminal); // a terminal in two panes: one row
    const { s, tb } = tabs.get(p.tab), x = term.get(p.terminal);
    const word = WORD[x?.status] ?? x?.status;
    const q = { address: p.terminal, pane: p.pane, space: s.id, space_name: s.name, tab: tb.id, tab_index: tb.index, tab_name: tb.name,
      status: STATUSES.has(word) ? word : "unknown", app: p.app, program: p.program, title: p.title, seq: 0,
      pinned: Boolean(x?.labels?.["herdr.pinned"]), focused: p.focused, quiet: true };
    const si = spaceAt.get(s.id);
    let at = -1;
    out.forEach((a, i) => { const ai = spaceAt.get(a.space); if (ai !== undefined && (ai < si || (ai === si && a.tab_index <= q.tab_index))) at = i; });
    out.splice(at + 1, 0, q);
  }
  return out;
}

const isClaude = (a) => (a.app === "claude-code" || a.program?.key === "claude") && !a.address.includes("/");

// The watcher: every few seconds, for each Claude Code agent here, what was added to its session.
export function start(v, cx) {
  v.accountFilter = load("agents.account", null);
  v.claude = new Map(); // agent address -> { id, file, dir, st, offset, subs, read, started }
  v.openTasks = new Set();
  v.reviving = new Set(); // agents being brought back (revive.js)
  v.lost = new Map(); // terminals whose session a restart took, waiting for a click (resume.js)
  v.seenRestart = shared(KEY_RESTART)?.at ?? 0;
  v.instance = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; // claims a Restart ask
  v.sessions = []; v.sessionsAt = 0;
  const tick = (cx) => {
    restartAsked(v, cx);
    // One pass at a time. A pass stuck on a command that never returns (hc and some reads have no
    // timeout) would freeze the list on its last state, running subagents and all: after STUCK
    // another pass starts, and the stuck one, should it ever end, leaves the flag alone.
    if (v.reading && Date.now() - v.readingSince < STUCK) return;
    const pass = v.readPass = (v.readPass ?? 0) + 1;
    v.reading = true; v.readingSince = Date.now();
    cx.spawn(async (cx) => {
      try { if (await refresh(v)) cx.notify(); } catch { /* next tick */ }
      // Resume after a restart (resume.js): remember each session, bring back the ones a restart took.
      if (!checking()) try { const all = terminals(); await remember(v, all); await watchRecords(v, cx, all); } catch { /* next tick */ }
      // An agent on another account than its space's, with no message yet: restarted as the space's.
      if (!checking()) try { autoAccount(v); } catch { /* next tick */ }
      // Codex agents (codex.js): their conversation, model and context.
      try { const all = terminals(); if (await refreshCodex(v, liveAgents(agents(), all).filter(isCodex), all)) cx.notify(); } catch { /* next tick */ }
      // Antigravity agents (antigravity.js): their conversation, model and context.
      try { const all = terminals(); if (await refreshAgy(v, liveAgents(agents(), all).filter(isAgy), all)) cx.notify(); } catch { /* next tick */ }
      if (pass === v.readPass) v.reading = false;
    });
  };
  tick(cx);
  cx.timer.every(TICK, tick);
  // Your prices for Codex and Antigravity models (prices.js), read again every minute.
  v.prices = {};
  const prices = () => { loadPrices().then((p) => { v.prices = p; }).catch(() => null); };
  prices();
  cx.timer.every(60000, prices);
  // The Dock icon's badge: how many agents need you (Herdr sets none itself).
  if (!checking()) {
    const badge = () => { const text = badgeText(agents()); if (text !== v.badge) { v.badge = text; setBadge(text); } };
    badge();
    cx.timer.every(1000, badge);
  }
}

// The Dock badge's text: the agents under "Needs you" (blocked), or null for none.
export function badgeText(list) {
  const n = (list ?? []).filter((a) => a.status === "blocked").length;
  return n ? String(n) : null;
}

// A terminal's foreground process (hc get), kept while it's one of the candidates' processes.
async function foregroundPid(v, address, candidates) {
  v.pids ??= new Map();
  const known = v.pids.get(address);
  if (known != null && candidates.some((c) => String(c.pid) === String(known))) return known;
  const r = await hc(["get", address, "--json"]).catch(() => null);
  let pid = null;
  try { pid = r?.code === 0 ? JSON.parse(r.stdout)?.foreground?.pid ?? null : null; } catch { /* not JSON */ }
  if (pid != null) v.pids.set(address, pid);
  return pid;
}

async function refresh(v) {
  const now = Date.now();
  const all = terminals();
  const mine = liveAgents(agents(), all).filter(isClaude);
  if (!mine.length) { const had = v.claude.size > 0; v.claude.clear(); return had; }
  if (now - v.sessionsAt > SESSIONS_EVERY) { v.sessions = await liveSessions(configDirs(home(), shared("ranch-accounts"))); v.sessionsAt = now; }
  const cwd = new Map(all.map((t) => [t.address, t.cwd]));
  let changed = false;
  const seen = new Set();
  for (const a of mine) {
    seen.add(a.address);
    const at = cwd.get(a.address);
    let candidates = v.sessions.filter((s) => s.cwd === at).map((s) => ({ ...s, title: [...v.claude.values()].find((c) => c.id === s.sessionId)?.st.title }));
    // Several sessions in its folder: the terminal's foreground process tells which is its own.
    let pid = candidates.length > 1 ? await foregroundPid(v, a.address, candidates) : null;
    // None: Herdr's folder for the terminal is out of date (the session started elsewhere, or its
    // folder moved). Its foreground process names the session.
    if (!candidates.length) { pid = await foregroundPid(v, a.address, v.sessions); candidates = v.sessions.filter((s) => pid != null && String(s.pid) === String(pid)); }
    const s = pickSession(candidates, a.title, pid);
    let c = v.claude.get(a.address);
    if (!s) { if (c) { v.claude.delete(a.address); changed = true; } continue; }
    if (!c || c.id !== s.sessionId) {
      const dir = `${projectDir(s.configDir, s.cwd)}/${s.sessionId}`, file = `${dir}.jsonl`;
      const { st, size } = await firstRead(file);
      c = { id: s.sessionId, file, dir, st, offset: size, subs: [], read: now, started: s.startedAt ?? null, configDir: s.configDir, cwd: s.cwd ?? null };
      c.subs = await subagents(dir, file);
      v.claude.set(a.address, c);
      changed = true;
      continue;
    }
    // Working: every tick; otherwise now and then.
    if (a.status !== "working" && now - c.read < IDLE_EVERY) continue;
    c.read = now;
    const more = await readSince(c.file, c.offset);
    if (more.records.length) { apply(c.st, more.records); c.offset = more.offset; changed = true; }
    const subs = await subagents(c.dir, c.file);
    if (JSON.stringify(subs) !== JSON.stringify(c.subs)) { c.subs = subs; changed = true; }
  }
  for (const k of [...v.claude.keys()]) if (!seen.has(k)) { v.claude.delete(k); changed = true; }
  return changed;
}

// What the popup shows, as plain data (the popup is a copy of its own and can't read the list's state).
export function snapshot(c) {
  const st = c.st, tot = totals(st), win = Math.max(windowOf(st), st.context > 200_000 ? 1_000_000 : 0), tl = taskList(st);
  return {
    title: st.title, model: st.model, effort: st.effort, mode: st.mode, context: st.context, window: win, guessed: !/\[1m\]/i.test(`${st.requested ?? ""}`),
    replies: tot.replies, output: tot.output, input: tot.input + tot.cacheWrite, cacheRead: tot.cacheRead, cost: st.cost, started: c.started,
    tasks: tl.list.map((t) => [t.status, t.subject]), tasksDone: tl.done,
    subs: c.subs.map((s) => [s.type, s.description, s.done, { kind: s.kind, file: s.file }]), session: c.id,
    apiError: st.apiError?.text ?? null,
  };
}

const pct = (c) => Math.round((100 * c.st.context) / Math.max(windowOf(c.st), c.st.context > 200_000 ? 1_000_000 : 0));
const tone = (t, p) => (p >= 85 ? t.ansi1 : p >= 60 ? t.ansi3 : t.dim);

// The pill at the far right of every agent row, in the style of the Spaces git pill: fixed
// width, tinted by how full the context is (ansi2, ansi3 from 60%, ansi1 from 85%; red when the
// agent needs you), with the agent's status first (`status`: main.js's spinner, dot, ring or !),
// then the model (cut short) and the context in use. An agent without Claude Code's
// records (another agent, another machine, not read yet) gets a grey pill with its program.
// A click opens the agent's menu (statsMenu).
const PILL_W = 84, PILL_H = 20;
const FAMILY = /^claude-([a-z]+)/;
const shortModel = (id) => { const m = FAMILY.exec(id ?? ""); return m ? m[1].charAt(0).toUpperCase() + m[1].slice(1) : id ?? "Claude"; };
const level = (t, p) => (p >= 85 ? t.ansi1 : p >= 60 ? t.ansi3 : t.ansi2);
// The agent's menu, from its pill or a right-click on its row.
export function openAgentMenu(v, a) {
  const c = v.claude?.get(a.address), x = v.codex?.get(a.address), g = v.agy?.get(a.address);
  const s = c?.st.context ? snapshot(c) : x ? codexSnapshot(x, (a.title ?? "").split(" | ")[0].trim()) : g ? agySnapshot(g) : null;
  // Codex and Antigravity: a cost from your prices (prices.js), when one matches the model.
  if (s?.kind === "codex") s.cost = costOf(s.totals, priceFor(v.prices, s.model ?? s.modelText));
  const name = c?.st.context ? shortModel(c.st.model) : c ? "Claude" : x ? codexModel(x.st.model) : g ? g.st.model ?? "Antigravity" : a.program?.name ?? "Agent";
  // Restart: only a Claude Code agent here whose conversation the watcher knows (revive.js).
  // Codex and Antigravity: one whose conversation was found, and sure of (codex.js, antigravity.js).
  const restart = ((Boolean(c?.id) && isClaude(a)) || (Boolean(x?.id) && x.sure && isCodex(a)) || (Boolean(g?.id) && g.sure && isAgy(a))) && !v.reviving.has(a.address);
  const worktree = worktreeProps(v, a);
  // Resume after a restart (resume.js): on unless this terminal has it off. Claude Code here only.
  const resume = isClaude(a) ? autoOn(terminals().find((x) => x.address === a.address)?.labels) : null;
  // On another account than its space's: Restart as that one (revive.js, opts.as).
  const moveTo = isClaude(a) && !v.reviving.has(a.address) ? accountTarget(v, a)?.label ?? null : null;
  const props = { stats: s, menu: true, pane: a.pane, name, terminal: a.address, pinned: Boolean(a.pinned), restart, worktree, resume, moveTo };
  // As high as the rows it has: a Codex or other agent has fewer than a Claude Code one.
  openOverlay({ mod: MOD, kind: "popup", at: "pointer", width: 280, height: menuHeight(s, props) + (worktree ? WORKTREE_H : 0), props });
}

// The menu is its own view (a popup): its Restart asks the list, which knows the session, through
// KEY_RESTART. The list's timer (start) looks for a new ask each tick and restarts that agent
// (bringBack, restart); a task spawned from render doesn't last.
export const KEY_RESTART = "agents.restart";
function restartAsked(v, cx) {
  const ask = shared(KEY_RESTART);
  if (!ask?.at || ask.at === v.seenRestart) return;
  v.seenRestart = ask.at;
  if (Date.now() - ask.at > 60000) return; // an old ask, from before a reload
  // Every Agents list (one per window) sees the ask: one claims it. Each writes its id; after a
  // moment, only the list whose id is still there acts, so one click restarts once.
  if (ask.claimed) return;
  setShared(KEY_RESTART, { ...ask, claimed: v.instance });
  cx.spawn(async (cx) => {
    await cx.sleep(600);
    const now = shared(KEY_RESTART);
    if (now?.at !== ask.at || now.claimed !== v.instance) return;
    const a = liveAgents(agents(), terminals()).find((x) => x.address === ask.terminal);
    if (a && isCodex(a)) restartCodexAgent(v, a, cx);
    else if (a && isAgy(a)) restartAgyAgent(v, a, cx, notify);
    else if (a && ask.as) { const as = accountTarget(v, a); if (as) bringBack(v, a, cx, true, { as }); }
    else if (a) bringBack(v, a, cx, true);
    else notify({ title: "Couldn't restart the agent", body: "It isn't in the list any more.", level: "warning" });
  });
}

export function statsChip(v, a, t, status = null) {
  const c = v.claude?.get(a.address), known = Boolean(c?.st.context);
  const p = known ? pct(c) : null;
  // Stopped by Claude Code itself (a usage limit, an API error): red, "limit" or "error".
  const err = c?.st.apiError?.text ?? null, limit = err && /limit/i.test(err);
  // Codex (codex.js): its model and context, from its conversation's records.
  // Antigravity (antigravity.js) the same way.
  const cx_ = !c ? v.codex?.get(a.address) : null, ag = !c && !cx_ ? v.agy?.get(a.address) : null, x = cx_ ?? ag;
  const xp = x?.st.window ? Math.round((100 * (x.st.context ?? 0)) / x.st.window) : null;
  const color = a.status === "blocked" || err ? t.blocked : known ? level(t, p) ?? t.dim : xp != null ? level(t, xp) ?? t.dim : t.dim;
  const left = known ? shortModel(c.st.model) : c ? "Claude" : x?.st.model ? (ag ? agyShort(x.st.model) : codexShort(x.st.model)) : a.program?.name ?? "Agent";
  const right = err ? (limit ? "limit" : "error") : known ? `${p}%` : c ? "…" : xp != null ? `${xp}%` : x ? "…" : "—";
  return h_flex().id(`stats-${a.address}`).flex_none().w(PILL_W).h(PILL_H).gap(4).px(6).items_center().rounded(4)
    .border_1().border_color(color + "55").bg(color + "14").text_size(12).text_color(color).cursor_pointer()
    .hover((x) => x.bg(color + "2a"))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); openAgentMenu(v, a); })
    // The status icons carry their own margins: a fixed box centres each the same way.
    .when(Boolean(status), (el) => el.child(h_flex().w(14).ml(-2).flex_none().items_center().justify_center().child(status)))
    .child(div().flex_1().min_w(0).truncate().child(left))
    .child(div().flex_none().font_semibold().child(right));
}

// The agent's menu: a summary at the top, then what you can do with it. A new entry goes in
// menuItems() (and menuHeight() counts it). stats is null for an agent without Claude Code's records.
function menuItems(p) {
  const s = p.stats;
  return [
    s ? { id: "details", label: "Usage details", hint: "›", go: () => openOverlay({ mod: MOD, kind: "popup", at: "pointer", width: 320, height: (s.kind === "codex" ? 340 : 460) + (s.kind === "codex" && s.subs?.length ? 28 + 20 * Math.min(6, s.subs.length) : 0), props: { stats: s } }) } : null,
    p.pane ? { id: "focus", label: "Go to terminal", go: () => run("pane.focus", { pane: p.pane }) } : null,
    p.terminal ? { id: "pin", label: p.pinned ? "Unpin" : "Pin to the top", go: () => run("terminal.pin", { terminal: p.terminal, pinned: !p.pinned }) } : null,
    p.restart ? { id: "restart", label: "Restart", hint: "exit and resume", go: () => setShared(KEY_RESTART, { terminal: p.terminal, at: Date.now() }) } : null,
    p.moveTo ? { id: "restart-as", label: `Restart as ${p.moveTo}`, hint: "its space's account", go: () => setShared(KEY_RESTART, { terminal: p.terminal, at: Date.now(), as: true }) } : null,
    p.resume != null ? { id: "resume-auto", label: p.resume ? "Don't resume after a restart" : "Resume after a restart", go: () => setAuto(p.terminal, !p.resume) } : null,
    s?.session ? { id: "copy-id", label: "Copy session ID", go: (cx) => { cx.write_to_clipboard(s.session); notify({ title: "Copied the session ID", body: s.session, level: "success", timeout: 2500 }); } } : null,
  ].filter(Boolean);
}
const ITEM_H = 30;
// p: the menu's props (default: every row an agent with stats can have).
export function menuHeight(s, p = { stats: s, pane: true, terminal: true, restart: true, resume: true, moveTo: "x" }) {
  const summary = s?.kind === "codex" ? 22 + 20 + (s.window ? 26 : 0) : s ? 22 + 20 + 26 + (s.tasks.length || s.subs.some((x) => !x[2]) ? 20 : 0) + (s.apiError ? 28 : 0) : 22;
  return 12 + summary + 9 + ITEM_H * menuItems(p).length + 10;
}
export function statsMenu(p, t) {
  const s = p.stats;
  if (!s) return v_flex().id("agent-menu").w_full().p(6).gap(1).bg(t.popover).text_size(12.5)
    .child(div().px(8).pt(4).pb(8).font_semibold().truncate().text_color(t.foreground).child(p.name ?? "Agent"))
    .when(Boolean(p.worktree), (el) => el.child(worktreeLines(p.worktree, t)))
    .child(div().h(1).mx(4).mb(4).bg(t.border))
    .children(menuRows(p, t));
  if (s.kind === "codex") {
    const used = s.window ? Math.min(1, s.context / s.window) : 0;
    return v_flex().id("agent-menu").w_full().p(6).gap(1).bg(t.popover).text_size(12.5)
      .child(v_flex().px(8).pt(4).pb(8).gap(3)
        .child(div().font_semibold().truncate().text_color(t.foreground).child(s.title))
        .child(div().truncate().text_size(12).text_color(t.muted).child(`${s.modelText ?? codexModel(s.model)}${s.effort ? ` · ${s.effort}` : ""}`))
        .when(Boolean(s.window), (el) => el.child(h_flex().gap(8).items_center().pt(2)
          .child(div().flex_1().h(5).rounded(3).bg(t.hover).child(div().h(5).rounded(3).w(Math.max(4, Math.round(150 * used))).bg(used >= 0.85 ? t.ansi1 : used >= 0.6 ? t.ansi3 : t.accent)))
          .child(div().flex_none().text_size(12).text_color(tone(t, used * 100)).child(`${Math.round(used * 100)}% · ${tokens(s.context)}`)))))
      .when(Boolean(p.worktree), (el) => el.child(worktreeLines(p.worktree, t)))
      .child(div().h(1).mx(4).mb(4).bg(t.border))
      .children(menuRows(p, t));
  }
  const used = Math.min(1, s.context / s.window), running = s.subs.filter((x) => !x[2]).length;
  const extra = [s.tasks.length ? `${s.tasksDone}/${s.tasks.length} tasks` : "", running ? `${running} subagent${running === 1 ? "" : "s"} running` : ""].filter(Boolean).join(" · ");
  return v_flex().id("agent-menu").w_full().p(6).gap(1).bg(t.popover).text_size(12.5)
    .child(v_flex().px(8).pt(4).pb(8).gap(3)
      .child(div().font_semibold().truncate().text_color(t.foreground).child(s.title ?? "Claude Code"))
      .child(div().truncate().text_size(12).text_color(t.muted).child(`${modelName(s.model)}${s.effort ? ` · ${s.effort}` : ""}`))
      .child(h_flex().gap(8).items_center().pt(2)
        .child(div().flex_1().h(5).rounded(3).bg(t.hover).child(div().h(5).rounded(3).w(Math.max(4, Math.round(150 * used))).bg(used >= 0.85 ? t.ansi1 : used >= 0.6 ? t.ansi3 : t.accent)))
        .child(div().flex_none().text_size(12).text_color(tone(t, used * 100)).child(`${Math.round(used * 100)}% · ${tokens(s.context)}`)))
      .when(Boolean(extra), (el) => el.child(div().truncate().text_size(12).text_color(t.dim).child(extra)))
      // What stopped it, in Claude Code's words (e.g. "You've hit your 5-hour limit · resets 3:30pm").
      .when(Boolean(s.apiError), (el) => el.child(div().mt(2).px(6).py(3).rounded(5).bg(t.blocked + "1a").text_size(12).text_color(t.blocked).truncate().child(s.apiError))))
    .when(Boolean(p.worktree), (el) => el.child(worktreeLines(p.worktree, t)))
    .child(div().h(1).mx(4).mb(4).bg(t.border))
    .children(menuRows(p, t));
}
function menuRows(p, t) {
  return menuItems(p).map((m) => h_flex().id(`menu-${m.id}`).h(ITEM_H).px(8).gap(8).rounded(7).items_center().cursor_pointer()
      .text_color(t.foreground).hover((x) => x.bg(t.hover))
      .on_click((_e, cx) => { closeOverlay(p.overlay); m.go(cx); })
      .child(div().flex_1().min_w(0).truncate().child(m.label))
      .when(Boolean(m.hint), (el) => el.child(div().flex_none().text_color(t.dim).child(m.hint))));
}

// On an agent that stopped reporting its status: a warning that says so and, for Claude Code here,
// a click that brings it back (revive.js). Herdr's own lists and next/previous agent skip it.
export function quietMark(v, a, t) {
  if (!a.quiet) return null;
  if (v.lost?.has(a.address) || v.resuming?.has(a.address)) return lostMark(v, a, t);
  const busy = v.reviving?.has(a.address), can = isClaude(a);
  return h_flex().id(`quiet-${a.address}`).flex_none().gap(4).items_center().px(5).h(18).rounded(4)
    .border_1().border_color(t.ansi3 + "66").bg(t.ansi3 + "1a").text_size(12).text_color(t.ansi3)
    .tooltip(busy ? "Bringing it back…" : `Not reporting its status to Herdr: Herdr's own lists and next/previous agent skip it.${can ? "\nClick to bring it back: stops its background session and resumes the conversation." : ""}`)
    .when(can && !busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.ansi3 + "33"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); bringBack(v, a, cx); }))
    .child(busy ? svg(SPIN).size(11).flex_none().spin(900) : div().flex_none().font_semibold().child("!"))
    .child(busy ? "Restarting" : can ? "Bring back" : "Quiet");
}

// On a terminal whose Claude Code session a restart took (resume.js): a click resumes it, with
// every option it ran with.
function lostMark(v, a, t) {
  const busy = v.resuming?.has(a.address), rec = v.lost?.get(a.address);
  return h_flex().id(`lost-${a.address}`).flex_none().gap(4).items_center().px(5).h(18).rounded(4)
    .border_1().border_color(t.ansi3 + "66").bg(t.ansi3 + "1a").text_size(12).text_color(t.ansi3)
    .tooltip(busy ? "Resuming…" : `A restart ended its Claude Code session${rec?.id ? ` ${rec.id.slice(0, 8)}` : ""}.\nClick to resume it here, as the account it ran as.`)
    .when(!busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.ansi3 + "33"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); startResume(v, a.address, cx); }))
    .child(busy ? svg(SPIN).size(11).flex_none().spin(900) : div().flex_none().font_semibold().child("↻"))
    .child(busy ? "Resuming" : "Resume");
}

// Rows under a Claude Code agent: its tasks (a summary that unfolds them) and its running subagents;
// under an Antigravity agent, its running subagents. A click on a subagent shows its work (subview.js).
export function claudeRows(v, a, t) {
  const c = v.claude?.get(a.address);
  const g = !c ? v.agy?.get(a.address) : null;
  if (!c && !g) return [];
  const out = [];
  const tl = c ? taskList(c.st) : { list: [] };
  const row = (id) => h_flex().id(id).pl(39).pr(8).h(24).flex_none().gap(6).items_center().rounded(8).text_size(12).text_color(t.muted);
  if (tl.list.length) {
    const open = v.openTasks.has(a.address);
    out.push(row(`tasks-${a.address}`).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { open ? v.openTasks.delete(a.address) : v.openTasks.add(a.address); cx.notify(); })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none().text_color(t.dim))
      .child(div().flex_none().text_color(tl.done === tl.list.length ? t.ansi2 : t.dim).child(`${tl.done}/${tl.list.length}`))
      .child(div().flex_1().min_w(0).truncate().child(tl.active ? tl.active.subject : tl.done === tl.list.length ? "All tasks done" : "Tasks")));
    if (open) for (const task of tl.list.slice(0, 30)) {
      out.push(row(`task-${a.address}-${task.id}`).pl(52)
        .child(div().flex_none().w(12).text_color(task.status === "completed" ? t.ansi2 : task.status === "in_progress" ? t.working ?? t.accent : t.dim).child(TASK_GLYPH[task.status] ?? "☐"))
        .child(div().flex_1().min_w(0).truncate().text_color(task.status === "completed" ? t.dim : t.muted).child(task.subject)));
    }
  }
  for (const s of (c ?? g).subs?.filter((x) => !x.done).slice(0, 6) ?? []) {
    out.push(row(`subagent-${a.address}-${s.id}`)
      .when(Boolean(s.file), (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).tooltip("Show what it's doing")
        .on_click((_e, cx) => { cx.stop_propagation(); openSubagent(MOD, s); }))
      .child(svg(SPIN).size(11).flex_none().text_color(t.working ?? t.accent).spin(900))
      .child(div().flex_none().text_color(t.dim).child(s.type))
      .child(div().flex_1().min_w(0).truncate().child(s.description)));
  }
  return out;
}

const NAMES = { "claude-opus": "Opus", "claude-sonnet": "Sonnet", "claude-haiku": "Haiku", "claude-fable": "Fable" };
// "claude-opus-5-5" -> "Opus 5.5" (anything else as it is).
export function modelName(id) {
  const m = /^(claude-[a-z]+)-(\d+)-(\d+)/.exec(id ?? "");
  return m && NAMES[m[1]] ? `${NAMES[m[1]]} ${m[2]}.${m[3]}${/\[1m\]/i.test(id) ? " (1M)" : ""}` : id ?? "?";
}
const since = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d`; };

// The stats popup (the list opened as a popup with props { stats: snapshot() }).
export function statsView(p, t) {
  const s = p.stats, used = s.window ? Math.min(1, s.context / s.window) : 0;
  const line = (label, value, color) => h_flex().h(22).gap(8).items_center().child(div().w(96).flex_none().text_color(t.dim).child(label)).child(div().flex_1().min_w(0).truncate().text_color(color ?? t.foreground).child(value));
  const head = (text) => div().pt(8).pb(2).text_size(11).text_color(t.muted).child(text);
  // Codex and Antigravity (codex.js, antigravity.js): what their own files record.
  if (s.kind === "codex") {
    const agy = s.app === "antigravity", tot = s.totals;
    return v_flex().id("agent-stats").w_full().p(12).gap(1).bg(t.popover).text_size(12.5)
      .on_key_down((e) => { if (e.key === "escape") closeOverlay(p.overlay); })
      .child(div().font_semibold().truncate().text_color(t.foreground).child(s.title))
      .child(line("Model", `${s.modelText ?? codexModel(s.model)}${s.effort ? ` · ${s.effort} effort` : ""}`))
      .when(Boolean(s.window), (el) => el
        .child(line("Context", `${tokens(s.context)} of ${tokens(s.window)} (${Math.round(used * 100)}%)${agy ? " before compacting" : ""}`, tone(t, used * 100)))
        .child(div().h(5).w_full().rounded(3).bg(t.hover).child(div().h(5).rounded(3).w(Math.max(4, Math.round(296 * used))).bg(used >= 0.85 ? t.ansi1 : used >= 0.6 ? t.ansi3 : t.accent))))
      .child(head("This conversation"))
      .when(s.turns != null, (el) => el.child(line("Turns", String(s.turns))))
      .when(s.calls != null, (el) => el.child(line("Model calls", String(s.calls))))
      .when(Boolean(tot), (el) => el
        .child(line("Output", `${tokens(tot.output)} tokens${tot.reasoning ? ` · ${tokens(tot.reasoning)} reasoning` : ""}`))
        .child(line("Input", `${tokens(tot.input)} new · ${tokens(tot.cacheRead)} from cache`)))
      .when(s.cost != null, (el) => el.child(line("Cost", `about $${s.cost.toFixed(2)} at your prices`)))
      .when(Boolean(s.started), (el) => el.child(line("Running for", since(s.started))))
      .when(Boolean(s.subs?.length), (el) => el.child(head(`Subagents · ${s.subs.filter((x) => !x[2]).length} running`)).children(subRows(p, s, t)))
      .child(div().pt(8).text_size(10.5).text_color(t.dim).child((agy
        ? "From agy's files in ~/.gemini/antigravity-cli (an undocumented format: a number it can't read is left out)."
        : "From Codex's files in ~/.codex.")
        + (s.cost == null ? " For a cost, add the model's prices to data/herdr-ranch-agents/prices.json in Herdr's folder." : "")));
  }
  return v_flex().id("agent-stats").w_full().p(12).gap(1).bg(t.popover).text_size(12.5)
    .on_key_down((e) => { if (e.key === "escape") closeOverlay(p.overlay); })
    .child(div().font_semibold().truncate().text_color(t.foreground).child(s.title ?? "Claude Code"))
    .child(line("Model", `${modelName(s.model)}${s.effort ? ` · ${s.effort} effort` : ""}`))
    .when(Boolean(s.mode) && s.mode !== "normal", (el) => el.child(line("Mode", s.mode)))
    .child(line("Context", `${tokens(s.context)} of ${s.guessed ? "~" : ""}${tokens(s.window)} (${Math.round(used * 100)}%)`, tone(t, used * 100)))
    .child(div().h(5).w_full().rounded(3).bg(t.hover).child(div().h(5).rounded(3).w(Math.max(4, Math.round(296 * used))).bg(used >= 0.85 ? t.ansi1 : used >= 0.6 ? t.ansi3 : t.accent)))
    .child(head("This conversation"))
    .child(line("Replies", String(s.replies)))
    .child(line("Output", `${tokens(s.output)} tokens`))
    .child(line("Input", `${tokens(s.input)} new · ${tokens(s.cacheRead)} from cache`))
    .when(Boolean(s.cost?.usd), (el) => el.child(line("Cost", `$${s.cost.usd.toFixed(2)} (at its last save)`)))
    .when(s.cost?.linesAdded != null, (el) => el.child(line("Lines", `+${s.cost.linesAdded} −${s.cost.linesRemoved ?? 0}`)))
    .when(Boolean(s.started), (el) => el.child(line("Running for", since(s.started))))
    .when(s.tasks.length > 0, (el) => el.child(head(`Tasks · ${s.tasksDone}/${s.tasks.length} done`))
      .children(s.tasks.slice(0, 8).map(([st, subject], i) => h_flex().id(`st-task-${i}`).h(20).gap(6).items_center()
        .child(div().w(12).flex_none().text_color(st === "completed" ? t.ansi2 : st === "in_progress" ? t.accent : t.dim).child(TASK_GLYPH[st] ?? "☐"))
        .child(div().flex_1().min_w(0).truncate().text_color(st === "completed" ? t.dim : t.foreground).child(subject)))))
    .when(s.subs.length > 0, (el) => el.child(head(`Subagents · ${s.subs.filter((x) => !x[2]).length} running`))
      .children(subRows(p, s, t)))
    .child(div().pt(8).text_size(10.5).text_color(t.dim).child(`From Claude Code's files in ~/.claude. ${s.guessed ? "The window size is an estimate." : ""}`));
}

// The popup's subagent rows: a click shows that subagent's work (subview.js).
function subRows(p, s, t) {
  return s.subs.slice(0, 6).map(([type, desc, done, src], i) => h_flex().id(`st-sub-${i}`).h(20).gap(6).items_center().rounded(4)
    .when(Boolean(src?.file), (el) => el.cursor_pointer().hover((x) => x.bg(t.hover))
      .on_click(() => { closeOverlay(p.overlay); openSubagent(MOD, { ...src, type, description: desc }); }))
    .child(div().flex_none().text_color(done ? t.dim : t.accent).child(done ? "✓" : "●"))
    .child(div().flex_none().text_color(t.dim).child(type))
    .child(div().flex_1().min_w(0).truncate().text_color(done ? t.dim : t.foreground).child(desc)));
}

// --- The account filter ------------------------------------------------------------------------

const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? "null") ?? d; } catch { return d; } };
const save = (k, val) => { try { localStorage.setItem(k, JSON.stringify(val)); } catch { /* this session only */ } };

// v.accountFilter is null (every agent), "none" (agents on the default account) or an account's
// id. A filter on an account since removed shows every agent.
export function accountFilterOf(v) {
  const f = v.accountFilter;
  return f === "none" || (f && accounts().some((a) => a.id === f)) ? f : null;
}

// An agent's account, as Spaces has it: its space's own, else the account of the repository it
// works in (on its machine). "none" for the default account.
export function agentAccount(v, a) {
  const info = v.wt?.get(v.folders?.[a.address])?.info;
  const on = a.address.includes("/") ? a.address.split("/")[0] : null;
  return accountOf({ id: a.space }, info ? { main: info.main, on } : null)?.id ?? "none";
}

// The account an agent actually runs as. Claude Code: the account whose Claude Code folder holds
// its session (the watcher's configDir); the usual ~/.claude is the default, or its space's
// account when that one sets only a GitHub login. Others, and before the watcher has read it: its
// space's (agentAccount), not sure. { id: an account id or "none", sure }.
export function runningAccount(v, a) {
  const dir = v.claude?.get(a.address)?.configDir, space = agentAccount(v, a);
  if (!dir) return { id: space, sure: false };
  const h = home(), list = accounts();
  if (dir === `${h}/.claude`) return { id: list.find((x) => x.id === space && !x.claudeDir) ? space : "none", sure: true };
  const acc = list.find((x) => x.claudeDir && expand(x.claudeDir, h) === dir);
  return acc ? { id: acc.id, sure: true } : { id: space, sure: false };
}

// Where an agent should run: its space's account, as a restart target for revive's opts.as (that
// account's Claude Code folder, the usual one for the default or a GitHub-only account), with the
// account and its name. null when it already runs as it, or that can't be told yet.
export function accountTarget(v, a) {
  const c = v.claude?.get(a.address), r = runningAccount(v, a);
  if (!c?.configDir || !r.sure) return null;
  const space = agentAccount(v, a);
  if (r.id === space) return null;
  const acc = space === "none" ? null : accounts().find((x) => x.id === space) ?? null;
  if (space !== "none" && !acc) return null;
  const h = home();
  return { configDir: acc?.claudeDir ? expand(acc.claudeDir, h) : `${h}/.claude`, account: acc, label: acc?.label ?? defaultLabel() };
}

// A Claude Code agent started on another account than its space's (Herdr's own launchers can't
// set one) is restarted as the space's while it has no message yet: nothing is lost. Once per
// session; one at a time, through the same claimed ask as Restart.
function autoAccount(v) {
  v.autoMoved ??= new Set();
  if (shared(KEY_RESTART)?.at > Date.now() - 30000) return; // a restart is under way
  for (const a of liveAgents(agents(), terminals()).filter(isClaude)) {
    const c = v.claude.get(a.address);
    if (!c?.id || c.offset > 0 || a.status !== "idle" || v.autoMoved.has(c.id) || v.reviving.has(a.address) || !accountTarget(v, a)) continue;
    v.autoMoved.add(c.id);
    setShared(KEY_RESTART, { terminal: a.address, at: Date.now(), as: true });
    return;
  }
}

// Keeps the agents on the filtered account (the one each runs as).
export function byAccount(v, list) {
  const f = accountFilterOf(v);
  return f ? list.filter((a) => runningAccount(v, a).id === f) : list;
}

// The account's letter on an agent's row, left of its pill, as Spaces draws a space's left of its git pill, once there is an account:
// the account it runs as, outlined in ansi3 when that isn't its space's account.
export function accountMark(v, a, t) {
  const list = accounts();
  if (!list.length || a.address.includes("/")) return null;
  const r = runningAccount(v, a), space = agentAccount(v, a);
  const acc = r.id === "none" ? defaultBadge() : list.find((x) => x.id === r.id);
  const name = (id) => (id === "none" ? `${defaultLabel()} (no account)` : list.find((x) => x.id === id)?.label ?? id);
  const off = r.sure && r.id !== space;
  const tip = [`Account: ${name(r.id)}`, ...(acc && !acc.isDefault ? accountParts(acc).map(([k, x]) => `${k}: ${x}`) : []),
    r.sure ? null : "(its space's account: its session isn't read yet)", off ? `Its space uses ${name(space)}` : null].filter(Boolean).join("\n");
  const box = div().id(`ag-account-${a.address}`).size(PILL_H).flex_none().flex().items_center().justify_center().rounded(4).text_size(12).font_semibold().tooltip(tip);
  if (!acc) return box.border_1().border_color(off ? t.ansi3 : t.dim + "55").text_color(t.dim).child(defaultLetter());
  const color = accountColor(acc, t);
  return box.border_1().border_color(off ? t.ansi3 : color).bg(color).text_color(t.background).child(accountLetter(acc));
}

// Under the header, once there is an account: All, each account, then the default (Default, or its name).
export function accountFilterRow(v, t) {
  const list = accounts();
  if (!list.length) return div();
  const cur = accountFilterOf(v);
  const opts = [[null, "All"], ...list.map((a) => [a.id, a.label]), ["none", defaultLabel()]];
  return h_flex().id("agents-account-filter").flex_none().flex_wrap().gap(4).px(16).pb(6).text_size(12)
    .children(opts.map(([id, label]) => div().id(`agents-account-${id ?? "all"}`).px(7).py(1).rounded_full().cursor_pointer()
      .border_1().border_color(cur === id ? t.accent : t.border).text_color(cur === id ? t.accent : t.muted)
      .when(cur === id, (e) => e.bg(t.accent + "14")).when(cur !== id, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { v.accountFilter = id; save("agents.account", id); cx.notify(); })
      .child(label)));
}
