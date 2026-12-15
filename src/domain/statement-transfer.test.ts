import { describe, expect, it } from "vitest";
import type { BalanceSnapshot } from "./ledger.ts";
import type { StatementEntry } from "./statement.ts";
import { unrecordedTransfers } from "./statement-transfer.ts";

const WALLET = { id: "1", name: "01: お財布" };
const SAVINGS = { id: "2", name: "02: 積立" };
const PAYMENTS = { id: "3", name: "03: 支払い箱" };
const TRAVEL = { id: "4", name: "04: 旅行" };

const december = (day: number, hour: number, minute: number): number =>
  new Date(2026, 11, day, hour, minute).getTime();

/** 12月のその日の最後の1ミリ秒 */
const endOfDecember = (day: number): number => new Date(2026, 11, day + 1).getTime() - 1;

function snapshot(takenAt: number, wallet: number, payments: number): BalanceSnapshot {
  return {
    takenAt,
    updatedAt: null,
    accounts: [
      { ...WALLET, balance: wallet },
      { ...PAYMENTS, balance: payments },
    ],
  };
}

/** お財布と支払い箱のほかの口座も持つ残高記録 */
function balancesAt(takenAt: number, balances: [typeof WALLET, number][]): BalanceSnapshot {
  return {
    takenAt,
    updatedAt: null,
    accounts: balances.map(([account, balance]) => ({
      id: account.id,
      name: account.name,
      balance,
    })),
  };
}

/** 起算日・金額・取引後の残高・摘要 */
type Row = [valueDate: string, amount: number, balance: number, remark: string];

/** ひとつのつかいわけ口座の明細。明細番号は並べた順に振る */
function accountLines(accountId: string, rows: Row[]): StatementEntry[] {
  return rows.map(([valueDate, amount, balance, remark], index) => ({
    entryNumber: String(index + 1),
    valueDate,
    amount,
    balance,
    remark,
    accountId,
  }));
}

