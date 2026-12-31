import {
  answerLedgerWrites,
  createLedgerWriter,
  createRemoteLedgerWriter,
} from "./ledger-writer.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore } from "./storage.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { LedgerWrite } from "../domain/ledger-write.ts";
import type { LedgerWriter } from "./ledger-writer.ts";
import type { StorageArea } from "./storage.ts";
import { createReservation } from "../domain/reservation.ts";
import { loadLedger } from "./ledger-storage.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const move = { from: wallet, to: savings, amount: 5000 };
const now = (): number => 9;
const accounts = [{ ...wallet, balance: 100 }];

/** 読んだ値が届くまでに少しかかるstorage。その間に別の画面の書き込みが割り込める */
function slowStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: async (key) => {
      const items = data.has(key) ? { [key]: structuredClone(data.get(key)) } : {};
      await new Promise((resolve) => {
        setTimeout(resolve, 1);
      });
      return items;
    },
    set: async (items) => {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        data.set(key, structuredClone(value));
      }
    },
  };
}

describe("別々の画面からの書き込み", () => {
  let bank: HistoryStore | null = null;
  let dashboard: HistoryStore | null = null;

  beforeEach(() => {
    const storage = slowStorage();
    const answer = answerLedgerWrites(createLedgerWriter(storage, now));
    // 実物のメッセージも、値を複製して渡す
    const page = (): HistoryStore =>
      new HistoryStore(
        storage,
        now,
        createRemoteLedgerWriter((message) => Promise.resolve(answer(structuredClone(message)))),
      );
    bank = page();
    dashboard = page();
  });

  it("重なっても、どの記録も消えない", async () => {
    await Promise.all([
      bank!.recordTransfer({ transferredAt: 1, ...move }),
      dashboard!.recordTransfer({ transferredAt: 2, ...move }),
      bank!.setComment("transfer:1", "銀行のページで書いた"),
      dashboard!.setComment("transfer:2", "ダッシュボードで書いた"),
      bank!.reservations.add({ ...move, memo: "" }),
      dashboard!.reservations.add({ ...move, memo: "" }),
      bank!.recordSnapshot({ takenAt: 1, updatedAt: "", accounts }),
      dashboard!.recordSnapshot({ takenAt: 2, updatedAt: "", accounts: [] }),
    ]);

    const ledger = await dashboard!.loadLedger();
    expect(ledger.transfers).toHaveLength(2);
    expect(Object.keys(ledger.comments)).toStrictEqual(["transfer:1", "transfer:2"]);
    expect(ledger.reservations).toHaveLength(2);
    expect(ledger.snapshots).toHaveLength(2);
  });

  it("同期の書き戻しと重なっても、書き戻す内容を読んだ後の記録が消えない", async () => {
    const read = await dashboard!.loadLedger();
    await bank!.recordTransfer({ transferredAt: 1, ...move });
    await bank!.setComment("transfer:1", "旅行");

    await dashboard!.mergeLedger(read);

    const ledger = await bank!.loadLedger();
    expect(ledger.transfers).toHaveLength(1);
    expect(ledger.comments).toStrictEqual({ "transfer:1": { text: "旅行", updatedAt: 9 } });
  });
});

describe("answerLedgerWrites", () => {
  it("台帳の書き込みでないメッセージには応えない", () => {
    const writer = vi.fn<LedgerWriter>();
    const answer = answerLedgerWrites(writer);

    expect([answer(null), answer("writeLedger"), answer({ type: "other" })]).toStrictEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(writer).not.toHaveBeenCalled();
  });
});

