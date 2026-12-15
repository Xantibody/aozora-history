import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import { describe, expect, it } from "vitest";
import type { LogEntry } from "./log.ts";
import type { StatementEntry } from "./statement.ts";
import { logEntries } from "./log.ts";
import { reconcile } from "./reconcile.ts";

const WALLET = { id: "1", name: "01: お財布" };
const SAVINGS = { id: "2", name: "02: 積立" };
const PAYMENTS = { id: "3", name: "03: 支払い箱" };
const TRAVEL = { id: "4", name: "04: 旅行" };

function snapshot(takenAt: number, balances: Record<string, number>): BalanceSnapshot {
  const named: Record<string, string> = {
    [WALLET.id]: WALLET.name,
    [SAVINGS.id]: SAVINGS.name,
    [PAYMENTS.id]: PAYMENTS.name,
    [TRAVEL.id]: TRAVEL.name,
  };
  return {
    takenAt,
    updatedAt: null,
    accounts: Object.entries(balances).map(([id, balance]) => ({
      id,
      name: named[id],
      balance,
    })),
  };
}

function transfer(transferredAt: number, amount: number): TransferRecord {
  return { transferredAt, from: WALLET, to: PAYMENTS, amount };
}

const december = (day: number, hour: number, minute: number): number =>
  new Date(2026, 11, day, hour, minute).getTime();

/** 前日以前の明細をその日の終わりに置く。ダッシュボードが渡しているものと同じ役 */
function endOfDay(valueDate: string): number {
  const [year, month, day] = valueDate.split("-").map(Number);
  return new Date(year, month - 1, day + 1).getTime() - 1;
}

/** 起算日・金額・取引後の残高・摘要 */
type Row = [valueDate: string, amount: number, balance: number, remark: string];

/** 代表口座の明細。明細番号は並べた順に振る */
function primaryLines(rows: Row[]): StatementEntry[] {
  return rows.map(([valueDate, amount, balance, remark], index) => ({
    entryNumber: String(index + 1),
    valueDate,
    amount,
    balance,
    remark,
  }));
}

function accountLines(accountId: string, rows: Row[]): StatementEntry[] {
  return primaryLines(rows).map((line) => Object.assign(line, { accountId }));
}

type TransferLine = Extract<LogEntry, { kind: "transfer" }>;

/** ログに並んだ振替を「出金口座→入金口座:金額」で */
function transfersIn(log: LogEntry[]): string[] {
  return log
    .filter((entry): entry is TransferLine => entry.kind === "transfer")
    .map(({ transfer: tr }) => `${tr.from.id}→${tr.to.id}:${tr.amount}`);
}

