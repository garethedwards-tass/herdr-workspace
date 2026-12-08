// Popups of the tab bar. ↑/↓ move, Enter runs, Esc closes.
// - A tab's right-click menu: Herdr's items (Rename, New tab, Close), but Close asks first
//   (close.js). Herdr's own `menu` closes the tab straight away. Props { tabMenu: { id, space, name } }.
// - The tabs scrolled out of view, from a count at either end of the bar (as Herdr 0.1.21's
//   sheet-tabs). Props { hiddenTabs: [tab id] }.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, openOverlay, closeOverlay, spaces, panes } from "herdr";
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

export function openHiddenTabs(ids) {
  openOverlay({ mod: "mod-buttons-bar", kind: "popup", width: 240, height: Math.min(310, ids.length * 31 + 10), props: { hiddenTabs: ids } });
}

export function hiddenTabsView(v, p, t) {
  const all = panes();
  const tabs = (spaces().find((s) => s.active)?.tabs ?? []).filter((c) => p.hiddenTabs.includes(c.id));
  v.at ??= 0;
  const pick = (c) => { closeOverlay(p.overlay); if (c) run("tab.select", { id: c.id }); };
  return v_flex().id("hidden-tabs").track_focus(v.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
    .when(tabs.length > 9, (el) => el.h(300).overflow_y_scrollbar())
    .on_key_down((e, cx) => {
      if (e.key === "escape") closeOverlay(p.overlay);
      else if ((e.key === "up" || e.key === "down") && tabs.length) v.at = (v.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
      else if (e.key === "enter") pick(tabs[v.at]);
      else return;
      cx.stop_propagation();
      cx.notify();
    })
    .children(tabs.map((c, i) => {
      const lead = all.find((x) => x.tab === c.id && x.program?.agent) ?? all.find((x) => x.tab === c.id);
      const program = lead?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name; // as the bar names it
      return h_flex().id(`hidden-tab-${c.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none().text_color(t.foreground)
        .when(i === v.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).cursor_pointer().on_click(() => pick(c))
        .child(div().size(14).flex_none().when(Boolean(program?.icon), (el) => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
        .child(div().flex_1().min_w(0).truncate().child(name))
        .when(c.status === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", (el) => el.child(div().size(6).rounded(3).flex_none().bg(t[c.status])));
    }));
}
