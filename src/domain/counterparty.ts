import type { BalanceChange, BalanceSnapshot } from "./ledger.ts";
import { accountBooks, settlementIn } from "./statement-interval.ts";
import { dayStart, valueDateOf } from "./statement.ts";
import type { StatementEntry } from "./statement.ts";
import { isTransferLine } from "./statement-transfer.ts";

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

/** 口座の明細1件と、それが済んでいた最初の残高記録の時刻(決まらなければ null) */
export interface ClosedLine {
  line: StatementEntry;
  closesAt: number | null;
}

/**
 * 口座ごとの明細に、どの残高記録の区間の動きかを付けておく。
 * 残高変動1件ごとに明細の区間を引き直すと、記録がたまるほど掛け算で効いてくる
 */
function closedBooks(
  snapshots: BalanceSnapshot[],
  statements: StatementEntry[],
): Map<string, ClosedLine[]> {
  const closingOf = settlementIn(snapshots);
  const books = new Map<string, ClosedLine[]>();
  for (const [accountId, book] of accountBooks(statements)) {
    const closed = book.lines.map((line) => {
      const closing = closingOf(book, line);
      return {
        line,
        closesAt:
          closing === null ? null : (snapshots[closing]?.takenAt ?? Number.POSITIVE_INFINITY),
      };
    });
    books.set(accountId, closed);
  }
  return books;
}

/**
 * 残高変動の口座・区間に入る口座別明細を引く関数。
 *
 * 明細がどの区間の動きかは、口座の残高から決まればそれに従う。決まらなければ
 * 起算日で見る(記録と同じ日の明細は、記録の前後どちらの区間にも入りうる)
 */
export function accountLinesOf(
  snapshots: BalanceSnapshot[],
  statements: StatementEntry[],
): (change: BalanceChange) => ClosedLine[] {
  const books = closedBooks(snapshots, statements);
  return (change) =>
    (books.get(change.accountId) ?? []).filter(({ line, closesAt }) =>
      closesAt === null ? withinDays(line, change) : closesAt === change.toTakenAt,
    );
}

/**
 * 口座の外との入出金の相手。つかいわけ口座ごとの明細を取り込めていれば、
 * 自動引落の引落先などが摘要で分かる。区間の明細を金額で1件に絞れたときだけ
 * 摘要を返し、絞れなければ返さない
 */
export function counterpartyIn(lines: ClosedLine[], change: BalanceChange): string | undefined {
  const matched = lines.filter(({ line }) => line.amount === change.externalDelta);
  return matched.length === 1 && matched[0].line.remark !== "" ? matched[0].line.remark : undefined;
}

/**
 * 区間の口座別明細のうち、口座の外との出入りで、合わせてちょうどこの変動に
 * なるもの。合わなければ空。振替の明細は除く(数えた振替は変動から差し引いてある)。
 * 区間が残高から決まらない明細が混ざれば空にする。起算日だけで区間に入れた明細は
 * 隣の区間の動きかもしれず、合計がたまたま合っても内訳とは言えない
 */
export function breakdownIn(lines: ClosedLine[], change: BalanceChange): StatementEntry[] {
  const settled = lines.every(({ closesAt }) => closesAt === change.toTakenAt);
  const outside = lines.map(({ line }) => line).filter((line) => !isTransferLine(line));
  const total = outside.reduce((sum, line) => sum + line.amount, 0);
  return settled && outside.length > 0 && total === change.externalDelta ? outside : [];
}
