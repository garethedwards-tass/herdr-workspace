// A lazy file browser for the focused pane's folder, with bounded read-only previews.
// Herdr Ranch: a copy of Herdr's own `files` mod (Herdr 0.1.17), changed only at the lines
// marked `ranch:` (see RECIPE.md).
// Herdr Ranch's clone of Herdr's Files panel: a file the ranch-highlight helper knows (CFML,
// JS, SQL...) shows colored by tree-sitter (code-view.js); Editor in the header switches to
// Herdr's own editor, for selecting text. Other files open in Herdr's editor as before.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, notify, shared, props } from "herdr";
import { supports, highlight, expand, codeView } from "./code-view.js"; // ranch
import { checkUpstream } from "./upstream.js"; // ranch: say when Herdr changes the mod this copies
import { OPEN_KEY } from "./link.js"; // ranch: files a terminal link asked for

// ranch: lines past this stay in Herdr's editor: the colored view builds every piece of a line it shows.
const COLOR_LINES = 50000;
const loadMode = () => { try { return localStorage.getItem("view") === "editor" ? "editor" : "colors"; } catch { return "colors"; } };

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    checkUpstream("files", "0.1.20", "bf657fee475ddbd71908f0391fb8b0190f0396401ea2c6dcf8c1ee684e5df9a9"); // ranch: the copy's source
    this.saved = new Map(); this.mode = loadMode(); // ranch: the view mode
    // Selected lines of the colored view: [first, last] (0-based), the line a plain click picked,
    // and whether Shift was held at the last press (a list's click doesn't carry modifiers).
    this.sel = null; this.anchor = null; this.shift = false;
    this.handle = cx.focus_handle();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
    // ranch: a file a terminal link opened (link.js), with its line when it named one.
    this.opened = shared(OPEN_KEY)?.at ?? 0;
    cx.timer.every(250, cx => this.openAsked(cx));
  }

  // ranch: open what link.js asked for: in the focused pane's folder, by its path there when it's inside.
  openAsked(cx) {
    const ask = shared(OPEN_KEY);
    if (!ask?.path || !(ask.at > this.opened)) return;
    this.opened = ask.at;
    if (key() !== this.context?.key) this.refresh(cx);
    const root = this.root ?? "";
    const path = root && ask.path.startsWith(root + "/") ? ask.path.slice(root.length + 1) : ask.path;
    this.goto = ask.line ? { path, line: ask.line } : null;
    this.show(path, cx);
    cx.notify();
  }

  // ranch: select a line in Herdr's editor (it scrolls there); the colored view can't scroll from code.
  selectLine(line) {
    if (!this.code || this.text == null) return;
    let start = 0;
    for (let i = 1; i < line; i++) { const next = this.text.indexOf("\n", start); if (next < 0) break; start = next + 1; }
    const end = this.text.indexOf("\n", start);
    try { this.code.set_selected_range({ start, end: end < 0 ? this.text.length : end }); } catch { /* the file opens at the top */ }
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null; this.text = null; this.lines = null; this.spans = null; this.sel = null; this.anchor = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(path.startsWith("/") ? path : under(root, path), { on }); // ranch: a link may name a file outside the folder
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        this.text = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        const lines = this.text.split("\n");
        // ranch: a link with a line opens in Herdr's editor at that line (Colors goes back).
        const goto = this.goto?.path === path ? this.goto.line : null;
        this.goto = null;
        if (goto) { this.mode = "editor"; this.gotoLine = goto; } else this.mode = loadMode();
        // ranch: a language the helper knows: the colored view, plain at once and colored when it answers.
        if (lines.length <= COLOR_LINES && await supports(path)) {
          if (this.file !== path) return;
          this.lines = lines.map(expand);
          if (this.mode === "editor") this.editor(path);
          cx.notify();
          const spans = await highlight(path, this.text);
          if (this.file === path) this.spans = spans;
          return;
        }
        if (this.file === path) this.editor(path);
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // ranch: Herdr's editor on the file's text (made once per file, when first shown).
  editor(path) {
    if (this.code || this.text == null) return;
    const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
    this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value: this.text,
      font_family: settings().font_family, font_size: settings().font_size,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
    if (this.gotoLine) { this.selectLine(this.gotoLine); this.gotoLine = null; } // ranch: a link's line
  }

  // Line selection in the colored view.
  selection() {
    return {
      range: this.sel,
      click: (i, cx) => {
        if (this.shift && this.anchor != null) this.sel = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
        else { this.anchor = i; this.sel = [i, i]; }
        cx.notify();
      },
    };
  }
  copySelection(cx) {
    if (!this.sel || this.text == null) return;
    const [a, b] = this.sel, n = b - a + 1;
    cx.write_to_clipboard(this.text.split("\n").slice(a, b + 1).join("\n"));
    notify({ title: `Copied ${n} line${n === 1 ? "" : "s"}`, level: "success", timeout: 2000 });
  }
  codeKey(e, cx) {
    if (!this.lines || this.mode === "editor") return;
    const m = e.modifiers ?? {};
    if ((m.platform || m.control) && e.key === "c" && this.sel) this.copySelection(cx);
    else if ((m.platform || m.control) && e.key === "a") { this.anchor = 0; this.sel = [0, this.lines.length - 1]; cx.notify(); }
    else if (e.key === "escape" && this.sel) { this.sel = null; this.anchor = null; cx.notify(); }
    else return;
    cx.stop_propagation();
  }

  setMode(mode, cx) {
    this.mode = mode;
    try { localStorage.setItem("view", mode); } catch { /* this session only */ }
    if (mode === "editor" && this.file) this.editor(this.file);
    cx.notify();
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        // ranch: Editor / Colors
        .when(Boolean(this.lines), el => el.child(div().id("files-mode").flex_none().px(7).py(1).rounded(5).border_1().border_color(t.border).cursor_pointer()
          .text_size(11).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.setMode(this.mode === "editor" ? "colors" : "editor", cx)).child(this.mode === "editor" ? "Colors" : "Editor")))
        .when(Boolean(this.lines && this.sel && this.mode !== "editor"), el => el.child(div().id("files-copy").flex_none().px(7).py(1).rounded(5).border_1().border_color(t.border).cursor_pointer()
          .text_size(11).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.copySelection(cx)).child(`Copy ${this.sel[1] - this.sel[0] + 1} line${this.sel[1] === this.sel[0] ? "" : "s"}`)))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      // ranch: the colored view, else Herdr's editor
      .when(Boolean(this.file), el => el.child(this.lines && this.mode !== "editor"
        ? div().id("file-code-box").flex_1().min_h(0).py(6)
          .track_focus(this.handle).on_key_down((e, cx) => this.codeKey(e, cx))
          // Shift for the click that follows, and the keys (⌘C, ⌘A, Esc) once pressed.
          .on_mouse_down("left", (e) => { this.shift = Boolean(e.modifiers?.shift); try { this.handle.focus(); } catch { /* ⌘C waits for the next click */ } })
          .child(codeView("file-code", this.lines, this.spans, t, settings().font_family, settings().font_size, this.selection()).size_full())
        : this.code ? Editor.new(this.code).font_family(settings().font_family).text_size(settings().font_size).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