describe("unrecordedTransfers", () => {
  it("口座別明細の出金と入金の組を、記録にない振替として返す", () => {
    const snapshots = [
      snapshot(december(12, 9, 0), 30_000, 10_000),
      snapshot(december(16, 9, 0), 27_000, 13_000),
    ];
    const statements = [
      ...accountLines(WALLET.id, [["2026-12-14", -3000, 27_000, "振替 03: 支払い箱"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 3000, 13_000, "振替 01: お財布"]]),
    ];

    expect(unrecordedTransfers(snapshots, [], statements)).toStrictEqual([
      { transferredAt: endOfDecember(14), from: WALLET, to: PAYMENTS, amount: 3000 },
    ]);
  });

  it("残高記録と同じ日の振替は、記録の残高から記録の前か後かを見分ける", () => {
    // 12/14 の朝に残高を記録し、その日のうちに振り替えた。朝の記録には振替前の残高が残っている
    const snapshots = [
      snapshot(december(10, 9, 0), 31_000, 10_000),
      snapshot(december(14, 9, 0), 30_000, 10_000),
      snapshot(december(16, 9, 0), 27_000, 13_000),
    ];
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-12", -1000, 30_000, "ATM"],
        ["2026-12-14", -3000, 27_000, "振替 03: 支払い箱"],
      ]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 3000, 13_000, "振替 01: お財布"]]),
    ];

    expect(unrecordedTransfers(snapshots, [], statements)).toStrictEqual([
      { transferredAt: endOfDecember(14), from: WALLET, to: PAYMENTS, amount: 3000 },
    ]);
  });

  it("出金側の口座で記録の前か後かを見分けられなければ、入金側の口座で見分ける", () => {
    // 振り替えて、取り消して、振り替え直した。お財布の残高は同じ値を2度通るので
    // お財布の明細からは決まらないが、支払い箱はその後の引落で残高が一意になる
    const recorded = {
      transferredAt: december(14, 10, 0),
      from: WALLET,
      to: PAYMENTS,
      amount: 2000,
    };
    const snapshots = [
      snapshot(december(12, 9, 0), 30_000, 10_000),
      snapshot(december(14, 12, 0), 28_000, 7000),
    ];
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-14", -2000, 28_000, "振替 03: 支払い箱"],
        ["2026-12-14", 2000, 30_000, "振替 03: 支払い箱"],
        ["2026-12-14", -2000, 28_000, "振替 03: 支払い箱"],
      ]),
      ...accountLines(PAYMENTS.id, [
        ["2026-12-14", 2000, 12_000, "振替 01: お財布"],
        ["2026-12-14", -2000, 10_000, "振替 01: お財布"],
        ["2026-12-14", 2000, 12_000, "振替 01: お財布"],
        ["2026-12-14", -5000, 7000, "カード代金"],
      ]),
    ];

    expect(unrecordedTransfers(snapshots, [recorded], statements)).toStrictEqual([
      { transferredAt: december(14, 12, 0), from: WALLET, to: PAYMENTS, amount: 2000 },
      { transferredAt: december(14, 12, 0), from: PAYMENTS, to: WALLET, amount: 2000 },
    ]);
  });

  it("振替ページで記録できた振替と同じ組は返さない(二重に数えない)", () => {
    const snapshots = [
      snapshot(december(12, 9, 0), 30_000, 10_000),
      snapshot(december(16, 9, 0), 27_000, 13_000),
    ];
    const recorded = {
      transferredAt: december(14, 20, 0),
      from: WALLET,
      to: PAYMENTS,
      amount: 3000,
    };
    const statements = [
      ...accountLines(WALLET.id, [["2026-12-14", -3000, 27_000, "振替 03: 支払い箱"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 3000, 13_000, "振替 01: お財布"]]),
    ];

    expect(unrecordedTransfers(snapshots, [recorded], statements)).toStrictEqual([]);
  });

  it("同じ日・同じ金額が別々の口座に入っていても、摘要の口座名で相手を見分ける", () => {
    const snapshots = [
      balancesAt(december(12, 9, 0), [
        [WALLET, 30_000],
        [SAVINGS, 50_000],
        [PAYMENTS, 10_000],
      ]),
      balancesAt(december(16, 9, 0), [
        [WALLET, 28_000],
        [SAVINGS, 51_000],
        [PAYMENTS, 11_000],
      ]),
    ];
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-14", -1000, 29_000, "振替 02: 積立"],
        ["2026-12-14", -1000, 28_000, "振替 03: 支払い箱"],
      ]),
      ...accountLines(SAVINGS.id, [["2026-12-14", 1000, 51_000, "振替 01: お財布"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 1000, 11_000, "振替 01: お財布"]]),
    ];

    expect(unrecordedTransfers(snapshots, [], statements)).toStrictEqual([
      { transferredAt: endOfDecember(14), from: WALLET, to: SAVINGS, amount: 1000 },
      { transferredAt: endOfDecember(14), from: WALLET, to: PAYMENTS, amount: 1000 },
    ]);
  });

  it("摘要の口座名と食い違う入金とは組まない", () => {
    // お財布から積立へ、旅行から支払い箱へ同じ日に1,000円ずつ。明細があるのはお財布と支払い箱だけ
    const snapshots = [
      balancesAt(december(12, 9, 0), [
        [WALLET, 30_000],
        [SAVINGS, 50_000],
        [PAYMENTS, 10_000],
        [TRAVEL, 20_000],
      ]),
      balancesAt(december(16, 9, 0), [
        [WALLET, 29_000],
        [SAVINGS, 51_000],
        [PAYMENTS, 11_000],
        [TRAVEL, 19_000],
      ]),
    ];
    const statements = [
      ...accountLines(WALLET.id, [["2026-12-14", -1000, 29_000, "振替 02: 積立"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 1000, 11_000, "振替 04: 旅行"]]),
    ];

    expect(unrecordedTransfers(snapshots, [], statements)).toStrictEqual([]);
  });

  it("最後の残高記録より後の振替は、まだどの区間にも置かない", () => {
    const snapshots = [
      snapshot(december(10, 9, 0), 30_000, 10_000),
      snapshot(december(12, 9, 0), 30_000, 10_000),
    ];
    const statements = [
      ...accountLines(WALLET.id, [["2026-12-14", -3000, 27_000, "振替 03: 支払い箱"]]),
      ...accountLines(PAYMENTS.id, [["2026-12-14", 3000, 13_000, "振替 01: お財布"]]),
    ];

    expect(unrecordedTransfers(snapshots, [], statements)).toStrictEqual([]);
  });

  it("振替の記録は、同じ区間にある明細の組とだけ突き合わせる", () => {
    // 同じ日・同じ額の振替が昼の残高記録をはさんで2回あり、記録できたのは午後の分だけ
    const snapshots = [
      snapshot(december(13, 21, 0), 30_000, 10_000),
      snapshot(december(14, 12, 0), 29_000, 11_000),
      snapshot(december(14, 21, 0), 28_000, 12_000),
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

    expect(unrecordedTransfers(snapshots, [afternoon], statements)).toStrictEqual([
      { transferredAt: december(14, 12, 0), from: WALLET, to: PAYMENTS, amount: 1000 },
    ]);
  });
});
