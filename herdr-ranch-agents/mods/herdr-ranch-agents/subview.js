// A subagent's own work, in a window of its own: what it was asked, its steps (tools it called,
// what it said) newest first, and its last reply once it has finished. Read from its transcript
// every couple of seconds while the window is open; only the transcript's ends are read, so a long
// one stays cheap. Read only: neither Claude Code nor agy lets you write to a subagent.
//   Claude Code: projects/…/<sessionId>/subagents/agent-<id>.jsonl (claude.js lists them)
//   agy:         ~/.gemini/antigravity-cli/brain/<child>/.system_generated/logs/transcript.jsonl
//                (antigravity.js lists them)
// Both formats are the agents' internals: what doesn't parse is left out.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, exec } from "herdr";

const SPIN = "mods/workspace-chrome/spinner.svg";
const MONO = "Menlo";
const EVERY = 2000, MAX_STEPS = 120, TAIL_BYTES = 400000, STALE = 900;
const clip = (s, n) => { const x = String(s ?? "").trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// sub: { kind: "claude" | "agy", file, type, description, done }
export function openSubagent(mod, sub) {
  if (!sub?.file) return;
  openOverlay({ mod, kind: "dialog", width: 680, height: 600, props: { sub: { kind: sub.kind, file: sub.file, type: sub.type, description: sub.description } } });
}

// Lines of a tail read from the middle of a file: the first may be cut short.
const lines = (text, cut) => { const l = (text ?? "").split("\n"); if (cut) l.shift(); return l.filter((x) => x.trim()); };
const json = (l) => { try { return JSON.parse(l); } catch { return null; } };

// --- Claude Code ---------------------------------------------------------------------------------

// What a tool call was about, from its input: the field that says it best.
export function toolSummary(input) {
  const i = input ?? {};
  const v = i.description ?? i.command ?? i.file_path ?? i.notebook_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.skill ?? i.subject ?? i.prompt;
  if (v != null) return oneLine(v);
  const first = Object.values(i).find((x) => typeof x === "string");
  return first ? oneLine(first) : "";
}

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text ?? "").join("\n") : "");

// The task: the transcript's first record (the prompt the subagent was given).
export function claudeTask(firstLine) {
  const r = json(firstLine);
  if (r) return textOf(r.message?.content);
  // A first line too long to read whole: its text up to where it was cut.
  const m = /"content":"((?:[^"\\]|\\.)*)/.exec(firstLine ?? "");
  return m ? m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\") : "";
}

// Steps from the transcript's tail, oldest first: { kind: "tool", name, text, error? } or
// { kind: "say", text }; done when the last reply ended its turn.
export function claudeSteps(tail, cut = true) {
  const steps = [], byId = new Map();
  let done = false;
  for (const l of lines(tail, cut)) {
    const r = json(l);
    const content = r?.message?.content;
    if (r?.type === "assistant" && Array.isArray(content)) {
      for (const c of content) {
        if (c?.type === "text" && c.text?.trim()) steps.push({ kind: "say", text: c.text.trim() });
        else if (c?.type === "tool_use") { const s = { kind: "tool", name: c.name ?? "tool", text: toolSummary(c.input) }; steps.push(s); if (c.id) byId.set(c.id, s); }
      }
      if (r.message.stop_reason) done = r.message.stop_reason === "end_turn";
    } else if (r?.type === "user" && Array.isArray(content)) {
      for (const c of content) if (c?.type === "tool_result" && c.is_error) { const s = byId.get(c.tool_use_id); if (s) s.error = true; }
    }
  }
  return { steps, done };
}

// --- agy -------------------------------------------------------------------------------------------

// agy's tool arguments are JSON-encoded strings ("\"ls\""): the value, decoded where it reads.
const arg = (v) => {
  if (typeof v !== "string") return v == null ? "" : String(v);
  const d = json(v);
  if (typeof d === "string") return d;
  return /^"/.test(v) ? v.replace(/^"|"$/g, "").replace(/\\n/g, "\n").replace(/\\"/g, '"') : v; // cut short: unquoted by hand
};
export function agyToolText(args) {
  const a = args ?? {};
  const v = a.toolSummary ?? a.CommandLine ?? a.Path ?? a.AbsolutePath ?? a.SearchPath ?? a.Query ?? a.Url ?? a.TargetFile ?? Object.values(a)[0];
  return oneLine(arg(v));
}

// The task: the message that started it ("… content=<the task>").
export function agyTask(firstLine) {
  const r = json(firstLine);
  const text = String(r?.content ?? "");
  const m = /\bcontent=([\s\S]*?)(?:\n<\/SYSTEM_MESSAGE>|$)/.exec(text);
  return (m ? m[1] : text).trim();
}

// Steps from the transcript's tail, oldest first; done when its last step is a finished reply that
// calls no tools.
export function agySteps(tail, cut = true) {
  const steps = [];
  let last = null;
  for (const l of lines(tail, cut)) {
    const r = json(l);
    if (!r) continue;
    last = r;
    if (r.source !== "MODEL") continue;
    if (r.type === "PLANNER_RESPONSE") {
      if (String(r.content ?? "").trim()) steps.push({ kind: "say", text: String(r.content).trim() });
      for (const c of Array.isArray(r.tool_calls) ? r.tool_calls : []) steps.push({ kind: "tool", name: c?.name ?? "tool", text: agyToolText(c?.args) });
    } else if (r.type === "ERROR_MESSAGE" && r.content) steps.push({ kind: "tool", name: "error", text: oneLine(r.content), error: true });
  }
  const done = Boolean(last && last.source === "MODEL" && last.type === "PLANNER_RESPONSE" && last.status === "DONE" && !(Array.isArray(last.tool_calls) && last.tool_calls.length));
  return { steps, done };
}

