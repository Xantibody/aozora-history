import type { TransferInput } from "./parser.ts";
import { moveProblem } from "./reservation-rules.ts";

/** 銀行サイトの振替フォーム。出金口座・入金口座・金額の3つで成る */
export interface TransferForm {
  from: HTMLSelectElement;
  to: HTMLSelectElement;
  amount: HTMLInputElement;
}

/** 振替フォームのselectは出金口座・入金口座の2つ */
const TRANSFER_SELECT_COUNT = 2;

export function findTransferForm(doc: Document): TransferForm | null {
  const selects = doc.querySelectorAll<HTMLSelectElement>(".exchange-accounts select");
  const amount = doc.querySelector<HTMLInputElement>(".exchange-accounts input.input-amount");
  if (selects.length !== TRANSFER_SELECT_COUNT || amount === null) {
    return null;
  }
  return { from: selects[0], to: selects[1], amount };
}

function hasOption(select: HTMLSelectElement, value: string): boolean {
  return [...select.options].some((option) => option.value === value);
}

/** 人が入力したときと同じ順に知らせる。実サイト(Vue)は値ではなくイベントで入力を受け取る */
function enter(control: HTMLSelectElement | HTMLInputElement, value: string): void {
  control.value = value;
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * 振替フォームへ入力する。「確認」「実行」は押さない。
 * 決まりを外れた移動や、どちらかの口座を選べない移動は、途中まで入れずに何もしない。
 * 入力したかどうかを返す
 */
export function fillTransferForm(doc: Document, move: TransferInput): boolean {
  const form = findTransferForm(doc);
  if (moveProblem(move) !== null) {
    return false;
  }
  if (form === null || !hasOption(form.from, move.from.id) || !hasOption(form.to, move.to.id)) {
    return false;
  }
  enter(form.from, move.from.id);
  enter(form.to, move.to.id);
  enter(form.amount, String(move.amount));
  return true;
}
