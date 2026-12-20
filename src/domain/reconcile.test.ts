import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import { describe, expect, it } from "vitest";
import type { LedgerReading } from "./ledger-reading.ts";
import type { LogEntry } from "./log.ts";
import type { StatementEntry } from "./statement.ts";
import { readLedger } from "./ledger-reading.ts";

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

/** 読む時刻。前日以前の明細は、ダッシュボードと同じく起算日の終わりに置かれる */
const NOW = december(31, 12, 0);

/** 振替で説明の付かなかった増減。区間の古い順、同じ区間では口座の順 */
function unexplained(reading: LedgerReading): number[] {
  return reading.changes.map((change) => change.externalDelta).filter((delta) => delta !== 0);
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

type StatementLine = Extract<LogEntry, { kind: "statement" }>;

/** ログに並んだ代表口座の明細を「口座:金額」で */
function statementsIn(log: LogEntry[]): string[] {
  return log
    .filter((entry): entry is StatementLine => entry.kind === "statement")
    .map(({ account, statement }) => `${account?.accountId}:${statement.amount}`);
}

/** 12/14 にお財布から10,000円出ていき、12/15 に積立へ10,000円入った台帳 */
const crossing = [
  snapshot(december(12, 9, 0), { "1": 30_000, "2": 50_000 }),
  snapshot(december(16, 9, 0), { "1": 20_000, "2": 60_000 }),
];

describe("振替の拾い直し", () => {
  it("記録がなくても、打ち消し合う増減は口座間の振替として拾い直す", () => {
    // 定額自動振替: お財布 → 支払い箱 に 80,000円。拡張は操作を検知していない
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(200, { "1": 420_000, "3": 90_000 }),
    ];

    const result = readLedger({ snapshots, transfers: [] }, NOW);

    expect(result.detected).toStrictEqual([
      { transferredAt: 200, from: WALLET, to: PAYMENTS, amount: 80_000 },
    ]);
    expect(unexplained(result)).toStrictEqual([]);
  });

  it("拾い直した振替は記録済みの振替と1本にまとめ、時刻順に並べる", () => {
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(300, { "1": 420_000, "3": 90_000 }),
    ];
    const recorded = transfer(50, 1000);

    const result = readLedger({ snapshots, transfers: [recorded] }, NOW);

    expect(result.transfers.map((tr) => tr.transferredAt)).toStrictEqual([50, 300]);
  });

  it("記録済みの振替で説明できる増減は拾い直さない(二重計上しない)", () => {
    const snapshots = [
      snapshot(100, { "1": 500_000, "3": 10_000 }),
      snapshot(300, { "1": 495_000, "3": 15_000 }),
    ];

    const result = readLedger({ snapshots, transfers: [transfer(200, 5000)] }, NOW);

    expect(result.detected).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([]);
  });

  it("打ち消し合わない増減は外部入出金として残す", () => {
    // 給与の入金。相手になる口座がないので振替にはできない
    const snapshots = [snapshot(100, { "1": 500_000 }), snapshot(200, { "1": 800_000 })];

    const result = readLedger({ snapshots, transfers: [] }, NOW);

    expect(result.detected).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([300_000]);
  });

  it("同じ金額の候補が複数あるときは推測せず差額のまま残す", () => {
    // −5,000 が2口座。どちらが +5,000 の相手か決められない
    const snapshots = [
      snapshot(100, { "1": 10_000, "2": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "2": 5000, "3": 15_000 }),
    ];

    const result = readLedger({ snapshots, transfers: [] }, NOW);

    expect(result.detected).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([-5000, -5000, 5000]);
  });

  it("定額自動振替の設定に合う組が1つだけなら、候補が複数でも組める", () => {
    // −5,000 が2口座。設定が「積立 → 支払い箱 5,000円」なので、お財布の分ではないと分かる
    const snapshots = [
      snapshot(100, { "1": 10_000, "2": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "2": 5000, "3": 15_000 }),
    ];
    const setting = { id: "9001", from: SAVINGS, to: PAYMENTS, amount: 5000 };

    const result = readLedger({ snapshots, transfers: [], autoTransfers: [setting] }, NOW);

    expect(result.detected).toStrictEqual([
      { transferredAt: 200, from: SAVINGS, to: PAYMENTS, amount: 5000 },
    ]);
    expect(unexplained(result)).toStrictEqual([-5000]);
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

    const result = readLedger({ snapshots, transfers: [], autoTransfers: settings }, NOW);

    expect(result.detected).toStrictEqual([]);
  });

  it("区間をまたぐ増減は突き合わせない(別の機会に起きた入出金のため)", () => {
    const snapshots = [
      snapshot(100, { "1": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 5000, "3": 10_000 }),
      snapshot(300, { "1": 5000, "3": 15_000 }),
    ];

    const result = readLedger({ snapshots, transfers: [] }, NOW);

    expect(result.detected).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([-5000, 5000]);
  });

  it("金額が同じでも増減の向きが同じならペアにしない", () => {
    const snapshots = [
      snapshot(100, { "1": 10_000, "3": 10_000 }),
      snapshot(200, { "1": 15_000, "3": 15_000 }),
    ];

    const result = readLedger({ snapshots, transfers: [] }, NOW);

    expect(result.detected).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([5000, 5000]);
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

    const { log } = readLedger({ snapshots, transfers: [recorded], statements }, NOW);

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

    const result = readLedger({ snapshots, transfers: [afternoon], statements }, NOW);

    expect(result.transfers).toStrictEqual([
      { transferredAt: december(14, 12, 0), from: WALLET, to: PAYMENTS, amount: 1000 },
      afternoon,
    ]);
    expect(unexplained(result)).toStrictEqual([]);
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

    const result = readLedger({ snapshots, transfers: [], statements }, NOW);

    expect(result.transfers).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([-1000, 1000, 1000, -1000]);
  });

  it("代表口座の明細だけでは、同じ区間で同じ額が出入りした差額の組み直しを止めない", () => {
    // 代表口座の明細は口座ごとの内訳を表さない。お財布で出金と入金が10,000円ずつあり、
    // 別に積立へ10,000円振り替えたのかもしれず、明細だけではどちらとも言い切れない
    const statements = primaryLines([
      ["2026-12-14", -10_000, 70_000, "ATM"],
      ["2026-12-15", 10_000, 80_000, "振込 サンプル"],
    ]);

    const { log } = readLedger({ snapshots: crossing, transfers: [], statements }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:10000"]);
  });

  it("同じ区間で同じ額が出入りしても、口座別明細に外との出入りとして載っていれば振替に組まない", () => {
    // 口座別明細は口座間の振替を「振替 <相手の口座名>」として載せる。
    // どちらの明細もそうではないので、外との出入りが同じ額で重なっただけ。
    // どちらの口座も、区間の前からの明細を取り込めている
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-10", 30_000, 30_000, "振込 サンプル"],
        ["2026-12-14", -10_000, 20_000, "ATM"],
      ]),
      ...accountLines(SAVINGS.id, [
        ["2026-12-10", 50_000, 50_000, "振込 サンプル"],
        ["2026-12-15", 10_000, 60_000, "振込 サンプル"],
      ]),
    ];

    const result = readLedger({ snapshots: crossing, transfers: [], statements }, NOW);

    expect(transfersIn(result.log)).toStrictEqual([]);
    expect(unexplained(result)).toStrictEqual([-10_000, 10_000]);
  });

  it("どの口座の入金か決まらない代表口座の明細は、振替の組み直しから口座を外さない", () => {
    // 定額自動振替でお財布から積立へ100円移り、同じ区間に支払い箱へ100円の振込が入った。
    // 代表口座の明細の入金100円だけでは、積立と支払い箱のどちらの入金か決められない
    const snapshots = [
      snapshot(december(12, 9, 0), { "1": 1000, "2": 1000, "3": 1000 }),
      snapshot(december(16, 9, 0), { "1": 900, "2": 1100, "3": 1100 }),
    ];
    const statements = primaryLines([["2026-12-14", 100, 3100, "振込 サンプル"]]);
    const autoTransfers = [{ id: "9001", from: WALLET, to: SAVINGS, amount: 100 }];

    const { log } = readLedger({ snapshots, transfers: [], statements, autoTransfers }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
    expect(statementsIn(log)).toStrictEqual(["3:100"]);
  });

  it("口座は分かっても区間が決まらない代表口座の明細では、振替の組み直しから口座を外さない", () => {
    // 同じ日にお財布から積立へ100円振り替え、100円の振込が入り、100円下ろした。
    // お財布の残高が900円と1,000円を行き来したので、どの明細がどの残高記録の前かは
    // 残高から決まらない。口座別明細を取り込めたのはお財布だけ
    const snapshots = [
      snapshot(december(13, 21, 0), { "1": 1000, "2": 1000 }),
      snapshot(december(14, 10, 0), { "1": 900, "2": 1100 }),
      snapshot(december(14, 12, 0), { "1": 1000, "2": 1100 }),
      snapshot(december(14, 14, 0), { "1": 900, "2": 1100 }),
    ];
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-14", -100, 900, "振替 02: 積立"],
        ["2026-12-14", 100, 1000, "振込 サンプル"],
        ["2026-12-14", -100, 900, "ATM"],
      ]),
      ...primaryLines([
        ["2026-12-14", 100, 2100, "振込 サンプル"],
        ["2026-12-14", -100, 2000, "ATM"],
      ]),
    ];

    const { log } = readLedger({ snapshots, transfers: [], statements }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
    expect(log.filter((entry) => entry.kind === "external")).toStrictEqual([]);
  });

  it("区間が決まらない口座別明細の合計がたまたま合っても、振替の組み直しから口座を外さない", () => {
    // 同じ日にお財布から積立へ100円振り替え、そのあと出金・入金・出金が100円ずつ続いた。
    // お財布の残高が行き来したので、どの明細がどの残高記録の前かは残高から決まらない。
    // 振替以外の明細の合計(-100円)が、最初の区間の差額と同じ額になる
    const snapshots = [
      snapshot(december(13, 21, 0), { "1": 1000, "2": 1000 }),
      snapshot(december(14, 10, 0), { "1": 900, "2": 1100 }),
      snapshot(december(14, 12, 0), { "1": 800, "2": 1100 }),
      snapshot(december(14, 14, 0), { "1": 900, "2": 1100 }),
      snapshot(december(14, 16, 0), { "1": 800, "2": 1100 }),
    ];
    const statements = accountLines(WALLET.id, [
      ["2026-12-14", -100, 900, "振替 02: 積立"],
      ["2026-12-14", -100, 800, "ATM"],
      ["2026-12-14", 100, 900, "振込 サンプル"],
      ["2026-12-14", -100, 800, "ATM"],
    ]);

    const { log } = readLedger({ snapshots, transfers: [], statements }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
  });

  it("同じ日・同じ額の振替の口座別明細は、代表口座の明細の口座の手掛かりにしない", () => {
    // 定額自動振替でお財布から積立へ100円移り、同じ日に支払い箱へ100円の振込が入った。
    // 口座別明細を取り込めたのは積立だけで、載っているのは振替の入金
    const snapshots = [
      snapshot(december(12, 9, 0), { "1": 1000, "2": 1000, "3": 1000 }),
      snapshot(december(16, 9, 0), { "1": 900, "2": 1100, "3": 1100 }),
    ];
    const statements = [
      ...accountLines(SAVINGS.id, [["2026-12-14", 100, 1100, "振替 01: お財布"]]),
      ...primaryLines([["2026-12-14", 100, 3100, "振込 サンプル"]]),
    ];
    const autoTransfers = [{ id: "9001", from: WALLET, to: SAVINGS, amount: 100 }];

    const { log } = readLedger({ snapshots, transfers: [], statements, autoTransfers }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
    expect(statementsIn(log)).toStrictEqual(["3:100"]);
  });

  it("口座別明細のある口座は、代表口座の明細の一部だけで差額の説明が付いたことにしない", () => {
    // お財布は12/13に100円下ろし、12/14に100円の振込が入り、12/15に積立へ100円振り替えた。
    // 外との出入りは打ち消し合い、お財布の差額 -100円は振替の分。積立の口座別明細は無い
    const statements = [
      ...accountLines(WALLET.id, [
        ["2026-12-13", -100, 900, "ATM"],
        ["2026-12-14", 100, 1000, "振込 サンプル"],
        ["2026-12-15", -100, 900, "振替 02: 積立"],
      ]),
      ...primaryLines([
        ["2026-12-13", -100, 1900, "ATM"],
        ["2026-12-14", 100, 2000, "振込 サンプル"],
      ]),
    ];
    const snapshots = [
      snapshot(december(12, 9, 0), { "1": 1000, "2": 1000 }),
      snapshot(december(16, 9, 0), { "1": 900, "2": 1100 }),
    ];

    const { log } = readLedger({ snapshots, transfers: [], statements }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
    expect(log.filter((entry) => entry.kind === "external")).toStrictEqual([]);
  });

  it("区間の途中からしか取り込めていない口座別明細の合計は、差額の内訳にしない", () => {
    // お財布は積立へ100円振り替え、100円の振込を受け、50円ずつ2回下ろした。
    // 銀行は直近の明細しか返さず、取り込めたのは最後の出金2件だけ。
    // 2件の合計(-100円)はお財布の差額と同じ額になる
    const statements = accountLines(WALLET.id, [
      ["2026-12-15", -50, 950, "ATM"],
      ["2026-12-15", -50, 900, "ATM"],
    ]);
    const snapshots = [
      snapshot(december(12, 9, 0), { "1": 1000, "2": 1000 }),
      snapshot(december(16, 9, 0), { "1": 900, "2": 1100 }),
    ];

    const { log } = readLedger({ snapshots, transfers: [], statements }, NOW);

    expect(transfersIn(log)).toStrictEqual(["1→2:100"]);
  });
});
