import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import {
  appendSnapshot,
  balanceSeries,
  destinationTotals,
  detectBalanceChanges,
  flowTotals,
  latestRecordAt,
  latestSnapshot,
  signedAmountFor,
  sortTransfersDesc,
  totalBalancePoints,
  transfersInvolving,
  workspaceSummaries,
} from "./ledger.ts";
import { describe, expect, it } from "vitest";
import type { SubAccount } from "./parser.ts";
import { logEntries } from "./log.ts";

function accounts(...balances: [string, number][]): SubAccount[] {
  return balances.map(([name, balance], index) => ({ id: String(100 + index), name, balance }));
}

function snapshot(takenAt: number, accs: SubAccount[]): BalanceSnapshot {
  return { takenAt, updatedAt: null, accounts: accs };
}

describe("appendSnapshot", () => {
  it("空の履歴に追加する", () => {
    const snap = snapshot(1, accounts(["お財布", 100]));

    expect(appendSnapshot([], snap)).toStrictEqual([snap]);
  });

  it("直前と同じ残高なら追加しない", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["お財布", 100]));

    expect(appendSnapshot([s1], s2)).toStrictEqual([s1]);
  });

  it("残高が変わっていれば追加する", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["お財布", 200]));

    expect(appendSnapshot([s1], s2)).toStrictEqual([s1, s2]);
  });

  it("口座名の変更も追加する", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["生活費", 100]));

    expect(appendSnapshot([s1], s2)).toStrictEqual([s1, s2]);
  });

  it("口座の追加・削除も追加する", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["お財布", 100], ["積立", 0]));

    expect(appendSnapshot([s1], s2)).toStrictEqual([s1, s2]);
  });

  it("直前と違えば過去と同じ残高でも追加する", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["お財布", 200]));
    const s3 = snapshot(3, accounts(["お財布", 100]));

    expect(appendSnapshot([s1, s2], s3)).toStrictEqual([s1, s2, s3]);
  });

  it("元の配列を変更しない", () => {
    const history = [snapshot(1, accounts(["お財布", 100]))];

    appendSnapshot(history, snapshot(2, accounts(["お財布", 200])));

    expect(history).toHaveLength(1);
  });
});

describe("latestSnapshot", () => {
  it("空の履歴はnullを返す", () => {
    expect(latestSnapshot([])).toBeNull();
  });

  it("最後のスナップショットを返す", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, accounts(["お財布", 200]));

    expect(latestSnapshot([s1, s2])).toStrictEqual(s2);
  });
});

describe("balanceSeries", () => {
  it("空の履歴は空の系列を返す", () => {
    expect(balanceSeries([])).toStrictEqual([]);
  });

  it("口座ごとに残高の推移をまとめる", () => {
    const s1 = snapshot(1, accounts(["お財布", 100], ["積立", 50]));
    const s2 = snapshot(2, accounts(["お財布", 80], ["積立", 70]));

    expect(balanceSeries([s1, s2])).toStrictEqual([
      {
        id: "100",
        name: "お財布",
        points: [
          { takenAt: 1, balance: 100 },
          { takenAt: 2, balance: 80 },
        ],
      },
      {
        id: "101",
        name: "積立",
        points: [
          { takenAt: 1, balance: 50 },
          { takenAt: 2, balance: 70 },
        ],
      },
    ]);
  });

  it("途中で現れた口座は現れた時点からの系列になり、最新の名前を使う", () => {
    const s1 = snapshot(1, accounts(["お財布", 100]));
    const s2 = snapshot(2, [
      ...accounts(["お財布", 100]),
      { id: "999", name: "旧名", balance: 10 },
    ]);
    const s3 = snapshot(3, [
      ...accounts(["お財布", 100]),
      { id: "999", name: "新名", balance: 20 },
    ]);

    const seriesList = balanceSeries([s1, s2, s3]);

    expect(seriesList.find((series) => series.id === "999")).toStrictEqual({
      id: "999",
      name: "新名",
      points: [
        { takenAt: 2, balance: 10 },
        { takenAt: 3, balance: 20 },
      ],
    });
  });
});

const transferAt = (at: number): TransferRecord => ({
  transferredAt: at,
  from: { id: "100", name: "お財布" },
  to: { id: "101", name: "積立" },
  amount: 1000,
});

function transfer(record: {
  at: number;
  from: [string, string];
  to: [string, string];
  amount: number;
}): TransferRecord {
  return {
    transferredAt: record.at,
    from: { id: record.from[0], name: record.from[1] },
    to: { id: record.to[0], name: record.to[1] },
    amount: record.amount,
  };
}

