import type { BalanceChange, BalanceSnapshot } from "./ledger.ts";
import { accountBooks, settlementIn } from "./statement-interval.ts";
import { dayStart, valueDateOf } from "./statement.ts";
import type { StatementBook } from "./statement-interval.ts";
import type { StatementEntry } from "./statement.ts";

/**
 * 起算日で見て、明細がその増減の区間に入りうるか。明細は起算日(日単位)しか
 * 持たないため、区間の始まりはその日の0時まで広げて見る。スナップショットを
 * 取った時刻と銀行が起算する日は必ずしも同じ日にならない(深夜の入金など)
 */
function withinDays(statement: StatementEntry, change: BalanceChange): boolean {
  const at = dayStart(statement.valueDate);
  const from = dayStart(valueDateOf(change.fromTakenAt));
  return at !== null && from !== null && at >= from && at <= change.toTakenAt;
}

/**
 * 口座の外との入出金の相手を引く関数。つかいわけ口座ごとの明細を取り込めていれば、
 * 自動引落の引落先などが摘要で分かる。金額と区間で1件に絞れたときだけ摘要を返し、
 * 絞れなければ返さない。
 *
 * 明細がどの区間の動きかは、口座の残高から決まればそれに従う。決まらなければ
 * 起算日で見る(記録と同じ日の明細は、記録の前後どちらの区間にも入りうる)
 */
export function counterpartyOf(
  snapshots: BalanceSnapshot[],
  statements: StatementEntry[],
): (change: BalanceChange) => string | undefined {
  const books = accountBooks(statements);
  const closingOf = settlementIn(snapshots);
  const withinChange = (
    book: StatementBook,
    line: StatementEntry,
    change: BalanceChange,
  ): boolean => {
    const closing = closingOf(book, line);
    return closing === null
      ? withinDays(line, change)
      : snapshots[closing]?.takenAt === change.toTakenAt;
  };
  return (change) => {
    const book = books.get(change.accountId);
    if (book === undefined) {
      return;
    }
    const matched = book.lines.filter(
      (line) => line.amount === change.externalDelta && withinChange(book, line, change),
    );
    return matched.length === 1 && matched[0].remark !== "" ? matched[0].remark : undefined;
  };
}
