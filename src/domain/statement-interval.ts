import { sortStatementsDesc, valueDateOf } from "./statement.ts";
import type { BalanceSnapshot } from "./ledger.ts";
import type { StatementEntry } from "./statement.ts";

/**
 * 明細の取引が、どの残高記録までに済んでいたか。
 *
 * 明細は起算日しか持たず、記録と同じ日の明細が記録の前か後かは日付では
 * 分からない。明細は1件ごとに取引後の残高を持つので、記録の残高と合う位置を
 * その日の明細の前後から探す。合う位置が1つに決まらなければ
 * (取り込めていない明細がある、同じ残高を行き来した)言い切らない
 */

/** 同じ口座の明細の列と、その口座の残高を残高記録から読む方法 */
export interface StatementBook {
  /** 起きた順 */
  lines: StatementEntry[];
  /** その記録での口座の残高。記録にその口座が無ければ undefined */
  balanceIn: (snapshot: BalanceSnapshot) => number | undefined;
}

/** つかいわけ口座ごとの明細の列。残高は、残高記録のその口座の残高と比べる */
export function accountBooks(statements: StatementEntry[]): Map<string, StatementBook> {
  const books = new Map<string, StatementBook>();
  for (const line of sortStatementsDesc(statements).toReversed()) {
    const { accountId } = line;
    if (accountId !== undefined) {
      const book = books.get(accountId) ?? {
        lines: [],
        balanceIn: (snapshot: BalanceSnapshot): number | undefined =>
          snapshot.accounts.find((account) => account.id === accountId)?.balance,
      };
      book.lines.push(line);
      books.set(accountId, book);
    }
  }
  return books;
}

/** 口座の明細が count 件済んだ時点の残高 */
function balanceAfter(lines: StatementEntry[], count: number): number {
  const [first] = lines;
  return count === 0 ? first.balance - first.amount : lines[count - 1].balance;
}

/** 残高記録の時点で、口座の明細が何件まで済んでいたか */
function settledCount(lines: StatementEntry[], day: string, balance: number): number | null {
  const before = lines.filter((line) => line.valueDate < day).length;
  const through = lines.filter((line) => line.valueDate <= day).length;
  const counts = Array.from({ length: through - before + 1 }, (_slot, offset) => before + offset);
  const matched = counts.filter((count) => balanceAfter(lines, count) === balance);
  return matched.length === 1 ? matched[0] : null;
}

/**
 * 明細の取引が済んでいた最初の残高記録の位置を引く関数。最後の記録までに
 * 済んでいなければ記録の数を、記録の前か後か見分けられなければ null を返す。
 *
 * 記録の日付は先に1回だけ読んでおく。明細1件ごとに全部の記録の日付を
 * 作り直すと、記録がたまるほど掛け算で効いてくる
 */
export function settlementIn(
  snapshots: BalanceSnapshot[],
): (book: StatementBook, line: StatementEntry) => number | null {
  const days = snapshots.map((snapshot) => valueDateOf(snapshot.takenAt));
  const settledBy = (book: StatementBook, line: StatementEntry, index: number): boolean | null => {
    const day = days[index];
    if (day !== line.valueDate) {
      return day > line.valueDate;
    }
    const balance = book.balanceIn(snapshots[index]);
    const settled = balance === undefined ? null : settledCount(book.lines, day, balance);
    return settled === null ? null : book.lines.indexOf(line) < settled;
  };
  return (book, line) => {
    const index = days.findIndex((_day, at) => settledBy(book, line, at) !== false);
    if (index === -1) {
      return snapshots.length;
    }
    return settledBy(book, line, index) === true ? index : null;
  };
}
