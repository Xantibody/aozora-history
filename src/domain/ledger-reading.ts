import type { ReconcileInput, Reconciled } from "./reconcile.ts";
import type { LogEntry } from "./log.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { logEntries } from "./log.ts";
import { reconcile } from "./reconcile.ts";
import { statementAt } from "./statement.ts";

/**
 * 保存した記録から、画面が読むお金の動きを1回で組み立てる。
 *
 * 振替の拾い直しとログの組み立ては、同じ記録をひと続きに解釈するもの。
 * 画面ごとに呼び分けると、片方を直したときにもう片方と食い違う。
 * 画面はここが返したものを数えて並べるだけにする
 */

export interface LedgerRecords extends ReconcileInput {
  /** つかいわけ口座の入出金の設定。取り込めていなければ無い */
  tranMapping?: TranMapping | null;
}

export interface LedgerReading extends Reconciled {
  /** ログの行。新しい順 */
  log: LogEntry[];
}

/** now は当日の明細を置く時刻。置き方の理由は statementAt にある */
export function readLedger(records: LedgerRecords, now: number): LedgerReading {
  const reconciled = reconcile(records);
  const log = logEntries({
    snapshots: records.snapshots,
    transfers: reconciled.transfers,
    statements: records.statements ?? [],
    placeAt: (valueDate) => statementAt(valueDate, now),
    tranMapping: records.tranMapping,
  });
  return { ...reconciled, log };
}
