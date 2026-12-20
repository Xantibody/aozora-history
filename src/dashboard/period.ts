import { DAY_MS, dayStart } from "../domain/statement.ts";
import type { UiState } from "./context.ts";
import { pad } from "./format.ts";

/** "YYYY-MM" をその月の[開始, 翌月開始)に変換する */
function monthBounds(value: string): [number, number] | null {
  const [year, month] = value.split("-").map(Number);
  if (!year || !month) {
    return null;
  }
  return [new Date(year, month - 1, 1).getTime(), new Date(year, month, 1).getTime()];
}

export function shiftMonth(value: string, delta: number): string {
  const [year, month] = value.split("-").map(Number);
  const shifted = new Date(year, month - 1 + delta, 1);
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}`;
}

/** "YYYY-MM" を「7月」にする。年は月ナビの入力欄が持っているので添えない */
export function monthLabel(value: string): string {
  const [, month] = value.split("-").map(Number);
  return `${month}月`;
}

/** エポックミリ秒をローカル時刻の "YYYY-MM" にする */
export function monthOf(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

export function inPeriod(state: UiState, ms: number): boolean {
  if (state.periodFrom !== null && ms < state.periodFrom) {
    return false;
  }
  if (state.periodToExclusive !== null && ms >= state.periodToExclusive) {
    return false;
  }
  return true;
}

/** 月選択と日付指定は排他。残っている方の入力から境界を計算し直す */
export function applyBounds(state: UiState): void {
  const bounds = state.monthValue === "" ? null : monthBounds(state.monthValue);
  if (bounds !== null) {
    [state.periodFrom, state.periodToExclusive] = bounds;
    return;
  }
  state.periodFrom = state.periodFromValue === "" ? null : dayStart(state.periodFromValue);
  const toStart = state.periodToValue === "" ? null : dayStart(state.periodToValue);
  state.periodToExclusive = toStart === null ? null : toStart + DAY_MS;
}
