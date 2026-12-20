import type { BalanceChange, BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { PlacedStatement, StatementScope } from "./statement-change.ts";
import type { ExternalReading } from "./external.ts";
import type { StatementEntry } from "./statement.ts";
import { valueDateOf } from "./statement.ts";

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
      /** 行に出す額。代表口座の明細で一部だけ説明が付いた変動は、その残り */
      amount: number;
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
      /** 一部だけを説明した残高変動。その変動は残りの額で外部入出金の行に出る */
      partOf?: BalanceChange;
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
  /** 取り込んだ明細すべて。取引の前後の口座残高を口座別明細から読む */
  statements: StatementEntry[];
  /** 明細と残高変動を突き合わせた結果。代表口座の明細の行と外部入出金の行になる */
  externals: ExternalReading;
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
  const { statement, at, account, explains, partOf } = placed;
  const balance =
    account === undefined ? undefined : balanceFrom(statements, account.accountId, statement);
  return { kind: "statement", at, statement, account, balance, explains, partOf };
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
  const entries: LogEntry[] = [
    ...input.transfers.map((transfer) => transferEntry(input.statements, transfer)),
    ...input.externals.changes.map(
      ({ change, amount, counterparty }): LogEntry => ({
        kind: "external",
        at: change.toTakenAt,
        change,
        amount,
        counterparty,
      }),
    ),
    ...input.externals.statements.map((line) => statementEntry(input.statements, line)),
    ...input.snapshots.map((sn) => snapshotEntry(sn)),
  ];
  return entries.toSorted((left, right) => right.at - left.at || logRank(left) - logRank(right));
}
