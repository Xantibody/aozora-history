import type { BalanceChange, BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { PlacedStatement, StatementScope } from "./statement-change.ts";
import { primaryStatements, sortStatementsDesc, valueDateOf } from "./statement.ts";
import type { StatementBook } from "./statement-interval.ts";
import type { StatementEntry } from "./statement.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { counterpartyOf } from "./counterparty.ts";
import { foldExplained } from "./statement-change.ts";
import { mappedAccount } from "./tran-mapping.ts";
import { settlementIn } from "./statement-interval.ts";

/** その取引の前後で、口座の残高がいくらからいくらになったか */
export interface AccountBalance {
  before: number;
  after: number;
}

/**
 * カードログの1行。振替・外部入出金・代表口座の明細・残高記録のいずれか。
 *
 * 代表口座の明細を別のタブに分けていたときは、同じ日のお金の動きを見るのに
 * 画面を行き来する必要があった。口座が違うだけで起きたことは同じなので、
 * ひとつの時系列に並べる
 */
export type LogEntry =
  | {
      kind: "transfer";
      at: number;
      transfer: TransferRecord;
      balances: { from?: AccountBalance; to?: AccountBalance };
    }
  | {
      kind: "external";
      at: number;
      change: BalanceChange;
      /** 口座別明細から分かった相手(引落先など)の摘要。分からなければ無い */
      counterparty?: string;
    }
  | {
      kind: "statement";
      at: number;
      statement: StatementEntry;
      account?: StatementScope;
      balance?: AccountBalance;
      /**
       * この明細で説明が付き、行として出さなくなった残高変動。明細を取り込む前に
       * 残高変動の行へ付けたメモは、この変動のキーに残っている
       */
      explains?: BalanceChange;
    }
  | { kind: "snapshot"; at: number; snapshot: BalanceSnapshot; total: number };

function snapshotEntry(snapshot: BalanceSnapshot): LogEntry {
  const total = snapshot.accounts.reduce((sum, account) => sum + account.balance, 0);
  return { kind: "snapshot", at: snapshot.takenAt, snapshot, total };
}

/**
 * 振替・外部入出金・残高記録を新しい順の1本の時系列ログに統合する。
 * 残高記録は日カードの従属行なので、同時刻では取引の後ろに置く
 */
const logRank = (entry: LogEntry): number => (entry.kind === "snapshot" ? 1 : 0);

export interface LogInput {
  snapshots: BalanceSnapshot[];
  transfers: TransferRecord[];
  /** 区間ごと・口座ごとの残高変動。transfers を差し引いて数えたもの */
  changes: BalanceChange[];
  /**
   * 取り込んだ明細すべて。行として並べるのは代表口座の明細だけで、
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
 * 取れないため、口座別明細に裏付けの無い口座は採らない(推測で別の口座の動きにしない)
 */
function accountFromStatements(
  statement: StatementEntry,
  statements: StatementEntry[],
  mapped: string | null,
): string | null {
  const pairs = statements.filter(
    (line) => line.valueDate === statement.valueDate && line.amount === statement.amount,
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
function closingTimeOf(input: LogInput): (statement: StatementEntry) => number | null {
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
  input: LogInput,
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

function placeStatements(input: LogInput): PlacedStatement[] {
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
 * 口座別明細から読む、その取引の前後の口座残高。
 *
 * 残高記録(スナップショット)は取った時点の値しか持たず、あいだに取引が
 * 重なると途中の残高が分からない。口座別明細は1件ごとに取引後の残高を持つ。
 * 同じ日・同じ金額が同じ口座に2件あると、どちらの残高か決められないので出さない
 */
function balanceFrom(
  statements: StatementEntry[],
  accountId: string,
  movement: { valueDate: string; amount: number },
): AccountBalance | undefined {
  const lines = statements.filter(
    (line) =>
      line.accountId === accountId &&
      line.valueDate === movement.valueDate &&
      line.amount === movement.amount,
  );
  const [line] = lines;
  return lines.length === 1 && line !== undefined
    ? { before: line.balance - line.amount, after: line.balance }
    : undefined;
}

function statementEntry(statements: StatementEntry[], placed: PlacedStatement): LogEntry {
  const { statement, at, account, explains } = placed;
  const balance =
    account === undefined ? undefined : balanceFrom(statements, account.accountId, statement);
  return { kind: "statement", at, statement, account, balance, explains };
}

function transferEntry(statements: StatementEntry[], transfer: TransferRecord): LogEntry {
  const valueDate = valueDateOf(transfer.transferredAt);
  const balances = {
    from: balanceFrom(statements, transfer.from.id, { valueDate, amount: -transfer.amount }),
    to: balanceFrom(statements, transfer.to.id, { valueDate, amount: transfer.amount }),
  };
  return { kind: "transfer", at: transfer.transferredAt, transfer, balances };
}

export function logEntries(input: LogInput): LogEntry[] {
  const changes = input.changes.filter((change) => change.externalDelta !== 0);
  const placed = placeStatements(input);
  const counterpartyFor = counterpartyOf(input.snapshots, input.statements);
  const folded = foldExplained(changes, placed);

  const entries: LogEntry[] = [
    ...input.transfers.map((transfer) => transferEntry(input.statements, transfer)),
    ...changes
      .filter((change) => !folded.has(change))
      .map(
        (change): LogEntry => ({
          kind: "external",
          at: change.toTakenAt,
          change,
          counterparty: counterpartyFor(change),
        }),
      ),
    ...placed.map((line) => statementEntry(input.statements, line)),
    ...input.snapshots.map((sn) => snapshotEntry(sn)),
  ];
  return entries.toSorted((left, right) => right.at - left.at || logRank(left) - logRank(right));
}
