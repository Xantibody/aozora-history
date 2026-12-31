import { describe, expect, it } from "vitest";
import type { LedgerData } from "./merge.ts";
import type { LedgerWrite } from "./ledger-write.ts";
import { applyLedgerWrite } from "./ledger-write.ts";
import { createReservation } from "./reservation.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const move = { from: wallet, to: savings, amount: 5000 };
const empty: LedgerData = {
  snapshots: [],
  transfers: [],
  statements: [],
  comments: {},
  deletions: {},
  reservations: [],
};

function applyAll(writes: LedgerWrite[]): LedgerData {
  let ledger = empty;
  for (const write of writes) {
    ledger = applyLedgerWrite(ledger, write, () => 9);
  }
  return ledger;
}

function snapshotAt(takenAt: number, balance: number): LedgerWrite {
  const snapshot = { takenAt, updatedAt: "", accounts: [{ ...wallet, balance }] };
  return { kind: "addSnapshot", snapshot };
}

describe("送り直された書き込み", () => {
  const older = snapshotAt(1, 100);
  const newer = snapshotAt(2, 200);

  it.each([
    ["書いた後に返事だけが失われた", [older, newer, { ...older, resent: true }]],
    ["届いていなかった", [newer, { ...older, resent: true }]],
  ])("間に新しい残高が書かれても、古い残高を最新にしない: %s", (_case, writes) => {
    const { snapshots } = applyAll(writes);

    expect(snapshots.map(({ takenAt }) => takenAt)).toStrictEqual([1, 2]);
  });

  it("間に取り消された振替を、記録し直さない", () => {
    const transfer = { transferredAt: 1, ...move };
    const add: LedgerWrite = { kind: "addTransfer", transfer };

    const { transfers } = applyAll([
      add,
      { kind: "deleteTransfer", transfer },
      { ...add, resent: true },
    ]);

    expect(transfers).toStrictEqual([]);
  });

  it("間に済みにした予約を、未実行に戻さない", () => {
    const reservation = createReservation({ ...move, memo: "" }, { id: "a", at: 1 });
    const add: LedgerWrite = { kind: "addReservation", reservation };

    const { reservations } = applyAll([
      add,
      { kind: "markReservations", ids: ["a"], state: "done" },
      { ...add, resent: true },
    ]);

    expect(reservations.map(({ state }) => state)).toStrictEqual(["done"]);
  });
});
