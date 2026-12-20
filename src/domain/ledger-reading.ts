import type { BalanceChange, BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { AutoTransferSetting } from "./auto-transfer.ts";
import type { ExternalReading } from "./external.ts";
import type { LogEntry } from "./log.ts";
import type { StatementEntry } from "./statement.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { detectBalanceChanges } from "./ledger.ts";
import { logEntries } from "./log.ts";
import { pairedTransfers } from "./reconcile.ts";
import { readExternals } from "./external.ts";
import { statementAt } from "./statement.ts";
import { unrecordedTransfers } from "./statement-transfer.ts";

/**
 * 保存した記録から、画面が読むお金の動きを1回で組み立てる。
 *
 * 振替の拾い直しとログの組み立ては、同じ記録をひと続きに解釈するもの。
 * 画面ごとに呼び分けると、片方を直したときにもう片方と食い違う。
 * 画面はここが返したものを数えて並べるだけにする
 */

/**
 * 読み取りに使う記録。ダッシュボードが持つ記録一式をそのまま渡せる形にしてある
 * (種類が増えても呼び出し側で並べ替えずに済むように)
 */
export interface LedgerRecords {
  snapshots: BalanceSnapshot[];
  transfers: TransferRecord[];
  /** 定額自動振替の設定。打ち消し合う増減の組を絞り切れないときの決め手 */
  autoTransfers?: AutoTransferSetting[];
  /** 取り込んだ入出金明細。振替の拾い直しと、外部入出金の読み取りに使う */
  statements?: StatementEntry[];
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
function externalsOf(
  records: LedgerRecords,
  now: number,
  changes: BalanceChange[],
): ExternalReading {
  return readExternals({
    snapshots: records.snapshots,
    changes,
    statements: records.statements ?? [],
    placeAt: (valueDate) => statementAt(valueDate, now),
    tranMapping: records.tranMapping,
  });
}

/**
 * 記録済みの振替に、記録に残らなかった振替を拾い直して足す。
 *
 * 拾い直しは2段で行う。口座別明細に載っている振替を先に数え、それでも
 * 残った差額のうち打ち消し合うものを組み直す。差額は同じ区間の外部入出金と
 * 混ざると振替の分を切り出せないため、日付も口座も持つ明細を先に使う。
 * 組み直す前に、明細で外部入出金と口座まで決まる差額は除いておく。同じ区間で
 * 同じ額が出ていき別の口座に入っても、明細に外との出入りとして載っていれば
 * 振替ではない。口座まで決まらない明細では除かない(定額自動振替の設定で
 * 組める振替の相手を、明細の当て推量で消さないように)
 */
function pickUpTransfers(
  records: LedgerRecords,
  now: number,
): Pick<LedgerReading, "transfers" | "detected"> {
  const { snapshots, statements = [] } = records;
  const fromStatements = unrecordedTransfers(snapshots, records.transfers, statements);
  const known = [...records.transfers, ...fromStatements];
  const changes = detectBalanceChanges(snapshots, known);
  const { pinned } = externalsOf(records, now, changes);
  const paired = pairedTransfers(
    changes.filter((change) => !pinned.has(change)),
    records.autoTransfers ?? [],
  );
  const transfers = [...known, ...paired].toSorted(
    (left, right) => left.transferredAt - right.transferredAt,
  );
  return { transfers, detected: [...fromStatements, ...paired] };
}

/** now は当日の明細を置く時刻。置き方の理由は statementAt にある */
export function readLedger(records: LedgerRecords, now: number): LedgerReading {
  const { snapshots, statements = [] } = records;
  const { transfers, detected } = pickUpTransfers(records, now);
  const changes = detectBalanceChanges(snapshots, transfers);
  const externals = externalsOf(records, now, changes);
  const log = logEntries({ snapshots, transfers, statements, externals });
  return { transfers, detected, changes, log };
}
