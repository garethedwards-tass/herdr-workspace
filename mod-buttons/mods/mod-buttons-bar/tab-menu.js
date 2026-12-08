// A tab's right-click menu: Herdr's items (Rename, New tab, Close), but Close asks first
// (close.js). Herdr's own `menu` closes the tab straight away. Opened as a popup of this mod
// with props { tabMenu: { id, space, name } }. ↑/↓ move, Enter runs, Esc closes.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, openOverlay, closeOverlay } from "herdr";
import { closeTab } from "./close.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

export function openTabMenu(tab) {
  openOverlay({ mod: "mod-buttons-bar", kind: "popup", width: 200, props: { tabMenu: tab } });
}

function items(m) {
  return [
    ["Rename", "square-pen", () => run("tab.rename", { id: m.id })],
    ["New tab", "plus", () => run("tab.new", { space: m.space })],
    ["Close…", "x", () => closeTab(m.id, m.name)],
  ];
}

export function tabMenuView(v, p, t) {
  const list = items(p.tabMenu);
  v.at ??= 0;
  const choose = (i) => { closeOverlay(p.overlay); list[i]?.[2](); };
  return v_flex().id("tab-menu").track_focus(v.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
    .on_key_down((e, cx) => {
      if (e.key === "down") v.at = (v.at + 1) % list.length;
      else if (e.key === "up") v.at = (v.at + list.length - 1) % list.length;
      else if (e.key === "enter") choose(v.at);
      else if (e.key === "escape") closeOverlay(p.overlay);
      else return;
      cx.notify();
    })
    .children(list.map(([label, icon], i) => v_flex()
      .when(i === list.length - 1, (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
      .child(h_flex().id(`tm-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
        .when(i === v.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click(() => choose(i))
        .child(svg(ICON(icon)).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(label)))));
}