describe("transfersInvolving", () => {
  const transfers = [
    transfer({ at: 1, from: ["100", "お財布"], to: ["101", "積立"], amount: 1000 }),
    transfer({ at: 2, from: ["101", "積立"], to: ["100", "お財布"], amount: 2000 }),
    transfer({ at: 3, from: ["100", "お財布"], to: ["102", "支払い箱"], amount: 3000 }),
  ];

  it("nullなら全件返す", () => {
    expect(transfersInvolving(transfers, null)).toStrictEqual(transfers);
  });

  it("出金側でも入金側でも関わる振替を返す", () => {
    expect(
      transfersInvolving(transfers, "101").map((record) => record.transferredAt),
    ).toStrictEqual([1, 2]);
  });

  it("該当がなければ空配列を返す", () => {
    expect(transfersInvolving(transfers, "999")).toStrictEqual([]);
  });
});

describe("signedAmountFor", () => {
  const record = transfer({ at: 1, from: ["100", "お財布"], to: ["101", "積立"], amount: 1000 });

  it("出金は負にする", () => {
    expect(signedAmountFor(record, "100")).toBe(-1000);
  });

  it("入金は正にする", () => {
    expect(signedAmountFor(record, "101")).toBe(1000);
  });
});

describe("flowTotals", () => {
  const transfers = [
    transfer({ at: 1, from: ["100", "お財布"], to: ["101", "積立"], amount: 1000 }),
    transfer({ at: 2, from: ["101", "積立"], to: ["100", "お財布"], amount: 2000 }),
    transfer({ at: 3, from: ["101", "積立"], to: ["102", "支払い箱"], amount: 3000 }),
  ];

  it("口座から見た出金合計と入金合計を返す", () => {
    expect(flowTotals(transfers, "101")).toStrictEqual({ outgoing: 5000, incoming: 1000 });
  });

  it("関わる振替がなければゼロを返す", () => {
    expect(flowTotals(transfers, "999")).toStrictEqual({ outgoing: 0, incoming: 0 });
  });
});

describe("destinationTotals", () => {
  it("空の振替は空の集計を返す", () => {
    expect(destinationTotals([])).toStrictEqual([]);
  });

  it("入金口座ごとに合計する", () => {
    const transfers = [
      transfer({ at: 1, from: ["100", "お財布"], to: ["101", "積立"], amount: 1000 }),
      transfer({ at: 2, from: ["100", "お財布"], to: ["101", "積立"], amount: 500 }),
      transfer({ at: 3, from: ["100", "お財布"], to: ["102", "支払い箱"], amount: 3000 }),
    ];

    expect(destinationTotals(transfers)).toStrictEqual([
      { id: "101", name: "積立", total: 1500 },
      { id: "102", name: "支払い箱", total: 3000 },
    ]);
  });

  it("入金口座の最新の名前を使う", () => {
    const transfers = [
      transfer({ at: 1, from: ["100", "お財布"], to: ["101", "旧名"], amount: 1000 }),
      transfer({ at: 2, from: ["100", "お財布"], to: ["101", "新名"], amount: 500 }),
    ];

    expect(destinationTotals(transfers)).toStrictEqual([{ id: "101", name: "新名", total: 1500 }]);
  });
});

