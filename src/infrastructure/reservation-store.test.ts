import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore } from "./storage.ts";
import type { ReservationStore } from "./reservation-store.ts";
import type { StorageArea } from "./storage.ts";
import { createReservation } from "../domain/reservation.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const move = { from: wallet, to: savings, amount: 5000, memo: "" };

/** 読んだ値が届くまでに少しかかるstorage。その間に別の書き込みが割り込める */
function slowStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: async (key) => {
      const items = data.has(key) ? { [key]: data.get(key) } : {};
      await new Promise((resolve) => {
        setTimeout(resolve, 1);
      });
      return items;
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

  it("台帳の書き戻しと重なっても、どちらの予約も消えない", async () => {
    const ledger = new HistoryStore(storage!);
    const remote = createReservation(move, { id: "remote", at: 1 });
    const replaced = { ...(await ledger.loadLedger()), reservations: [remote] };

    const read = storage!.get;
    // 予約を書き足そうと読んだところへ、書き戻しが割り込む
    let replacing = Promise.resolve();
    vi.spyOn(storage!, "get").mockImplementationOnce((key) => {
      const items = read(key);
      replacing = ledger.replaceLedger(replaced);
      return items;
    });

    await ledger.reservations.add(move);
    await replacing;

    await expect(ledger.reservations.load()).resolves.toHaveLength(2);
  });

  it("書き戻す台帳を読んだ後に済みにした予約は、未実行に戻らない", async () => {
    const ledger = new HistoryStore(storage!);
    const [added] = await ledger.reservations.add(move);
    const stale = await ledger.loadLedger();
    await ledger.reservations.mark([added.id], "done");

    await ledger.replaceLedger(stale);

    const [stored] = await ledger.reservations.load();
    expect(stored.state).toBe("done");
  });

  it("書き込みに失敗しても、次の書き換えは止めない", async () => {
    vi.spyOn(storage!, "set").mockRejectedValueOnce(new Error("容量不足"));

    await expect(store!.add(move)).rejects.toThrow("容量不足");
    await expect(store!.add(move)).resolves.toHaveLength(1);
  });
});
