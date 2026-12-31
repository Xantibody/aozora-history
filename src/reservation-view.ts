import type { AccountPair, ReservationGroup } from "./domain/reservation.ts";
import { buildPanel, buildPrimaryButton } from "./panel-style.ts";
import type { PanelPalette } from "./panel-style.ts";
import { combinedMemo } from "./domain/reservation.ts";

/** 銀行の振替ページに重ねる、予約の一覧の見た目 */

export const RESERVATION_PANEL_ID = "aozora-history-reservations";

export interface ReservationView {
  doc: Document;
  palette: PanelPalette;
  groups: ReservationGroup[];
  /** いまの口座の一覧。並び順で口座の色を決める */
  accounts: AccountPair["from"][];
  message: string;
  onFill: (group: ReservationGroup) => void;
  onLater: () => void;
}

function textLine(doc: Document, text: string, style: string): HTMLElement {
  const line = doc.createElement("div");
  line.textContent = text;
  line.style.cssText = style;
  return line;
}

function yen(amount: number): string {
  return `${amount.toLocaleString("ja-JP")}円`;
}

function moveOf(group: ReservationGroup): string {
  return `${group.from.name} → ${group.to.name}`;
}

/** 口座の色の印。いまの一覧にない口座は、別の口座の色と取り違えないよう付けない */
function accountDot({ doc, palette, accounts }: ReservationView, id: string): HTMLElement[] {
  const index = accounts.findIndex((account) => account.id === id);
  if (index === -1) {
    return [];
  }
  const dot = doc.createElement("span");
  dot.className = "dot";
  dot.style.cssText =
    "display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:3px;" +
    `vertical-align:1px;background:${palette.accounts[index % palette.accounts.length]};`;
  return [dot];
}

function moveLine(view: ReservationView, { from, to }: AccountPair): HTMLElement {
  const line = textLine(view.doc, "", "overflow-wrap:anywhere;");
  line.append(...accountDot(view, from.id), `${from.name} → `, ...accountDot(view, to.id), to.name);
  return line;
}

/** 合算した件数とメモ。1件だけでメモもなければ空文字 */
function detailOf(group: ReservationGroup): string {
  const count = group.reservations.length;
  return [count > 1 ? `${count}件を合算` : "", combinedMemo(group.reservations)]
    .filter((part) => part !== "")
    .join(" · ");
}

function moveText(view: ReservationView, group: ReservationGroup): HTMLElement {
  const { doc, palette } = view;
  const text = doc.createElement("div");
  text.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;";
  text.append(
    moveLine(view, group),
    textLine(doc, yen(group.amount), "font-weight:700;font-size:16px;"),
  );
  const detail = detailOf(group);
  if (detail !== "") {
    text.append(
      textLine(doc, detail, `font-size:12px;color:${palette.subtle};overflow-wrap:anywhere;`),
    );
  }
  return text;
}

function groupRow(view: ReservationView, group: ReservationGroup): HTMLElement {
  const row = view.doc.createElement("div");
  row.className = "reservation";
  row.style.cssText =
    `display:flex;align-items:center;gap:10px;border-top:1px solid ${view.palette.border};` +
    "padding-top:10px;";
  const fill = buildPrimaryButton(view.doc, "入力する", view.palette);
  fill.className = "fill";
  fill.setAttribute("aria-label", `入力する: ${moveOf(group)} ${yen(group.amount)}`);
  fill.addEventListener("click", () => view.onFill(group));
  row.append(moveText(view, group), fill);
  return row;
}

function laterButton(view: ReservationView): HTMLButtonElement {
  const later = view.doc.createElement("button");
  later.type = "button";
  later.className = "later";
  later.textContent = "あとで";
  later.style.cssText =
    `font:inherit;background:none;color:${view.palette.subtle};border:none;cursor:pointer;` +
    "min-height:40px;margin:-8px -10px -8px 0;padding:0 10px;flex-shrink:0;";
  later.addEventListener("click", () => view.onLater());
  return later;
}

function heading(view: ReservationView): HTMLElement {
  const head = view.doc.createElement("div");
  head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
  head.append(
    textLine(view.doc, "予約した移動を入力しますか？", "font-weight:600;"),
    laterButton(view),
  );
  return head;
}

function status(view: ReservationView): HTMLElement[] {
  if (view.message === "") {
    return [];
  }
  const line = textLine(view.doc, view.message, `font-size:13px;color:${view.palette.subtle};`);
  line.className = "status";
  line.setAttribute("role", "status");
  return [line];
}

export function buildReservationPanel(view: ReservationView): HTMLElement {
  const panel = buildPanel(view.doc, RESERVATION_PANEL_ID, view.palette);
  // 予約が多くてもフォームを覆い尽くさない
  panel.style.maxHeight = "45vh";
  panel.style.overflowY = "auto";
  panel.append(
    heading(view),
    ...status(view),
    ...view.groups.map((group) => groupRow(view, group)),
  );
  return panel;
}
