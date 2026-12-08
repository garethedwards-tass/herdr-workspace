// Ask before a close ends terminals. Herdr asks before closing a space, but not before closing a
// tab or a pane, so Cmd+W or a stray click on ✕ could end an agent mid-task. These open Herdr's own
// `confirm` dialog (Enter closes, Esc keeps it), saying what would end. A tab or pane with no
// terminal (a mod's) closes at once. mod-buttons-pane keeps an identical copy (tests check).

import { panes, run, openOverlay } from "herdr";

// What a terminal is, for people: its given name, the agent's or shell's name, else its title.
export function terminalLabel(p) {
  const name = p.name || ((p.program?.agent || p.program?.shell) && p.program?.name) || p.title || p.program?.name || "shell";
  return p.status ? `${name} (${p.status})` : name;
}

// The dialog's words for these terminals, or null when there are none (nothing to lose).
export function closeWords(what, terms) {
  if (!terms.length) return null;
  const ends = terms.length === 1 ? "its terminal" : `its ${terms.length} terminals`;
  const agents = terms.some((p) => p.program?.agent) ? " An agent stops where it is, with its subagents." : "";
  return { title: `Close ${what}?`, detail: `This ends ${ends}: ${terms.map(terminalLabel).join(", ")}.${agents}` };
}

function ask(words, command) {
  if (!words) return run(command.name, command.args);
  openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 200, props: { ...words, command } });
}

export function closeTab(id, name) {
  const terms = panes().filter((p) => p.tab === id && p.terminal);
  ask(closeWords(name ? `tab "${name}"` : "tab", terms), { name: "tab.close", args: { id, confirmed: true } });
}

export function closePane(pane) {
  const p = panes().find((x) => x.pane === pane);
  ask(closeWords("pane", p?.terminal ? [p] : []), { name: "pane.close", args: { pane } });
}
