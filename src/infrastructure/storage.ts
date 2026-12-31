import type {
  AutoTransferSetting,
  RegularTransferSetting,
  TranMapping,
} from "../domain/bank-settings.ts";
import type { BalanceSnapshot, TransferRecord } from "../domain/ledger.ts";
import { ledgerReaders, loadLedger } from "./ledger-storage.ts";
import type { CollectReport } from "../domain/diagnostics.ts";
import type { Comments } from "../domain/comments.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { LedgerWriter } from "./ledger-writer.ts";
import { ReservationStore } from "./reservation-store.ts";
import type { SyncConfig } from "./r2client.ts";
import { SyncStatusStore } from "./sync-status.ts";
import { createLedgerWriter } from "./ledger-writer.ts";

export type { Comments } from "../domain/comments.ts";
export { LEDGER_KEYS } from "./ledger-storage.ts";
export { LAST_SYNCED_KEY, SYNC_FAILURE_KEY } from "./sync-status.ts";

export interface StorageArea {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
}

const SYNC_CONFIG_KEY = "syncConfig";
/**
 * 定額自動振替の設定。銀行側の設定をそのまま写したもので記録ではないため、
 * LEDGER_KEYSに含めない(端末間で同期しなくても、各端末が銀行から取り直せる)
 */
export const AUTO_TRANSFERS_KEY = "autoTransferSettings";
/** 定額自動振込の契約。定額自動振替と同じ理由でLEDGER_KEYSに含めない */
export const REGULAR_TRANSFERS_KEY = "regularTransferSettings";
/** つかいわけ口座の入出金の設定。定額自動振替と同じ理由でLEDGER_KEYSに含めない */
const TRAN_MAPPING_KEY = "tranMappingSettings";
/** 設定画面にデバッグ欄を出すかどうか。既定は出さない */
const DEBUG_MODE_KEY = "debugMode";
/** 画面の明暗。端末ごとの見え方の設定なのでLEDGER_KEYSに含めない(同期しない) */
const THEME_KEY = "themePreference";
/** 最後の取り込みの結果。記録ではなく診断用なのでLEDGER_KEYSに含めない */
export const LAST_COLLECT_KEY = "lastCollectReport";
/** 最後に銀行APIから取得した時刻。同上の理由でLEDGER_KEYSに含めない */
export const LAST_COLLECTED_KEY = "lastCollectedAt";

export class HistoryStore {
  private readonly storage: StorageArea;

  private readonly now: () => number;

  /** 台帳への書き込みはすべてここを通す。直に書くと、別の画面の書き込みを消しうる */
  private readonly write: LedgerWriter;

  /** R2との同期の記録。台帳と同じ場所に置くが、台帳には含めない */
  public readonly syncStatus: SyncStatusStore;

  /** 移動の予約 */
  public readonly reservations: ReservationStore;

  /** writeを省くとその場で書く。拡張では、書き込みを1か所に集めるものを渡す */
  public constructor(
    storage: StorageArea,
    now: () => number = Date.now,
    write: LedgerWriter = createLedgerWriter(storage),
  ) {
    this.storage = storage;
    this.now = now;
    this.write = write;
    this.syncStatus = new SyncStatusStore(storage, now);
    this.reservations = new ReservationStore(storage, { now, write });
  }

  public loadSnapshots(): Promise<BalanceSnapshot[]> {
    return ledgerReaders.snapshots(this.storage);
  }

  public loadTransfers(): Promise<TransferRecord[]> {
    return ledgerReaders.transfers(this.storage);
  }

  /** 直前と残高が変わっていた場合のみ保存し、保存したかどうかを返す */
  public async recordSnapshot(snapshot: BalanceSnapshot): Promise<boolean> {
    const changed = await this.write({ kind: "addSnapshot", snapshot });
    return changed.length > 0;
  }

  public async recordTransfer(transfer: TransferRecord): Promise<void> {
    await this.write({ kind: "addTransfer", transfer });
  }

  public loadStatements(): Promise<LedgerData["statements"]> {
    return ledgerReaders.statements(this.storage);
  }

  /**
   * 取得した明細を取り込む。銀行APIは毎回同じ明細を返すため、内容が
   * 変わらなければ書き込まない(自動同期の空振りを防ぐ)。保存したかどうかを返す
   */
  public async recordStatements(statements: LedgerData["statements"]): Promise<boolean> {
    const changed = await this.write({ kind: "mergeStatements", statements });
    return changed.length > 0;
  }

  public async loadAutoTransfers(): Promise<AutoTransferSetting[]> {
    const items = await this.storage.get(AUTO_TRANSFERS_KEY);
    return (items[AUTO_TRANSFERS_KEY] as AutoTransferSetting[] | undefined) ?? [];
  }

  /** 設定は滅多に変わらないため、変わっていなければ書き込まない。保存したかどうかを返す */
  public async recordAutoTransfers(settings: AutoTransferSetting[]): Promise<boolean> {
    const existing = await this.loadAutoTransfers();
    if (JSON.stringify(settings) === JSON.stringify(existing)) {
      return false;
    }
    await this.storage.set({ [AUTO_TRANSFERS_KEY]: settings });
    return true;
  }

