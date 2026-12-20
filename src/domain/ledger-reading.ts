import type { BalanceChange, TransferRecord } from "./ledger.ts";
import type { LogEntry } from "./log.ts";
import type { ReconcileInput } from "./reconcile.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { detectBalanceChanges } from "./ledger.ts";
import { logEntries } from "./log.ts";
import { readExternals } from "./external.ts";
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

export interface LedgerReading {
  /** 記録済みの振替と、拾い直した振替を合わせたもの。集計はこれを使う */
  transfers: TransferRecord[];
  /** 口座別明細や残高の差額から拾い直した分だけ。記録ではないため削除できず、表示で区別する */
  detected: TransferRecord[];
  /**
   * 区間ごと・口座ごとの残高変動。振替をすべて差し引いてあり、externalDelta が
   * 残るものは振替で説明できない増減(給与などの外部入金・自動引落などの外部出金)
   */
  changes: BalanceChange[];
  /** ログの行。新しい順 */
  log: LogEntry[];
}

/** now は当日の明細を置く時刻。置き方の理由は statementAt にある */
export function readLedger(records: LedgerRecords, now: number): LedgerReading {
  const { transfers, detected } = reconcile(records);
  const changes = detectBalanceChanges(records.snapshots, transfers);
  const { snapshots, statements = [] } = records;
  const externals = readExternals({
    snapshots,
    changes,
    statements,
    placeAt: (valueDate) => statementAt(valueDate, now),
    tranMapping: records.tranMapping,
  });
  const log = logEntries({ snapshots, transfers, statements, externals });
  return { transfers, detected, changes, log };
}
