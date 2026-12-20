import type { DashboardData } from "./data.ts";
import type { HistoryStore } from "../infrastructure/storage.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { TransferRecord } from "../domain/ledger.ts";
import { mergeLedgers } from "../domain/merge.ts";
import { parseLedgerJson } from "../domain/serialization.ts";
import { toThemePreference } from "./theme.ts";
import { transferCommentKey } from "../domain/comments.ts";
import { transferKey } from "../domain/ledger.ts";

/**
 * 保存された記録と、画面に出すデータを揃える。開くときに読み込み、開いている間に
 * 保存が変わったら食い違うところだけを差し替え、画面での削除や取り込みは両方へ書く
 */

export async function loadDashboardData(store: HistoryStore): Promise<DashboardData> {
  const [
    snapshots,
    transfers,
    statements,
    autoTransfers,
    regularTransfers,
    tranMapping,
    comments,
    deletions,
    syncConfig,
    lastSyncedAt,
    syncFailure,
    debugMode,
    theme,
    lastCollect,
  ] = await Promise.all([
    store.loadSnapshots(),
    store.loadTransfers(),
    store.loadStatements(),
    store.loadAutoTransfers(),
    store.loadRegularTransfers(),
    store.loadTranMapping(),
    store.loadComments(),
    store.loadDeletions(),
    store.loadSyncConfig(),
    store.syncStatus.loadLastSyncedAt(),
    store.syncStatus.loadSyncFailure(),
    store.loadDebugMode(),
    store.loadTheme(),
    store.loadLastCollect(),
  ]);
  return {
    snapshots,
    transfers,
    statements,
    autoTransfers,
    regularTransfers,
    tranMapping,
    comments,
    deletions,
    syncConfig,
    lastSyncedAt,
    syncFailure,
    debugMode,
    theme: toThemePreference(theme),
    lastCollect,
    collectState: "idle",
  };
}

function currentLedger(data: DashboardData): LedgerData {
  return {
    snapshots: data.snapshots,
    transfers: data.transfers,
    statements: data.statements,
    comments: data.comments,
    deletions: data.deletions,
  };
}

export function applyLedger(data: DashboardData, ledger: LedgerData): void {
  data.snapshots = ledger.snapshots;
  data.transfers = ledger.transfers;
  data.statements = ledger.statements;
  data.comments = ledger.comments;
  data.deletions = ledger.deletions;
}

export interface StoredState {
  ledger: LedgerData;
  autoTransfers: DashboardData["autoTransfers"];
  regularTransfers: DashboardData["regularTransfers"];
  tranMapping: DashboardData["tranMapping"];
  syncedAt: number | null;
  syncFailure: DashboardData["syncFailure"];
  lastCollect: DashboardData["lastCollect"];
}

export function sameAsShown(data: DashboardData, stored: StoredState): boolean {
  return (
    stored.syncedAt === data.lastSyncedAt &&
    JSON.stringify(stored.syncFailure) === JSON.stringify(data.syncFailure) &&
    JSON.stringify(stored.ledger) === JSON.stringify(currentLedger(data)) &&
    JSON.stringify(stored.autoTransfers) === JSON.stringify(data.autoTransfers) &&
    JSON.stringify(stored.regularTransfers) === JSON.stringify(data.regularTransfers) &&
    JSON.stringify(stored.tranMapping) === JSON.stringify(data.tranMapping) &&
    JSON.stringify(stored.lastCollect) === JSON.stringify(data.lastCollect)
  );
}

export async function loadStoredState(store: HistoryStore): Promise<StoredState> {
  const [ledger, autoTransfers, regularTransfers, tranMapping, syncedAt, syncFailure, lastCollect] =
    await Promise.all([
      store.loadLedger(),
      store.loadAutoTransfers(),
      store.loadRegularTransfers(),
      store.loadTranMapping(),
      store.syncStatus.loadLastSyncedAt(),
      store.syncStatus.loadSyncFailure(),
      store.loadLastCollect(),
    ]);
  return {
    ledger,
    autoTransfers,
    regularTransfers,
    tranMapping,
    syncedAt,
    syncFailure,
    lastCollect,
  };
}

export function applyStored(data: DashboardData, stored: StoredState): void {
  applyLedger(data, stored.ledger);
  data.autoTransfers = stored.autoTransfers;
  data.regularTransfers = stored.regularTransfers;
  data.tranMapping = stored.tranMapping;
  data.lastSyncedAt = stored.syncedAt;
  data.syncFailure = stored.syncFailure;
  data.lastCollect = stored.lastCollect;
}

export function deleteTransfer(
  store: HistoryStore,
  data: DashboardData,
  transfer: TransferRecord,
): void {
  // 再描画で消えた行が戻らないよう、ローカルにも削除を反映する
  const key = transferKey(transfer);
  data.transfers = data.transfers.filter((record) => transferKey(record) !== key);
  data.deletions = { ...data.deletions, [key]: Date.now() };
  const commentKey = transferCommentKey(transfer);
  if (data.comments[commentKey] !== undefined) {
    data.comments[commentKey] = { text: "", updatedAt: Date.now() };
  }
  void store.deleteTransfer(transfer);
}

export async function importFile(
  store: HistoryStore,
  data: DashboardData,
  text: string,
): Promise<string> {
  try {
    const imported = parseLedgerJson(text);
    const merged = mergeLedgers(currentLedger(data), imported);
    await store.replaceLedger(merged);
    applyLedger(data, merged);
    return `読み込みました（スナップショット${merged.snapshots.length}件・振替${merged.transfers.length}件）`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `読み込みに失敗しました: ${message}`;
  }
}