describe("detectBalanceChanges", () => {
  const wallet: SubAccount = { id: "100", name: "お財布", balance: 100_000 };

  it("スナップショットが1件以下なら何も検出しない", () => {
    expect(detectBalanceChanges([], [])).toStrictEqual([]);
    expect(detectBalanceChanges([snapshot(1, [wallet])], [])).toStrictEqual([]);
  });

  it("振替で説明できる増減は外部入出金にしない", () => {
    const s1 = snapshot(10, [wallet, { id: "101", name: "積立", balance: 50_000 }]);
    const s2 = snapshot(20, [
      { ...wallet, balance: 95_000 },
      { id: "101", name: "積立", balance: 55_000 },
    ]);
    const transfers = [
      transfer({ at: 15, from: ["100", "お財布"], to: ["101", "積立"], amount: 5000 }),
    ];

    expect(detectBalanceChanges([s1, s2], transfers)).toStrictEqual([
      {
        accountId: "100",
        accountName: "お財布",
        fromTakenAt: 10,
        toTakenAt: 20,
        delta: -5000,
        transferDelta: -5000,
        externalDelta: 0,
      },
      {
        accountId: "101",
        accountName: "積立",
        fromTakenAt: 10,
        toTakenAt: 20,
        delta: 5000,
        transferDelta: 5000,
        externalDelta: 0,
      },
    ]);
  });

  it("振替の並び順に関わらず、それぞれの区間に振り分ける", () => {
    const wallets = [10, 20, 30].map((balance, index) =>
      snapshot((index + 1) * 10, [{ ...wallet, balance: 100_000 - balance * 1000 }]),
    );
    // わざと新しい方から渡す
    const transfers = [
      transfer({ at: 25, from: ["100", "お財布"], to: ["101", "積立"], amount: 10_000 }),
      transfer({ at: 15, from: ["100", "お財布"], to: ["101", "積立"], amount: 10_000 }),
    ];

    const changes = detectBalanceChanges(wallets, transfers);

    expect(changes.map((change) => [change.toTakenAt, change.transferDelta])).toStrictEqual([
      [20, -10_000],
      [30, -10_000],
    ]);
  });

  it("振替記録のない急な増加は外部入金として検出する", () => {
    const s1 = snapshot(10, [wallet]);
    const s2 = snapshot(20, [{ ...wallet, balance: 380_000 }]);

    expect(detectBalanceChanges([s1, s2], [])).toStrictEqual([
      {
        accountId: "100",
        accountName: "お財布",
        fromTakenAt: 10,
        toTakenAt: 20,
        delta: 280_000,
        transferDelta: 0,
        externalDelta: 280_000,
      },
    ]);
  });

  it("振替と外部出金が混ざった減少を分離する", () => {
    const s1 = snapshot(10, [wallet, { id: "101", name: "積立", balance: 0 }]);
    const s2 = snapshot(20, [
      { ...wallet, balance: 60_000 },
      { id: "101", name: "積立", balance: 10_000 },
    ]);
    const transfers = [
      transfer({ at: 12, from: ["100", "お財布"], to: ["101", "積立"], amount: 10_000 }),
    ];

    const changes = detectBalanceChanges([s1, s2], transfers);

    expect(changes.find((change) => change.accountId === "100")).toStrictEqual({
      accountId: "100",
      accountName: "お財布",
      fromTakenAt: 10,
      toTakenAt: 20,
      delta: -40_000,
      transferDelta: -10_000,
      externalDelta: -30_000,
    });
  });

  it("期間外の振替は集計に含めない", () => {
    const s1 = snapshot(10, [wallet]);
    const s2 = snapshot(20, [{ ...wallet, balance: 90_000 }]);
    const transfers = [
      transfer({ at: 5, from: ["100", "お財布"], to: ["101", "積立"], amount: 999 }),
      transfer({ at: 25, from: ["100", "お財布"], to: ["101", "積立"], amount: 999 }),
      transfer({ at: 15, from: ["100", "お財布"], to: ["101", "積立"], amount: 10_000 }),
    ];

    expect(detectBalanceChanges([s1, s2], transfers)).toStrictEqual([
      {
        accountId: "100",
        accountName: "お財布",
        fromTakenAt: 10,
        toTakenAt: 20,
        delta: -10_000,
        transferDelta: -10_000,
        externalDelta: 0,
      },
    ]);
  });

  it("変化のない口座は含めない", () => {
    const s1 = snapshot(10, [wallet, { id: "101", name: "積立", balance: 50_000 }]);
    const s2 = snapshot(20, [
      { ...wallet, balance: 90_000 },
      { id: "101", name: "積立", balance: 50_000 },
    ]);

    const changes = detectBalanceChanges([s1, s2], []);

    expect(changes.map((change) => change.accountId)).toStrictEqual(["100"]);
  });

  it("途中で現れた口座は残高0からの変化として扱う", () => {
    const s1 = snapshot(10, [wallet]);
    const s2 = snapshot(20, [wallet, { id: "101", name: "積立", balance: 30_000 }]);

    expect(detectBalanceChanges([s1, s2], [])).toStrictEqual([
      {
        accountId: "101",
        accountName: "積立",
        fromTakenAt: 10,
        toTakenAt: 20,
        delta: 30_000,
        transferDelta: 0,
        externalDelta: 30_000,
      },
    ]);
  });

  it("複数のスナップショット区間をそれぞれ検出する", () => {
    const s1 = snapshot(10, [wallet]);
    const s2 = snapshot(20, [{ ...wallet, balance: 120_000 }]);
    const s3 = snapshot(30, [{ ...wallet, balance: 110_000 }]);

    const changes = detectBalanceChanges([s1, s2, s3], []);

    expect(changes.map((change) => [change.toTakenAt, change.delta])).toStrictEqual([
      [20, 20_000],
      [30, -10_000],
    ]);
  });
});

