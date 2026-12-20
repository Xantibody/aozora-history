import type { StorageArea } from "./storage.ts";
import type { SyncedVersion } from "./r2sync.ts";

/** 最後にR2と同期できた時刻。台帳ではないためLEDGER_KEYSに含めない(自動同期のループ防止) */
export const LAST_SYNCED_KEY = "lastSyncedAt";
/** 最後に同期したR2の版。同上の理由でLEDGER_KEYSに含めない */
const SYNCED_VERSION_KEY = "syncedVersion";
/** 最後の同期の失敗。backgroundの自動同期は画面を持たないので、ダッシュボードがここを読んで出す */
export const SYNC_FAILURE_KEY = "syncFailure";

/** 同期の失敗。次に同期できたら消える */
export interface SyncFailure {
  at: number;
  /** 何をして、R2が何と答え、何を確かめればよいか(複数行) */
  message: string;
}

/** R2との同期の記録。台帳と違って端末ごとのもので、R2へは送らない */
export class SyncStatusStore {
  private readonly storage: StorageArea;

  private readonly now: () => number;

  public constructor(storage: StorageArea, now: () => number) {
    this.storage = storage;
    this.now = now;
  }

  public async loadLastSyncedAt(): Promise<number | null> {
    const items = await this.storage.get(LAST_SYNCED_KEY);
    return (items[LAST_SYNCED_KEY] as number | undefined) ?? null;
  }

  /** version は次の同期で読まずに書くための版。わからなければnull */
  public async markSynced(version: SyncedVersion | null): Promise<void> {
    await this.storage.set({
      [LAST_SYNCED_KEY]: this.now(),
      [SYNCED_VERSION_KEY]: version,
      [SYNC_FAILURE_KEY]: null,
    });
  }

  public async markSyncFailed(message: string): Promise<void> {
    await this.storage.set({ [SYNC_FAILURE_KEY]: { at: this.now(), message } });
  }

  public async loadSyncFailure(): Promise<SyncFailure | null> {
    const items = await this.storage.get(SYNC_FAILURE_KEY);
    return (items[SYNC_FAILURE_KEY] as SyncFailure | null | undefined) ?? null;
  }

  public async loadSyncedVersion(): Promise<SyncedVersion | null> {
    const items = await this.storage.get(SYNCED_VERSION_KEY);
    return (items[SYNCED_VERSION_KEY] as SyncedVersion | null | undefined) ?? null;
  }
}
