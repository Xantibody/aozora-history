import {
  BADGE,
  BTN_SECONDARY,
  FINE_PRINT,
  INK,
  INK_DECOR,
  INK_SOFT,
  INK_WEAK,
  MUTED,
  accountDot,
  el,
  section,
} from "./dom.ts";
import { formatShortDate, formatYen } from "./format.ts";
import { reservableAccounts, reservationForm } from "./reservation-form.ts";
import type { RenderContext } from "./context.ts";
import type { ReservationGroup } from "../domain/reservation.ts";
import { icon } from "./icons.ts";
import { pendingGroups } from "../domain/reservation.ts";
import { reservationIssues } from "./reservation-issues.ts";

type Reservation = ReservationGroup["reservations"][number];
type AccountRef = Reservation["from"];

/** 移動するには出金口座と入金口座の2つが要る */
const MIN_ACCOUNTS = 2;
/** 済んだ予約は確かめ直すためだけに出す。振替そのものはログに残っている */
const DONE_LIMIT = 20;
const ARROW_ICON_SIZE = 13;

function accountName(ctx: RenderContext, account: AccountRef): HTMLElement {
  const name = el("span", "inline-flex min-w-0 items-center gap-1.5");
  name.append(accountDot(ctx.colorOf(account.id)), el("span", "truncate", account.name));
  return name;
}

function moveTitle(ctx: RenderContext, move: { from: AccountRef; to: AccountRef }): HTMLElement {
  const title = el("div", `flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-sm ${INK}`);
  const arrow = el("span", INK_DECOR);
  arrow.append(icon("arrow-right", ARROW_ICON_SIZE));
  title.append(
    accountName(ctx, move.from),
    arrow,
    el("span", "sr-only", "から"),
    accountName(ctx, move.to),
  );
  return title;
}

async function mark(
  ctx: RenderContext,
  reservation: Reservation,
  state: Reservation["state"],
): Promise<void> {
  await ctx.handlers.onMarkReservations([reservation.id], state);
  ctx.draw();
}

function describe(reservation: Reservation): string {
  return `${reservation.from.name} → ${reservation.to.name} ${formatYen(reservation.amount)}`;
}

interface ActionDef {
  marker: string;
  label: string;
  run: () => void;
}

function actionButton(reservation: Reservation, def: ActionDef): HTMLElement {
  const button = el(
    "button",
    `${def.marker} ${BTN_SECONDARY} min-h-11 shrink-0 ${INK_SOFT}`,
    def.label,
  );
  button.setAttribute("aria-label", `${def.label}: ${describe(reservation)}`);
  button.addEventListener("click", def.run);
  return button;
}

function deleteReservation(ctx: RenderContext, reservation: Reservation): void {
  if (globalThis.confirm(`この予約を削除しますか?\n${describe(reservation)}`)) {
    void mark(ctx, reservation, "deleted");
  }
}

function pendingActions(ctx: RenderContext, reservation: Reservation): HTMLElement[] {
  return [
    actionButton(reservation, {
      marker: "done-reservation",
      label: "済みにする",
      run: () => {
        void mark(ctx, reservation, "done");
      },
    }),
    actionButton(reservation, {
      marker: "delete-reservation",
      label: "削除",
      run: () => {
        deleteReservation(ctx, reservation);
      },
    }),
  ];
}

/** 予約1件。口座の組は見出しにあるので、額と用途と書いた日だけを出す */
function reservationRow(ctx: RenderContext, reservation: Reservation): HTMLElement {
  const row = el("li", "reservation flex flex-wrap items-center gap-x-3 gap-y-2 py-2");
  const text = el("div", "min-w-0 flex-1 basis-28 text-[12.5px]");
  text.append(
    el("span", `font-bold tabular-nums ${INK}`, formatYen(reservation.amount)),
    el("span", `memo ml-2 break-words ${INK_SOFT}`, reservation.memo),
    el(
      "div",
      `text-xs tabular-nums ${INK_WEAK}`,
      `${formatShortDate(reservation.createdAt)}に予約`,
    ),
  );
  const actions = el("div", "flex gap-2");
  actions.append(...pendingActions(ctx, reservation));
  row.append(text, actions);
  return row;
}

