import type { BalanceChange, BalanceSnapshot } from "./ledger.ts";
import { accountLinesOf, breakdownIn, counterpartyIn } from "./counterparty.ts";
import { primaryStatements, sortStatementsDesc } from "./statement.ts";
import type { PlacedStatement } from "./statement-change.ts";
import type { StatementBook } from "./statement-interval.ts";
import type { StatementEntry } from "./statement.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { foldExplained } from "./statement-change.ts";
import { isTransferLine } from "./statement-transfer.ts";
import { mappedAccount } from "./tran-mapping.ts";
import { settlementIn } from "./statement-interval.ts";

/**
 * 口座の外との入出金の読み取り。振替を差し引いても残った残高変動を、
 * 取り込んだ明細と突き合わせて、どの出入りだったかを読む。
 *
 * ログの行を組む前に済ませておく。行の並べ方と出来事の読み方を一緒にすると、
 * 読み方を直すたびに並べ方まで見直すことになる
 */

export interface ExternalInput {
  snapshots: BalanceSnapshot[];
  /** 区間ごと・口座ごとの残高変動。振替を差し引いて数えたもの */
  changes: BalanceChange[];
  /**
   * 取り込んだ明細すべて。代表口座の明細は外部入出金そのもので、
   * つかいわけ口座の明細は代表口座の明細がどの口座の動きかを読むのに使う
   */
  statements: StatementEntry[];
  /**
   * 明細は起算日しか持たないため、その日のどの時刻に置くかは呼び出し側が決める。
   * 同じ日の残高記録より前に済んだと残高から分かる明細は、それより前には置かない
   */
  placeAt: (valueDate: string) => number | null;
  /** つかいわけ口座の入出金の設定。取り込めていなければ無い */
  tranMapping?: TranMapping | null;
}

/** 代表口座の明細で説明の付かなかった残高変動 */
interface ExternalChange {
  change: BalanceChange;
  /** 外部入出金の行に出す額。代表口座の明細で一部だけ説明が付いたときは、その残り */
  amount: number;
  /** 口座別明細から分かった相手(引落先など)の摘要。分からなければ無い */
  counterparty: string | undefined;
}

export interface ExternalReading {
  /** 代表口座の明細。どのつかいわけ口座の動きか、どの残高変動を説明したかを書き込んである */
  statements: PlacedStatement[];
  changes: ExternalChange[];
  /**
   * 口座の外との出入りだと明細から言い切れる変動。その口座の口座別明細のうち、
   * 残高から区間の決まった振替以外の合計がちょうど合うもの。
   *
   * 代表口座の明細では言い切らない。口座ごとの出入りの内訳を表さないので、
   * 同じ口座で出金と入金が打ち消し合う区間では、一部の明細で差額がたまたま合う。
   * どの口座の出入りかも、同じ向きの変動が複数あれば決まらない
   */
  pinned: Set<BalanceChange>;
}

/** 口座IDから口座名を引く。名前は変えられるので、新しいスナップショットのものを採る */
function accountNames(snapshots: BalanceSnapshot[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const snapshot of snapshots.toSorted((left, right) => left.takenAt - right.takenAt)) {
    for (const account of snapshot.accounts) {
      names.set(account.id, account.name);
    }
  }
  return names;
}

/** 口座別明細が指す口座がちょうど1つなら、その口座ID */
function soleAccount(statements: StatementEntry[]): string | null {
  const accounts = new Set(statements.flatMap((line) => line.accountId ?? []));
  const [accountId] = accounts;
  return accounts.size === 1 && accountId !== undefined ? accountId : null;
}

/**
 * 代表口座の明細と同じ出来事を記録した、つかいわけ口座の明細の口座。
 *
 * 代表口座の残高はつかいわけ口座の合計なので、代表口座の明細1件には必ず
 * どれかの口座の明細が同じ日・同じ金額で対になる。残高変動との突き合わせと違い、
 * スナップショットの間隔に左右されない。
 *
 * 同じ日・同じ金額が複数の口座にあれば摘要の一致で絞る。それでも決まらなければ、
 * 入出金の設定が指す口座がその中にあるときだけそれを採る。設定は今のものしか
 * 取れないため、口座別明細に裏付けの無い口座は採らない(推測で別の口座の動きにしない)。
 *
 * 口座間の振替の明細は対にしない。代表口座の明細は口座の外との出入りだけを載せるので、
 * 同じ日・同じ額の振替は別の出来事
 */
