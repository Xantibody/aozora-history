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
