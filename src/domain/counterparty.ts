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
interface ClosedLine {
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

/** 残高変動の区間に入る口座別明細と、その直前の明細 */
export interface IntervalLines {
  lines: ClosedLine[];
  /** 区間の最初の明細の1つ前。区間より前の明細を取り込めていなければ無い */
  previous: ClosedLine | undefined;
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
): (change: BalanceChange) => IntervalLines {
  const books = closedBooks(snapshots, statements);
  return (change) => {
    const book = books.get(change.accountId) ?? [];
    const lines = book.filter(({ line, closesAt }) =>
      closesAt === null ? withinDays(line, change) : closesAt === change.toTakenAt,
    );
    const first = lines.length > 0 ? book.indexOf(lines[0]) : -1;
    return { lines, previous: first > 0 ? book[first - 1] : undefined };
  };
}

/**
 * 口座の外との入出金の相手。つかいわけ口座ごとの明細を取り込めていれば、
 * 自動引落の引落先などが摘要で分かる。区間の明細を金額で1件に絞れたときだけ
 * 摘要を返し、絞れなければ返さない。
 *
 * taken は代表口座の明細の行として出した取引。同じ日・同じ額の口座別明細は
 * その取引のものなので、残りの額の相手には使わない(額が同じでも別の取引)
 */
export function counterpartyIn(
  { lines }: IntervalLines,
  amount: number,
  taken: StatementEntry[],
): string | undefined {
  const matched = lines.filter(
    ({ line }) =>
      line.amount === amount &&
      !taken.some((other) => other.valueDate === line.valueDate && other.amount === line.amount),
  );
  return matched.length === 1 && matched[0].line.remark !== "" ? matched[0].line.remark : undefined;
}

/**
 * 区間より前に済んだ明細から、区間の明細まで残高が途切れずにつながっているか。
 * 銀行は直近の明細しか返さないので、取り込めた明細が区間の途中から始まることがある。
 * そのときの合計は、抜けた明細があっても差額とたまたま合いうる
 */
function coversOpening({ lines, previous }: IntervalLines, change: BalanceChange): boolean {
  if (previous?.closesAt === null || previous === undefined) {
    return false;
  }
  const run = [previous, ...lines].map(({ line }) => line);
  return (
    previous.closesAt <= change.fromTakenAt &&
    run.every((line, index) => index === 0 || run[index - 1].balance === line.balance - line.amount)
  );
}

/**
 * 区間の口座別明細のうち、口座の外との出入りで、合わせてちょうどこの変動に
 * なるもの。合わなければ空。振替の明細は除く(数えた振替は変動から差し引いてある)。
 *
 * 区間が残高から決まらない明細が混ざれば空にする。起算日だけで区間に入れた明細は
 * 隣の区間の動きかもしれず、合計がたまたま合っても内訳とは言えない。
 * 区間の始まりまで明細を取り込めていなければ、やはり空にする
 */
export function breakdownIn(interval: IntervalLines, change: BalanceChange): StatementEntry[] {
  const { lines } = interval;
  const settled = lines.every(({ closesAt }) => closesAt === change.toTakenAt);
  const outside = lines.map(({ line }) => line).filter((line) => !isTransferLine(line));
  const total = outside.reduce((sum, line) => sum + line.amount, 0);
  const complete = settled && coversOpening(interval, change);
  return complete && outside.length > 0 && total === change.externalDelta ? outside : [];
}
