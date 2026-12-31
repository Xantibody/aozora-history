import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore } from "./storage.ts";
import type { ReservationStore } from "./reservation-store.ts";
import type { StorageArea } from "./storage.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const move = { from: wallet, to: savings, amount: 5000, memo: "" };

/** 読み書きのたびに少し待つstorage。操作が重なったときの順番を確かめる */
function slowStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: async (key) => {
      await Promise.resolve();
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    set: async (items) => {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
    },
  };
}

describe("予約の保存", () => {
  let storage: StorageArea | null = null;
  let store: ReservationStore | null = null;

  beforeEach(() => {
    storage = slowStorage();
    store = new HistoryStore(storage).reservations;
  });

  it("決まりを外れた予約は保存しない", async () => {
    await expect(store!.add({ ...move, to: wallet })).rejects.toThrow("別の口座");
    await expect(store!.add({ ...move, amount: 0 })).rejects.toThrow("1円以上");

    await expect(store!.load()).resolves.toStrictEqual([]);
  });

  it("続けて書き換えても、先の書き換えが消えない", async () => {
    await Promise.all([store!.add(move), store!.add({ ...move, amount: 3000 })]);
    const [first, second] = await store!.load();
    await Promise.all([store!.mark([first.id], "done"), store!.mark([second.id], "deleted")]);

    const reservations = await store!.load();
    expect(reservations.map(({ amount, state }) => [amount, state])).toStrictEqual([
      [5000, "done"],
      [3000, "deleted"],
    ]);
  });

  it("書き込みに失敗しても、次の書き換えは止めない", async () => {
    vi.spyOn(storage!, "set").mockRejectedValueOnce(new Error("容量不足"));

    await expect(store!.add(move)).rejects.toThrow("容量不足");
    await expect(store!.add(move)).resolves.toHaveLength(1);
  });
});