function accountFromStatements(
  statement: StatementEntry,
  statements: StatementEntry[],
  mapped: string | null,
): string | null {
  const pairs = statements.filter(
    (line) =>
      line.valueDate === statement.valueDate &&
      line.amount === statement.amount &&
      !isTransferLine(line),
  );
  const sameRemark = pairs.filter((line) => line.remark === statement.remark);
  const confirmed = pairs.some((line) => line.accountId === mapped) ? mapped : null;
  return soleAccount(pairs) ?? soleAccount(sameRemark) ?? confirmed;
}

/**
 * 代表口座の明細の列。代表口座の残高はつかいわけ口座の合計なので、残高記録では
 * 全口座の残高の和がその時点の代表口座の残高になる
 */
function primaryBook(statements: StatementEntry[]): StatementBook {
  return {
    lines: sortStatementsDesc(primaryStatements(statements)).toReversed(),
    balanceIn: (snapshot) => snapshot.accounts.reduce((sum, account) => sum + account.balance, 0),
  };
}

/** 代表口座の明細ごとに、取引が済んでいた最初の残高記録の時刻を引く関数 */
function closingTimeOf(input: ExternalInput): (statement: StatementEntry) => number | null {
  const book = primaryBook(input.statements);
  const closingOf = settlementIn(input.snapshots);
  return (statement) => {
    const closing = closingOf(book, statement);
    if (closing === null) {
      return null;
    }
    return input.snapshots[closing]?.takenAt ?? Number.POSITIVE_INFINITY;
  };
}

/** 明細がどのつかいわけ口座の動きか。入出金の設定が指す口座は決め手として別に持つ */
function scopeOf(
  input: ExternalInput,
  names: Map<string, string>,
  statement: StatementEntry,
): Pick<PlacedStatement, "account" | "mapped"> {
  const mapped =
    input.tranMapping === undefined || input.tranMapping === null
      ? null
      : mappedAccount(input.tranMapping, statement);
  const accountId = accountFromStatements(statement, input.statements, mapped);
  const account =
    accountId === null ? undefined : { accountId, accountName: names.get(accountId) ?? accountId };
  return { account, mapped };
}

function placeStatements(input: ExternalInput): PlacedStatement[] {
  const names = accountNames(input.snapshots);
  const closingTime = closingTimeOf(input);
  const placed: PlacedStatement[] = [];
  for (const statement of primaryStatements(input.statements)) {
    const at = input.placeAt(statement.valueDate);
    if (at !== null) {
      const closesAt = closingTime(statement);
      // 同じ日の記録より前に済んだと残高から分かれば、その記録の時刻に寄せる。
      // 拾い直した振替と同じ置き方で、記録の行より後の出来事に見せない
      const settledAt = Math.min(at, closesAt ?? at);
      placed.push({ statement, at: settledAt, ...scopeOf(input, names, statement), closesAt });
    }
  }
  return placed;
}

/**
 * 振替で説明できない残高変動を、代表口座の明細と口座別明細で読む。
 * 代表口座の明細で説明が付いた変動は明細の側に畳み、残った変動には
 * 口座別明細から分かる相手を添える
 */
export function readExternals(input: ExternalInput): ExternalReading {
  const changes = input.changes.filter((change) => change.externalDelta !== 0);
  const placed = placeStatements(input);
  const linesOf = accountLinesOf(input.snapshots, input.statements);
  const { folded, rest } = foldExplained(changes, placed);
  return {
    statements: placed,
    changes: changes
      .filter((change) => !folded.has(change))
      .map((change) => {
        const { amount, taken } = rest.get(change) ?? { amount: change.externalDelta, taken: [] };
        return { change, amount, counterparty: counterpartyIn(linesOf(change), amount, taken) };
      }),
    pinned: new Set(changes.filter((change) => breakdownIn(linesOf(change), change).length > 0)),
  };
}