describe("workspaceSummaries", () => {
  it("スナップショットがなければ空を返す", () => {
    expect(workspaceSummaries([], detectBalanceChanges([], []))).toStrictEqual([]);
  });

  it("口座ごとに残高・期間内変動・振替純額・外部入出金・推移をまとめる", () => {
    const s1 = snapshot(10, accounts(["お財布", 100_000], ["積立", 50_000]));
    const s2 = snapshot(20, accounts(["お財布", 65_000], ["積立", 55_000]));
    const transfers = [
      transfer({ at: 15, from: ["100", "お財布"], to: ["101", "積立"], amount: 5000 }),
    ];

    expect(workspaceSummaries([s1, s2], detectBalanceChanges([s1, s2], transfers))).toStrictEqual([
      {
        id: "100",
        name: "お財布",
        balance: 65_000,
        delta: -35_000,
        transferNet: -5000,
        externalNet: -30_000,
        points: [
          { takenAt: 10, balance: 100_000 },
          { takenAt: 20, balance: 65_000 },
        ],
      },
      {
        id: "101",
        name: "積立",
        balance: 55_000,
        delta: 5000,
        transferNet: 5000,
        externalNet: 0,
        points: [
          { takenAt: 10, balance: 50_000 },
          { takenAt: 20, balance: 55_000 },
        ],
      },
    ]);
  });

  it("スナップショットが1件だけなら変動はゼロにする", () => {
    const snap = snapshot(10, accounts(["お財布", 100_000]));

    const summaries = workspaceSummaries([snap], detectBalanceChanges([snap], []));

    expect(summaries).toHaveLength(1);
    expect(summaries[0].delta).toBe(0);
    expect(summaries[0].balance).toBe(100_000);
  });

  it("スナップショットに現れない口座は含めない", () => {
    const snap = snapshot(10, accounts(["お財布", 100_000]));
    const transfers = [
      transfer({ at: 15, from: ["100", "お財布"], to: ["999", "外部"], amount: 5000 }),
    ];

    expect(
      workspaceSummaries([snap], detectBalanceChanges([snap], transfers)).map(
        (summary) => summary.id,
      ),
    ).toStrictEqual(["100"]);
  });

  it("期間内の増減は振替と外部入出金の合計に一致する", () => {
    // 期間の最初のスナップショット(20)と同時刻の振替。区間 (10, 20] の中なので
    // 20を起点に増減を測ると、この振替だけが振替純額に残って辻褄が合わなくなる
    const s1 = snapshot(10, accounts(["お財布", 100_000], ["積立", 50_000]));
    const s2 = snapshot(20, accounts(["お財布", 70_000], ["積立", 80_000]));
    const s3 = snapshot(30, accounts(["お財布", 60_000], ["積立", 80_000]));
    const records = [
      transfer({ at: 20, from: ["100", "お財布"], to: ["101", "積立"], amount: 30_000 }),
    ];

    const summaries = workspaceSummaries(
      [s1, s2, s3],
      detectBalanceChanges([s1, s2, s3], records),
      (ms) => ms >= 20,
    );

    expect(
      summaries.map((summary) => [summary.delta, summary.transferNet, summary.externalNet]),
    ).toStrictEqual([
      [-40_000, -30_000, -10_000],
      [30_000, 30_000, 0],
    ]);
  });

  it("期間境界をまたぐ変動も含める(残高変動の表と一致させる)", () => {
    // 期間前(10)と期間内(20)のスナップショットの間に外部入金があったケース。
    // 期間で絞ったスナップショットだけから計算すると区間ごと消えてしまう
    const s1 = snapshot(10, accounts(["お財布", 100_000]));
    const s2 = snapshot(20, accounts(["お財布", 130_000]));

    expect(
      workspaceSummaries([s1, s2], detectBalanceChanges([s1, s2], []), (ms) => ms >= 15),
    ).toStrictEqual([
      {
        id: "100",
        name: "お財布",
        balance: 130_000,
        delta: 30_000,
        transferNet: 0,
        externalNet: 30_000,
        points: [{ takenAt: 20, balance: 130_000 }],
      },
    ]);
  });
});

