import {
  BTN_PRIMARY,
  FINE_PRINT,
  INK,
  INK_SOFT,
  INPUT,
  WARNING,
  accountDot,
  el,
  section,
} from "./dom.ts";
import type { RenderContext } from "./context.ts";
import { SUGGESTIONS_ID } from "./comment-input.ts";
import { formatYen } from "./format.ts";
import { parseYen } from "../domain/parser.ts";
import { readMove } from "../domain/reservation-rules.ts";
import { reservationPairs } from "./reservation-pairs.ts";

/** 予約を書く欄。書きかけは再描画をまたいで残す */

type Snapshot = RenderContext["data"]["snapshots"][number];
type SubAccount = Snapshot["accounts"][number];
type ReservationInput = Parameters<RenderContext["handlers"]["onAddReservation"]>[0];

/** 指で押す高さ。INPUTの38pxでは足りないため、この欄だけ広げる */
const FIELD = `${INPUT} ${INK} min-h-11 w-full min-w-0`;

/** 予約に使う口座。いちばん新しい残高記録にあるもの */
export function reservableAccounts(ctx: RenderContext): SubAccount[] {
  return ctx.data.snapshots.at(-1)?.accounts ?? [];
}

function labeled(label: string, control: HTMLElement): HTMLElement {
  const row = el("label", `flex min-w-0 flex-col gap-1 text-[12.5px] ${INK_SOFT}`);
  row.append(el("span", undefined, label), control);
  return row;
}

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

function accountSelect(ctx: RenderContext, key: "fromId" | "toId"): HTMLSelectElement {
  const select = document.createElement("select");
  select.name = key === "fromId" ? "reservation-from" : "reservation-to";
  select.className = `${select.name} ${FIELD} pl-7`;
  select.append(
    option("", "選んでください"),
    ...reservableAccounts(ctx).map((account) =>
      option(account.id, `${account.name}（${formatYen(account.balance)}）`),
    ),
  );
  select.value = ctx.state.reservationDraft[key];
  select.addEventListener("change", () => {
    ctx.state.reservationDraft[key] = select.value;
  });
  return select;
}

/** 選択肢には色の印を置けないので、選んでいる口座の色を欄の中に重ねる */
function accountField(ctx: RenderContext, key: "fromId" | "toId"): HTMLElement {
  const field = el("span", "relative flex min-w-0");
  const select = accountSelect(ctx, key);
  const mark = el("span", "pointer-events-none absolute inset-y-0 left-3 flex items-center");
  const paint = (): void => {
    mark.replaceChildren(...(select.value === "" ? [] : [accountDot(ctx.colorOf(select.value))]));
  };
  select.addEventListener("change", paint);
  paint();
  field.append(select, mark);
  return field;
}

function draftInput(ctx: RenderContext, key: "amount" | "memo"): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.name = `reservation-${key}`;
  input.className = `${input.name} ${FIELD}`;
  input.value = ctx.state.reservationDraft[key];
  input.addEventListener("input", () => {
    ctx.state.reservationDraft[key] = input.value;
  });
  return input;
}

function amountInput(ctx: RenderContext): HTMLInputElement {
  const input = draftInput(ctx, "amount");
  input.inputMode = "numeric";
  input.placeholder = "5000";
  return input;
}

function memoInput(ctx: RenderContext): HTMLInputElement {
  const input = draftInput(ctx, "memo");
  input.placeholder = "用途（なくてもよい）";
  input.setAttribute("list", SUGGESTIONS_ID);
  return input;
}

/** 人が打った金額を読む。日本語入力のままだと、数字は全角に、カンマは「、」になる */
function typedYen(text: string): number | null {
  return parseYen(text.normalize("NFKC").replaceAll("、", ",").trim().replace(/円$/u, ""));
}

/** 書きかけから予約を組み立てる。決まりを守っていなければ、何を直せばよいかを返す */
function readDraft(ctx: RenderContext): ReservationInput | string {
  const { fromId, toId, amount, memo } = ctx.state.reservationDraft;
  const accounts = new Map(reservableAccounts(ctx).map((account) => [account.id, account]));
  const move = readMove({
    from: accounts.get(fromId),
    to: accounts.get(toId),
    amount: typedYen(amount),
  });
  return typeof move === "string" ? move : { ...move, memo };
}

/** 予約を保存し、できなかった理由を返す。できたら空文字 */
async function save(ctx: RenderContext, input: ReservationInput): Promise<string> {
  try {
    await ctx.handlers.onAddReservation(input);
  } catch {
    return "保存できませんでした。もう一度試してください";
  }
  // 同じ口座の組で続けて書くことが多いので、口座は残す
  Object.assign(ctx.state.reservationDraft, { amount: "", memo: "" });
  return "";
}

/** 保存を待つ間に押せると同じ予約が増え、書けると終わったときに消えてしまう。欄ごと止める */
function lock(ctx: RenderContext, saving: boolean): void {
  ctx.state.reservationSaving = saving;
  ctx.draw();
}

async function submit(ctx: RenderContext): Promise<void> {
  const input = readDraft(ctx);
  if (typeof input === "string") {
    ctx.state.reservationError = input;
    ctx.draw();
    return;
  }
  lock(ctx, true);
  ctx.state.reservationError = await save(ctx, input);
  lock(ctx, false);
}

function submitRow(ctx: RenderContext): HTMLElement {
  const row = el("div", "mt-3 flex flex-wrap items-center gap-3");
  const button = el("button", `add-reservation ${BTN_PRIMARY} min-h-11`, "予約する");
  button.setAttribute("type", "submit");
  const error = el("p", `reservation-error text-[12.5px] ${WARNING}`, ctx.state.reservationError);
  error.setAttribute("role", "alert");
  row.append(button, error);
  return row;
}

/** 書く欄とボタン。まとめて止められるよう、1つのfieldsetに入れる */
function formControls(ctx: RenderContext): HTMLFieldSetElement {
  const controls = document.createElement("fieldset");
  controls.className = "min-w-0";
  controls.disabled = ctx.state.reservationSaving;
  const fields = el("div", "grid grid-cols-1 gap-3 sm:grid-cols-2");
  fields.append(
    labeled("出金口座", accountField(ctx, "fromId")),
    labeled("入金口座", accountField(ctx, "toId")),
    labeled("金額（円）", amountInput(ctx)),
    labeled("メモ", memoInput(ctx)),
  );
  controls.append(...reservationPairs(ctx, reservableAccounts(ctx)), fields, submitRow(ctx));
  return controls;
}

export function reservationForm(ctx: RenderContext): HTMLElement {
  const node = section("reservation-new", "移動を予約する");
  const form = el("form", "reservation-form");
  form.append(formControls(ctx));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit(ctx);
  });
  node.append(
    form,
    el(
      "p",
      `note mt-3 ${FINE_PRINT}`,
      "予約だけではお金は動きません。銀行サイトの振替ページを開くと、ここに書いた内容を入力できます。",
    ),
  );
  return node;
}