  public async loadRegularTransfers(): Promise<RegularTransferSetting[]> {
    const items = await this.storage.get(REGULAR_TRANSFERS_KEY);
    return (items[REGULAR_TRANSFERS_KEY] as RegularTransferSetting[] | undefined) ?? [];
  }

  /** 契約も滅多に変わらないため、変わっていなければ書き込まない。保存したかどうかを返す */
  public async recordRegularTransfers(settings: RegularTransferSetting[]): Promise<boolean> {
    const existing = await this.loadRegularTransfers();
    if (JSON.stringify(settings) === JSON.stringify(existing)) {
      return false;
    }
    await this.storage.set({ [REGULAR_TRANSFERS_KEY]: settings });
    return true;
  }

  /** 一度も取り込めていなければnull */
  public async loadTranMapping(): Promise<TranMapping | null> {
    const items = await this.storage.get(TRAN_MAPPING_KEY);
    return (items[TRAN_MAPPING_KEY] as TranMapping | undefined) ?? null;
  }

  /** 設定は滅多に変わらないため、変わっていなければ書き込まない。保存したかどうかを返す */
  public async recordTranMapping(mapping: TranMapping): Promise<boolean> {
    const existing = await this.loadTranMapping();
    if (JSON.stringify(mapping) === JSON.stringify(existing)) {
      return false;
    }
    await this.storage.set({ [TRAN_MAPPING_KEY]: mapping });
    return true;
  }

  public async loadDebugMode(): Promise<boolean> {
    const items = await this.storage.get(DEBUG_MODE_KEY);
    return items[DEBUG_MODE_KEY] === true;
  }

  public async saveDebugMode(enabled: boolean): Promise<void> {
    await this.storage.set({ [DEBUG_MODE_KEY]: enabled });
  }

  /**
   * 保存された明暗の設定。読める値かどうかの判断は画面側(theme.ts)に任せ、
   * ここは文字列として出し入れするだけにする(storageが画面の都合を知らずに済む)
   */
  public async loadTheme(): Promise<string | null> {
    const items = await this.storage.get(THEME_KEY);
    const stored = items[THEME_KEY];
    return typeof stored === "string" ? stored : null;
  }

  public async saveTheme(preference: string): Promise<void> {
    await this.storage.set({ [THEME_KEY]: preference });
  }

  public async loadLastCollect(): Promise<CollectReport | null> {
    const items = await this.storage.get(LAST_COLLECT_KEY);
    return (items[LAST_COLLECT_KEY] as CollectReport | undefined) ?? null;
  }

  public async recordLastCollect(report: CollectReport): Promise<void> {
    await this.storage.set({ [LAST_COLLECT_KEY]: report });
  }

  /**
   * 次に銀行サイトを開いたときの取り込みを、間隔を待たずに走らせる。
   * 銀行サイトのタブが開いていれば、この変更を拾ってその場で取りに行く
   */
  public async requestCollect(): Promise<void> {
    await this.storage.set({ [LAST_COLLECTED_KEY]: null });
  }

  public loadComments(): Promise<Comments> {
    return ledgerReaders.comments(this.storage);
  }

  public loadDeletions(): Promise<Record<string, number>> {
    return ledgerReaders.deletions(this.storage);
  }

  /** 振替を削除する。同期で復活しないよう削除の記録を残し、コメントも削除する */
  public async deleteTransfer(transfer: TransferRecord): Promise<void> {
    await this.write({ kind: "deleteTransfer", transfer, at: this.now() });
  }

  public loadLedger(): Promise<LedgerData> {
    return loadLedger(this.storage);
  }

  /** 別の端末やファイルの台帳を取り込む。いまある記録とはマージし、上書きはしない */
  public async mergeLedger(ledger: LedgerData): Promise<void> {
    await this.write({ kind: "mergeLedger", ledger });
  }

  public async loadLastCollectedAt(): Promise<number | null> {
    const items = await this.storage.get(LAST_COLLECTED_KEY);
    return (items[LAST_COLLECTED_KEY] as number | undefined) ?? null;
  }

  public async markCollected(): Promise<void> {
    await this.storage.set({ [LAST_COLLECTED_KEY]: this.now() });
  }

  public async loadSyncConfig(): Promise<SyncConfig | null> {
    const items = await this.storage.get(SYNC_CONFIG_KEY);
    return (items[SYNC_CONFIG_KEY] as SyncConfig | undefined) ?? null;
  }

  public async saveSyncConfig(config: SyncConfig): Promise<void> {
    await this.storage.set({ [SYNC_CONFIG_KEY]: config });
  }

  /** 空のコメントは削除として扱う */
  public async setComment(key: string, text: string): Promise<void> {
    await this.write({ kind: "setComment", key, text, at: this.now() });
  }
}