// --- Reading -------------------------------------------------------------------------------------

// The first line (at most 200 kB of it) and the last TAIL_BYTES, and whether the tail was cut.
async function ends(file) {
  const script = 'f=$1; [ -f "$f" ] || exit 3; n=$(date +%s); w=$(stat -f %m "$f" 2>/dev/null || stat -c %Y "$f" 2>/dev/null || echo "$n"); printf "%s\\n" "$((n - w))"; head -n 1 "$f" | head -c 200000; printf "\\n\\036"; s=$(wc -c < "$f"); if [ "$s" -gt "$2" ]; then printf C; else printf W; fi; tail -c "$2" "$f"';
  const r = await exec("sh", ["-c", script, "sh", file, String(TAIL_BYTES)], { timeout: 15000 }).catch(() => null);
  if (r?.code !== 0) return null;
  const at = r.stdout.indexOf("\n\x1e");
  if (at < 0) return null;
  const rest = r.stdout.slice(at + 2), nl = r.stdout.indexOf("\n");
  return { age: Number(r.stdout.slice(0, nl)), first: r.stdout.slice(nl + 1, at), cut: rest[0] === "C", tail: rest.slice(1) };
}

export async function readSubagent(sub) {
  const e = await ends(sub.file);
  if (!e) return { missing: true, steps: [], task: "", done: false };
  const agy = sub.kind === "agy";
  const { steps, done } = agy ? agySteps(e.tail, e.cut) : claudeSteps(e.tail, e.cut);
  // Cut off mid-step (stopped, or the agent quit): no final reply ever comes.
  const stopped = !done && e.age > STALE;
  return { task: agy ? agyTask(e.first) : claudeTask(e.first), steps: steps.slice(-MAX_STEPS), done: done || stopped, stopped, earlier: e.cut };
}

// The window's view: v.subState, read now and every EVERY ms until it's finished.
export function startSubagent(v, cx) {
  const p = v.subProps;
  const read = (cx) => {
    if (v.subBusy || v.subState?.done) return;
    v.subBusy = true;
    cx.spawn(async (cx) => {
      try { const s = await readSubagent(p.sub); s.at = Date.now(); v.subState = s; cx.notify(); } catch { /* next time */ }
      v.subBusy = false;
    });
  };
  read(cx);
  cx.timer.every(EVERY, read);
}

export function subagentView(v, p, t) {
  const s = v.subState, sub = p.sub;
  const head = (text) => div().pt(10).pb(4).text_size(11).text_color(t.muted).child(text);
  const status = !s ? "Reading…" : s.missing ? "Its transcript isn't there any more" : s.stopped ? "Stopped: no activity for a while" : s.done ? "Finished" : "Running";
  const steps = [...(s?.steps ?? [])].reverse();
  const last = s?.done && !s.stopped ? steps.find((x) => x.kind === "say") : null;
  const stepRow = (x, i) => x.kind === "tool"
    ? h_flex().id(`sa-step-${i}`).w_full().min_h(22).gap(8).items_start().py(2)
      .child(div().flex_none().w(110).truncate().font_family(MONO).text_size(11.5).text_color(x.error ? t.ansi1 : t.accent).child(x.name))
      .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(11.5).text_color(t.muted).child(clip(x.text, 300)))
    : div().id(`sa-step-${i}`).w_full().py(4).text_size(12.5).text_color(t.foreground).child(clip(x.text, 1200));
  return v_flex().id("subagent").size_full().p(14).gap(2).bg(t.popover).text_size(12.5)
    .on_key_down((e) => { if (e.key === "escape") closeOverlay(p.overlay); })
    .child(h_flex().gap(8).items_center()
      .child(s && !s.done && !s.missing ? svg(SPIN).size(12).flex_none().text_color(t.working ?? t.accent).spin(900) : div().flex_none().text_color(s?.done && !s.stopped ? t.ansi2 : t.dim).child(s?.done && !s.stopped ? "✓" : "•"))
      .child(div().flex_none().text_color(t.dim).child(sub.type ?? "subagent"))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(sub.description || "Subagent"))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(status))
      .child(div().id("sa-close").flex_none().px(6).rounded(4).cursor_pointer().text_color(t.muted).hover((x) => x.bg(t.hover)).on_click(() => closeOverlay(p.overlay)).child("✕")))
    .when(Boolean(s?.task), (el) => el.child(head("Asked to")).child(div().w_full().text_size(12).text_color(t.muted).child(clip(s.task, 600))))
    .when(Boolean(last), (el) => el.child(head("Its last reply")).child(div().w_full().px(8).py(6).rounded(6).bg(t.hover).text_size(12.5).text_color(t.foreground).child(clip(last.text, 1500))))
    .child(head(steps.length ? `Steps · newest first${s?.earlier ? " · the latest only" : ""}` : s && !s.missing ? "No steps yet" : ""))
    .child(v_flex().id("sa-steps").w_full().flex_1().min_h(0).overflow_y_scrollbar().children(steps.map(stepRow)))
    .child(div().pt(6).text_size(10.5).text_color(t.dim).child(`From ${sub.kind === "agy" ? "agy's" : "Claude Code's"} transcript; updates every few seconds while it runs.`));
}