describe("createLedgerWriter", () => {
  it("内容が変わらない書き込みでは保存しない", async () => {
    const storage = slowStorage();
    const write = createLedgerWriter(storage, now);
    await write({ kind: "addTransfer", transfer: { transferredAt: 1, ...move } });
    const set = vi.spyOn(storage, "set");

    const changed = await write({ kind: "mergeLedger", ledger: await loadLedger(storage) });

    expect(changed).toStrictEqual([]);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("createRemoteLedgerWriter", () => {
  const transfer = { transferredAt: 1, ...move };
  const reservation = createReservation({ ...move, memo: "" }, { id: "a", at: 1 });
  const write: LedgerWrite = { kind: "addTransfer", transfer };
  const stopped = new Error("Could not establish connection. Receiving end does not exist.");
  const markDone: LedgerWrite = { kind: "markReservations", ids: ["a"], state: "done" };

  /** 書いた後、答える前にbackgroundが止まる。送り直されるまでに、別の画面がmeanwhileを書く */
  async function resendAfter(
    before: LedgerWrite[],
    lost: LedgerWrite,
    meanwhile: LedgerWrite[],
  ): Promise<LedgerData> {
    const storage = slowStorage();
    const direct = createLedgerWriter(storage, now);
    await Promise.all(before.map((each) => direct(each)));
    const send = vi
      .fn<(message: unknown) => Promise<unknown>>()
      .mockImplementationOnce(async (message) => {
        await answerLedgerWrites(direct)(message);
        await Promise.all(meanwhile.map((each) => direct(each)));
        throw stopped;
      })
      // 止まったbackgroundは覚えていたことを失う。送り直しは、新しく起動したものが受ける
      .mockImplementationOnce((message) =>
        Promise.resolve(answerLedgerWrites(createLedgerWriter(storage, now))(message)),
      );
    await createRemoteLedgerWriter(send)(lost);
    expect(send).toHaveBeenCalledTimes(2);
    return loadLedger(storage);
  }

  it.each<LedgerWrite>([
    { kind: "addTransfer", transfer },
    { kind: "addReservation", reservation },
    { kind: "addSnapshot", snapshot: { takenAt: 1, updatedAt: "", accounts } },
  ])("答えが失われて送り直しても、記録は増えない: $kind", async (added) => {
    const { transfers, reservations, snapshots } = await resendAfter([], added, []);

    expect([...transfers, ...reservations, ...snapshots]).toHaveLength(1);
  });

  it("答えが失われて送り直しても、間に書かれた新しい残高が最新のまま", async () => {
    const newer = { takenAt: 2, updatedAt: "", accounts: [{ ...wallet, balance: 200 }] };

    const { snapshots } = await resendAfter(
      [],
      { kind: "addSnapshot", snapshot: { takenAt: 1, updatedAt: "", accounts } },
      [{ kind: "addSnapshot", snapshot: newer }],
    );

    expect(snapshots.map(({ takenAt }) => takenAt)).toStrictEqual([1, 2]);
  });

  it("答えが失われて送り直しても、間に取り消された振替は戻らない", async () => {
    const { transfers } = await resendAfter([], write, [{ kind: "deleteTransfer", transfer }]);

    expect(transfers).toStrictEqual([]);
  });

  it("答えが失われて送り直しても、間に書き直されたコメントは戻らない", async () => {
    const { comments } = await resendAfter([], { kind: "setComment", key: "k", text: "前" }, [
      { kind: "setComment", key: "k", text: "後" },
    ]);

    expect(comments).toStrictEqual({ k: { text: "後", updatedAt: 9 } });
  });

  it.each([
    ["済みを未実行に戻した後", { ...reservation, state: "done" as const }],
    ["もともと未実行だった", reservation],
  ])("答えが失われて送り直しても、間に済みにした予約は戻らない: %s", async (_case, stored) => {
    const { reservations } = await resendAfter(
      [{ kind: "addReservation", reservation: stored }],
      { kind: "markReservations", ids: ["a"], state: "pending" },
      [markDone],
    );

    expect(reservations.map(({ state }) => state)).toStrictEqual(["done"]);
  });

  it("届く前に止まっていたら、送り直して記録する", async () => {
    const storage = slowStorage();
    // 時計の進んだ端末から同期された予約。変えた時刻では、新しい変更かどうかを見分けられない
    const ahead = { ...reservation, updatedAt: 1000 };
    const direct = createLedgerWriter(storage, now);
    await direct({ kind: "addReservation", reservation: ahead });
    const send = vi
      .fn<(message: unknown) => Promise<unknown>>((message) =>
        Promise.resolve(answerLedgerWrites(direct)(message)),
      )
      .mockRejectedValueOnce(stopped);

    const changed = await createRemoteLedgerWriter(send)(markDone);

    const { reservations } = await loadLedger(storage);
    expect(changed).toStrictEqual(["reservations"]);
    expect(reservations.map(({ state }) => state)).toStrictEqual(["done"]);
  });

  it("答えが失われても、送り直しで同じ答えを受け取る", async () => {
    const storage = slowStorage();
    const answer = answerLedgerWrites(createLedgerWriter(storage, now));
    const send = vi
      .fn<(message: unknown) => Promise<unknown>>((message) => Promise.resolve(answer(message)))
      .mockImplementationOnce(async (message) => {
        await answer(message);
        throw stopped;
      });

    const changed = await createRemoteLedgerWriter(send)(write);

    expect(changed).toStrictEqual(["transfers"]);
  });

  it("答えが返らないままなら、諦めて失敗を伝える", async () => {
    const send = vi.fn<(message: unknown) => Promise<unknown>>().mockRejectedValue(stopped);

    await expect(createRemoteLedgerWriter(send)(write)).rejects.toThrow("Receiving end");
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("書き込みそのものの失敗は、送り直さずに伝える", async () => {
    const send = vi
      .fn<(message: unknown) => Promise<unknown>>()
      .mockRejectedValue(new Error("容量不足"));

    await expect(createRemoteLedgerWriter(send)(write)).rejects.toThrow("容量不足");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