function groupHead(ctx: RenderContext, group: ReservationGroup): HTMLElement {
  const head = el("div", "flex items-center gap-3");
  head.append(moveTitle(ctx, group));
  if (group.reservations.length > 1) {
    head.append(el("span", `${BADGE} text-[11px]`, `${group.reservations.length}件を合算`));
  }
  head.append(
    el(
      "span",
      `group-amount shrink-0 text-base font-bold tabular-nums ${INK}`,
      formatYen(group.amount),
    ),
  );
  return head;
}

function groupBlock(ctx: RenderContext, group: ReservationGroup): HTMLElement {
  const block = el(
    "div",
    "reservation-group border-t border-[#f1f3f7] py-3 first-of-type:border-t-0 first-of-type:pt-0 dark:border-[#1a222c]",
  );
  const list = el("ul", "mt-1");
  list.append(...group.reservations.map((reservation) => reservationRow(ctx, reservation)));
  block.append(groupHead(ctx, group), list);
  return block;
}

function pendingSection(ctx: RenderContext): HTMLElement {
  const node = section("reservation-pending", "未実行");
  const groups = pendingGroups(ctx.data.reservations);
  node.append(
    ...reservationIssues(ctx),
    ...(groups.length === 0
      ? [el("p", `empty ${MUTED}`, "予約はありません")]
      : groups.map((group) => groupBlock(ctx, group))),
  );
  return node;
}

function doneRow(ctx: RenderContext, reservation: Reservation): HTMLElement {
  const row = el("li", "reservation flex flex-wrap items-center gap-x-3 gap-y-2 py-2");
  const text = el("div", "min-w-0 flex-1 basis-40");
  const detail = [`${formatShortDate(reservation.updatedAt)}に済み`, reservation.memo]
    .filter((part) => part !== "")
    .join(" · ");
  text.append(moveTitle(ctx, reservation), el("div", `text-xs break-words ${INK_WEAK}`, detail));
  row.append(
    text,
    el("span", `shrink-0 text-sm tabular-nums ${INK_SOFT}`, formatYen(reservation.amount)),
    actionButton(reservation, {
      marker: "reopen-reservation",
      label: "未実行に戻す",
      run: () => {
        void mark(ctx, reservation, "pending");
      },
    }),
  );
  return row;
}

function doneList(ctx: RenderContext, done: Reservation[]): HTMLElement[] {
  const list = el("ul");
  list.append(...done.slice(0, DONE_LIMIT).map((reservation) => doneRow(ctx, reservation)));
  return done.length > DONE_LIMIT
    ? [list, el("p", FINE_PRINT, `新しい${DONE_LIMIT}件を表示しています`)]
    : [list];
}

function doneSummary(count: number): HTMLElement {
  return el("summary", `cursor-pointer py-3 text-[13.5px] ${INK_SOFT}`, `済み ${count}件`);
}

/** 済んだ予約。普段は見返さないので畳んでおき、開いた状態は再描画をまたいで保つ */
function doneSection(ctx: RenderContext): HTMLElement[] {
  const done = ctx.data.reservations
    .filter(({ state }) => state === "done")
    .toSorted((left, right) => right.updatedAt - left.updatedAt);
  if (done.length === 0) {
    return [];
  }
  const details = document.createElement("details");
  details.className = "reservation-done mt-3.5 px-1";
  details.open = ctx.state.reservationDoneOpen;
  details.addEventListener("toggle", () => {
    ctx.state.reservationDoneOpen = details.open;
  });
  details.append(doneSummary(done.length), ...doneList(ctx, done));
  return [details];
}

/** これから動かす移動を書き溜めて、片づいたかどうかを確かめるページ */
export function reservationPage(ctx: RenderContext): HTMLElement {
  const page = el("div", "reservations");
  page.append(
    reservableAccounts(ctx).length < MIN_ACCOUNTS
      ? el("p", `empty pt-4 ${MUTED}`, "つかいわけ口座の残高を記録すると、移動を予約できます")
      : reservationForm(ctx),
    pendingSection(ctx),
    ...doneSection(ctx),
  );
  return page;
}
