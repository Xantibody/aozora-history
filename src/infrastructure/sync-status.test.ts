import { describe, expect, it } from "vitest";
import type { StorageArea } from "./storage.ts";
import { SyncStatusStore } from "./sync-status.ts";

function fakeStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: (key) => Promise.resolve(data.has(key) ? { [key]: data.get(key) } : {}),
    set: (items) => {
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
      return Promise.resolve();
    },
  };
}

describe("SyncStatusStoreの最終同期時刻", () => {
  it("初期状態はnullを返す", async () => {
    const status = new SyncStatusStore(fakeStorage(), () => 777);

    await expect(status.loadLastSyncedAt()).resolves.toBeNull();
  });

  it("markSyncedで現在時刻を記録する", async () => {
    const status = new SyncStatusStore(fakeStorage(), () => 777);

    await status.markSynced(null);

    await expect(status.loadLastSyncedAt()).resolves.toBe(777);
  });
});

describe("SyncStatusStoreの同期の失敗", () => {
  it("失敗を記録すると、その時刻と内容を返す", async () => {
    const status = new SyncStatusStore(fakeStorage(), () => 777);

    await status.markSyncFailed("R2への保存に失敗しました: HTTP 403 AccessDenied");

    await expect(status.loadSyncFailure()).resolves.toStrictEqual({
      at: 777,
      message: "R2への保存に失敗しました: HTTP 403 AccessDenied",
    });
  });

  it("その後に同期できたら、失敗の記録は消える", async () => {
    const status = new SyncStatusStore(fakeStorage(), () => 777);
    await status.markSyncFailed("R2への保存に失敗しました: HTTP 403 AccessDenied");

    await status.markSynced(null);

    await expect(status.loadSyncFailure()).resolves.toBeNull();
  });
});