describe("totalBalancePoints", () => {
  it("スナップショットがなければ空を返す", () => {
    expect(totalBalancePoints([])).toStrictEqual([]);
  });

  it("スナップショットごとに全口座の合計を返す", () => {
    const s1 = snapshot(10, accounts(["お財布", 100], ["積立", 50]));
    const s2 = snapshot(20, accounts(["お財布", 70], ["積立", 90]));

    expect(totalBalancePoints([s1, s2])).toStrictEqual([
      { takenAt: 10, balance: 150 },
      { takenAt: 20, balance: 160 },
    ]);
  });
});

describe("latestRecordAt", () => {
  it("記録がなければnullを返す", () => {
    expect(latestRecordAt([], [])).toBeNull();
  });

  it("スナップショットと振替のうち最新の時刻を返す", () => {
    const snap = snapshot(10, accounts(["お財布", 100]));
    const record = transfer({ at: 25, from: ["100", "お財布"], to: ["101", "積立"], amount: 500 });

    expect(latestRecordAt([snap], [record])).toBe(25);
    expect(latestRecordAt([snap], [])).toBe(10);
  });
});

describe("sortTransfersDesc", () => {
  it("振替日時の新しい順に並べ、元の配列は変更しない", () => {
    const transfers = [transferAt(1), transferAt(3), transferAt(2)];

    expect(sortTransfersDesc(transfers).map((record) => record.transferredAt)).toStrictEqual([
      3, 2, 1,
    ]);
    expect(transfers.map((record) => record.transferredAt)).toStrictEqual([1, 3, 2]);
  });
});

describe("logEntries", () => {
  it("記録がなければ空を返す", () => {
    expect(
      logEntries({
        snapshots: [],
        transfers: [],
        changes: [],
        statements: [],
        placeAt: () => null,
      }),
    ).toStrictEqual([]);
  });

  it("振替・外部入出金・残高記録を新しい順の1本のログに統合する", () => {
    const s1 = snapshot(10, accounts(["お財布", 100], ["積立", 50]));
    // 積立が振替なしで +30 → 外部入金
    const s2 = snapshot(40, accounts(["お財布", 80], ["積立", 80]));
    const record = transfer({ at: 20, from: ["100", "お財布"], to: ["101", "積立"], amount: 1000 });

    const entries = logEntries({
      snapshots: [s1, s2],
      transfers: [record],
      changes: detectBalanceChanges([s1, s2], [record]),
      statements: [],
      placeAt: () => null,
    });

    expect(entries.map((entry) => [entry.kind, entry.at])).toStrictEqual([
      ["external", 40],
      ["external", 40],
      ["snapshot", 40],
      ["transfer", 20],
      ["snapshot", 10],
    ]);
  });

  it("スナップショットのエントリは全口座の合計残高を持つ", () => {
    const snap = snapshot(10, accounts(["お財布", 100], ["積立", 50]));

    const entries = logEntries({
      snapshots: [snap],
      transfers: [],
      changes: detectBalanceChanges([snap], []),
      statements: [],
      placeAt: () => null,
    });

    expect(entries).toStrictEqual([{ kind: "snapshot", at: 10, snapshot: snap, total: 150 }]);
  });

  it("振替で説明できる変動は外部入出金として出さない", () => {
    const s1 = snapshot(10, accounts(["お財布", 100], ["積立", 50]));
    const s2 = snapshot(40, accounts(["お財布", 90], ["積立", 60]));
    const record = transfer({ at: 20, from: ["100", "お財布"], to: ["101", "積立"], amount: 10 });

    const entries = logEntries({
      snapshots: [s1, s2],
      transfers: [record],
      changes: detectBalanceChanges([s1, s2], [record]),
      statements: [],
      placeAt: () => null,
    });

    expect(entries.filter((entry) => entry.kind === "external")).toStrictEqual([]);
  });

  it("同時刻の振替は残高記録より先に置く(記録は日カードの従属行のため)", () => {
    const s1 = snapshot(10, accounts(["お財布", 100]));
    const s2 = snapshot(20, accounts(["お財布", 100]));
    const record = transfer({ at: 20, from: ["100", "お財布"], to: ["999", "外"], amount: 0 });

    const entries = logEntries({
      snapshots: [s1, s2],
      transfers: [record],
      changes: detectBalanceChanges([s1, s2], [record]),
      statements: [],
      placeAt: () => null,
    });

    expect(entries.map((entry) => entry.kind)).toStrictEqual(["transfer", "snapshot", "snapshot"]);
  });
});
