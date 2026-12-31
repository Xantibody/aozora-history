import { WARNING, el } from "./dom.ts";
import { formatShortDateTime, formatYen } from "./format.ts";
import type { PlanIssue } from "../domain/reservation-rules.ts";
import type { RenderContext } from "./context.ts";
import { planIssues } from "../domain/reservation-rules.ts";

/** 未実行の予約を全体として見たときの問題を、直し方が分かる言葉で知らせる */

function describeIssue(issue: PlanIssue, takenAt: number): string {
  const { name } = issue.account;
  return issue.kind === "missing"
    ? `${name} は、いまの口座の一覧にありません。この口座の予約は銀行の画面に入力できません`
    : `全部実行すると ${name} が${formatYen(issue.lacking)}足りません（${formatShortDateTime(takenAt)}の残高で計算）`;
}

export function reservationIssues(ctx: RenderContext): HTMLElement[] {
  const latest = ctx.data.snapshots.at(-1);
  const issues = latest === undefined ? [] : planIssues(ctx.data.reservations, latest.accounts);
  if (latest === undefined || issues.length === 0) {
    return [];
  }
  const list = el("ul", `reservation-issues mb-3 flex flex-col gap-1 text-[12.5px] ${WARNING}`);
  list.append(...issues.map((issue) => el("li", undefined, describeIssue(issue, latest.takenAt))));
  return [list];
}
