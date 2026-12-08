// The tab bar's close guard: closing a tab or pane that would end terminals asks first.
// Run: cd tests && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closeWords, closeTab, closePane, terminalLabel } from "../mod-buttons/mods/mod-buttons-bar/close.js";
import { state as herdr } from "./stubs/herdr.mjs";

const claude = { pane: "p1", tab: "tb1", terminal: "t1", name: null, title: "x", status: "working", program: { name: "Claude Code", agent: true, shell: false } };
const shell = { pane: "p2", tab: "tb1", terminal: "t2", name: null, title: "zsh", status: null, program: { name: "zsh", agent: false, shell: true } };
const files = { pane: "p3", tab: "tb2", terminal: null, mod: "files", title: "files", name: null };

test("terminalLabel: agent or shell name with its status", () => {
  assert.equal(terminalLabel(claude), "Claude Code (working)");
  assert.equal(terminalLabel({ ...shell, name: "server" }), "server");
});

test("closeWords: nothing to ask without terminals; agents get a warning", () => {
  assert.equal(closeWords("tab", []), null);
  const w = closeWords('tab "api"', [claude, shell]);
  assert.equal(w.title, 'Close tab "api"?');
  assert.match(w.detail, /^This ends its 2 terminals: Claude Code \(working\), zsh\. An agent stops/);
  assert.doesNotMatch(closeWords("pane", [shell]).detail, /agent/);
});

test("closeTab and closePane: a mod-only tab or pane closes at once, a terminal asks", () => {
  herdr.panes = [claude, shell, files];
  herdr.ran = [];
  closeTab("tb2", null);
  closePane("p3");
  assert.deepEqual(herdr.ran, [["tab.close", { id: "tb2", confirmed: true }], ["pane.close", { pane: "p3" }]]);
  herdr.ran = [];
  closeTab("tb1", null);
  closePane("p1");
  assert.deepEqual(herdr.ran, []);
});

test("the pane header keeps an identical copy of close.js", () => {
  const read = (m) => readFileSync(new URL(`../mod-buttons/mods/${m}/close.js`, import.meta.url), "utf8");
  assert.equal(read("mod-buttons-pane"), read("mod-buttons-bar"));
});