describe("reconcile", () => {
  it("記録がなくても、打ち消し合う増減は口座間の振替として拾い直す", () => {
    // 定額自動振替: お財布 → 支払い箱 に 80,000円。拡張は操作を検知していない
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(200, { "1": 420_000, "3": 90_000 }),
    ];

    const result = reconcile({ snapshots, transfers: [] });

    expect(result.detected).toStrictEqual([
      { transferredAt: 200, from: WALLET, to: PAYMENTS, amount: 80_000 },
    ]);
    expect(result.changes).toStrictEqual([]);
  });

  it("拾い直した振替は記録済みの振替と1本にまとめ、時刻順に並べる", () => {
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(300, { "1": 420_000, "3": 90_000 }),
    ];
    const recorded = transfer(50, 1000);

    const result = reconcile({ snapshots, transfers: [recorded] });

    expect(result.transfers.map((tr) => tr.transferredAt)).toStrictEqual([50, 300]);
  });

  it("記録済みの振替で説明できる増減は拾い直さない(二重計上しない)", () => {
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(300, { "1": 495_000, "3": 15_000 }),
    ];

    const result = reconcile({ snapshots, transfers: [transfer(200, 5000)] });

    expect(result.detected).toStrictEqual([]);
    expect(result.changes.map((ch) => ch.externalDelta)).toStrictEqual([0, 0]);
  });

  it("打ち消し合わない増減は外部入出金として残す", () => {
    // 給与の入金。相手になる口座がないので振替にはできない
    const snapshots = [snapshot(100, { "1": 500_000 }), snapshot(200, { "1": 800_000 })];

    const result = reconcile({ snapshots, transfers: [] });

    expect(result.detected).toStrictEqual([]);
    expect(result.changes.map((ch) => ch.externalDelta)).toStrictEqual([300_000]);
  });

  it("同じ金額の候補が複数あるときは推測せず差額のまま残す", () => {
    // −5,000 が2口座。どちらが +5,000 の相手か決められない
    const snapshots = [
      snapshot(100, { "1": 10_000, "2": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "2": 5000, "3": 15_000 }),
    ];

    const result = reconcile({ snapshots, transfers: [] });

    expect(result.detected).toStrictEqual([]);
    expect(result.changes).toHaveLength(3);
  });

  it("定額自動振替の設定に合う組が1つだけなら、候補が複数でも組める", () => {
    // −5,000 が2口座。設定が「積立 → 支払い箱 5,000円」なので、お財布の分ではないと分かる
    const snapshots = [
      snapshot(100, { "1": 10_000, "2": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "2": 5000, "3": 15_000 }),
    ];
    const setting = { id: "9001", from: SAVINGS, to: PAYMENTS, amount: 5000 };

    const result = reconcile({ snapshots, transfers: [], autoTransfers: [setting] });

    expect(result.detected).toStrictEqual([
      { transferredAt: 200, from: SAVINGS, to: PAYMENTS, amount: 5000 },
    ]);
    expect(result.changes.map((ch) => ch.externalDelta)).toStrictEqual([-5000]);
  });

  it("設定に合う組が複数あるときは、やはり推測しない", () => {
    const snapshots = [
      snapshot(100, { "1": 10_000, "2": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "2": 5000, "3": 15_000 }),
    ];
    const settings = [
      { id: "9001", from: SAVINGS, to: PAYMENTS, amount: 5000 },
      { id: "9002", from: WALLET, to: PAYMENTS, amount: 5000 },
    ];

    const result = reconcile({ snapshots, transfers: [], autoTransfers: settings });

    expect(result.detected).toStrictEqual([]);
  });

  it("区間をまたぐ増減は突き合わせない(別の機会に起きた入出金のため)", () => {
    const snapshots = [
      snapshot(100, { "1": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "3": 10_000 }),
      snapshot(300, { "1": 5000, "3": 15_000 }),
    ];

    const result = reconcile({ snapshots, transfers: [] });

    expect(result.detected).toStrictEqual([]);
    expect(result.changes.map((ch) => ch.externalDelta)).toStrictEqual([-5000, 5000]);
  });

  it("金額が同じでも増減の向きが同じならペアにしない", () => {
    const snapshots = [
      snapshot(100, { "1": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 15_000, "3": 15_000 }),
    ];

    const result = reconcile({ snapshots, transfers: [] });

    expect(result.detected).toStrictEqual([]);
    expect(result.changes).toHaveLength(2);
  });

  it("振替ページを通らなかった振替を口座別明細から拾い直し、外部への出金を二重に出さない", () => {
    // 12/13 にATMと振込で30,000円出し、12/15 にスマホアプリから支払い箱へ5,000円振り替えた。
    // 拡張が記録できたのは積立からの30,000円の振替だけ
    const snapshots = [
      snapshot(december(12, 18, 0), { "1": 50_000, "2": 100_000, "3": 200_000 }),
      snapshot(december(15, 14, 0), { "1": 45_000, "2": 70_000, "3": 205_000 }),
    ];
    const recorded = {
      transferredAt: december(13, 12, 0),
      from: SAVINGS,
      to: WALLET,
      amount: 30_000,
    };
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-13", -20_000, 30_000, "ATM"],
        ["2026-12-13", 30_000, 60_000, "振替 02: 積立"],
        ["2026-12-13", -10_000, 50_000, "振込 サンプル"],
        ["2026-12-15", -5000, 45_000, "振替 03: 支払い箱"],
      ]),
      ...accountLines(SAVINGS.id, [["2026-12-13", -30_000, 70_000, "振替 01: お財布"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-15", 5000, 205_000, "振替 01: お財布"]]),
      ...primaryLines([
        ["2026-12-13", -20_000, 330_000, "ATM"],
        ["2026-12-13", -10_000, 320_000, "振込 サンプル"],
      ]),
    ];

    const ledger = reconcile({ snapshots, transfers: [recorded], statements });
    const log = logEntries({
      snapshots,
      transfers: ledger.transfers,
      statements,
      placeAt: endOfDay,
    });

    expect(log.filter((entry) => entry.kind === "external")).toStrictEqual([]);
    expect(transfersIn(log)).toStrictEqual(["1→3:5000", "2→1:30000"]);
  });

  it("同じ日・同じ額の振替が残高記録をはさんで2回あり片方だけ記録できていても、区間ごとに1回ずつ数える", () => {
    // 午前と午後にお財布から支払い箱へ1,000円ずつ振り替え、拡張が記録できたのは午後の分だけ
    const snapshots = [
      snapshot(december(13, 21, 0), { "1": 30_000, "3": 10_000 }),
      snapshot(december(14, 12, 0), { "1": 29_000, "3": 11_000 }),
      snapshot(december(14, 21, 0), { "1": 28_000, "3": 12_000 }),
    ];
    const afternoon = {
      transferredAt: december(14, 15, 0),
      from: WALLET,
      to: PAYMENTS,
      amount: 1000,
    };
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-14", -1000, 29_000, "振替 03: 支払い箱"],
        ["2026-12-14", -1000, 28_000, "振替 03: 支払い箱"],
      ]),
      ...accountLines(PAYMENTS.id, [
        ["2026-12-14", 1000, 11_000, "振替 01: お財布"],
        ["2026-12-14", 1000, 12_000, "振替 01: お財布"],
      ]),
    ];

    const result = reconcile({ snapshots, transfers: [afternoon], statements });

    expect(result.transfers).toStrictEqual([
      { transferredAt: december(14, 12, 0), from: WALLET, to: PAYMENTS, amount: 1000 },
      afternoon,
    ]);
    expect(result.changes.map((change) => change.externalDelta)).toStrictEqual([0, 0, 0, 0]);
  });

  it("摘要の口座名と食い違う出金と入金は振替として組まず、差額のまま残す", () => {
    // 同じ日にお財布から積立へ、旅行から支払い箱へ1,000円ずつ振り替えた。
    // 明細を取り込めたのはお財布と支払い箱だけ
    const snapshots = [
      snapshot(december(12, 9, 0), { "1": 30_000, "2": 50_000, "3": 10_000, "4": 20_000 }),
      snapshot(december(16, 9, 0), { "1": 29_000, "2": 51_000, "3": 11_000, "4": 19_000 }),
    ];
    const statements = [
      ...accountLines(WALLET.id, [["2026-12-14", -1000, 29_000, "振替 02: 積立"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 1000, 11_000, "振替 04: 旅行"]]),
    ];

    const result = reconcile({ snapshots, transfers: [], statements });

    expect(result.transfers).toStrictEqual([]);
    expect(result.changes.map((change) => change.externalDelta)).toStrictEqual([
      -1000, 1000, 1000, -1000,
    ]);
  });
});
