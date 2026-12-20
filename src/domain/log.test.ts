import type { LogEntry, LogInput } from "./log.ts";
import { describe, expect, it } from "vitest";
import type { BalanceSnapshot } from "./ledger.ts";
import type { ExternalInput } from "./external.ts";
import type { StatementEntry } from "./statement.ts";
import type { TranMapping } from "./tran-mapping.ts";
import { detectBalanceChanges } from "./ledger.ts";
import { logEntries } from "./log.ts";
import { readExternals } from "./external.ts";

/** "yyyy-MM-dd" をローカル0時に。ダッシュボードが渡しているものと同じ役 */
function dayStart(valueDate: string): number | null {
  const [year, month, day] = valueDate.split("-").map(Number);
  return year && month && day ? new Date(year, month - 1, day).getTime() : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 起算日の終わり。ダッシュボードが前日以前の明細を置いている位置と同じ役 */
function endOfDay(valueDate: string): number | null {
  const start = dayStart(valueDate);
  return start === null ? null : start + DAY_MS - 1;
}

/**
 * ATMで20,000円下ろしただけの台帳。
 *
 * 代表口座(円普通預金)の残高はつかいわけ口座の合計なので、この1回の出金は
 * 代表口座の明細としても、つかいわけ口座の残高減としても現れる
 */
const snapshots: BalanceSnapshot[] = [
  {
    takenAt: new Date(2026, 6, 16, 9, 0).getTime(),
    updatedAt: null,
    accounts: [{ id: "133331", name: "01: お財布", balance: 120_000 }],
  },
  {
    takenAt: new Date(2026, 6, 16, 21, 0).getTime(),
    updatedAt: null,
    accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
  },
];

/** 同じ区間に2つの口座がどちらも20,000円ずつ減った台帳 */
const twoAccounts: BalanceSnapshot[] = [
  {
    takenAt: new Date(2026, 6, 16, 9, 0).getTime(),
    updatedAt: null,
    accounts: [
      { id: "133331", name: "01: お財布", balance: 120_000 },
      { id: "133332", name: "02: 積立", balance: 50_000 },
    ],
  },
  {
    takenAt: new Date(2026, 6, 16, 21, 0).getTime(),
    updatedAt: null,
    accounts: [
      { id: "133331", name: "01: お財布", balance: 100_000 },
      { id: "133332", name: "02: 積立", balance: 30_000 },
    ],
  },
];

const atmWithdrawal: StatementEntry = {
  entryNumber: "0001",
  valueDate: "2026-07-16",
  amount: -20_000,
  balance: 100_000,
  remark: "ATM セブン銀行",
};

/** どの入出金も振り分けていない設定。テストごとに1項目だけ埋めて使う */
const noMapping: TranMapping = {
  atmWithdrawal: null,
  atmDeposit: null,
  debitWithdrawal: null,
  directDebit: null,
  sweepDebit: null,
  fee: null,
  interest: null,
};

/** ログに渡す記録。残高変動はダッシュボードと同じく、振替を差し引いて数える(ledger-reading.ts) */
type LogCase = Omit<ExternalInput, "changes"> & Pick<LogInput, "transfers">;

function logOf(input: LogCase): LogEntry[] {
  const changes = detectBalanceChanges(input.snapshots, input.transfers);
  return logEntries({ ...input, externals: readExternals({ ...input, changes }) });
}

function scoped(statement: StatementEntry, accountId: string): StatementEntry {
  return { ...statement, accountId };
}

function entries(statements: StatementEntry[]): LogEntry[] {
  return logOf({ snapshots, transfers: [], statements, placeAt: dayStart });
}

function kinds(log: LogEntry[]): string[] {
  return log.filter((entry) => entry.kind !== "snapshot").map((entry) => entry.kind);
}

type StatementLine = Extract<LogEntry, { kind: "statement" }>;

function statementLines(log: LogEntry[]): StatementLine[] {
  return log.filter((entry): entry is StatementLine => entry.kind === "statement");
}

type ExternalLine = Extract<LogEntry, { kind: "external" }>;

function externalLines(log: LogEntry[]): ExternalLine[] {
  return log.filter((entry): entry is ExternalLine => entry.kind === "external");
}

describe("logEntries", () => {
  it("同じお金の動きを代表口座の明細と残高変動で二重に並べない", () => {
    // 代表口座の明細が説明している出金なので、行は1つでよい
    expect(kinds(entries([atmWithdrawal]))).toHaveLength(1);
  });

  it("明細を取り込めていない外部入出金はそのまま残す", () => {
    expect(kinds(entries([]))).toStrictEqual(["external"]);
  });

  it("説明できた明細には、どのつかいわけ口座の動きかを書き込む", () => {
    // 明細は口座を持たないので、突き合わせた残高変動から補う
    const scopes = statementLines(entries([atmWithdrawal])).map((line) => line.account);

    expect(scopes).toStrictEqual([{ accountId: "133331", accountName: "01: お財布" }]);
  });

  it("説明が付いた明細は、畳んだ残高変動を持つ(その変動に付けたメモを読むため)", () => {
    const [line] = statementLines(entries([atmWithdrawal]));

    expect(line.explains).toMatchObject({ accountId: "133331", externalDelta: -20_000 });
  });

  it("説明の付かない明細は、残高変動を持たない", () => {
    const unexplained = { ...atmWithdrawal, entryNumber: "0002", amount: -777, balance: 99_223 };
    const lines = statementLines(entries([atmWithdrawal, unexplained]));

    expect(lines.map((line) => line.explains === undefined)).toStrictEqual([false, true]);
  });

  it("間隔が空いて合算された残高変動も、内訳の明細で説明できれば畳む", () => {
    // issueの実例。7/12と7/16のATM出金が1回の残高変動(-35,000)に合算される
    const wide: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 11, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 135_000 }],
      },
      {
        takenAt: new Date(2026, 6, 19, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
      },
    ];
    const statements: StatementEntry[] = [
      { ...atmWithdrawal, valueDate: "2026-07-12", amount: -15_000, balance: 120_000 },
      { ...atmWithdrawal, valueDate: "2026-07-16", amount: -20_000, balance: 100_000 },
    ];

    const log = logOf({ snapshots: wide, transfers: [], statements, placeAt: dayStart });

    // 合算の1行ではなく、いつ何にいくら使ったかが分かる2行が残る
    expect(kinds(log)).toStrictEqual(["statement", "statement"]);
  });

  it("明細が残高変動の一部だけを説明するなら、残高変動の行には残りだけを出す", () => {
    // 7/12と7/16に下ろした35,000円のうち、取り込めた明細は7/12の15,000円だけ。
    // 口座別明細からお財布の出金と分かるので、明細の行と残高変動の行で
    // 同じ15,000円を2回数えない
    const wide: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 11, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 135_000 }],
      },
      {
        takenAt: new Date(2026, 6, 19, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
      },
    ];
    const atm = { ...atmWithdrawal, valueDate: "2026-07-12", amount: -15_000, balance: 120_000 };
    const statements: StatementEntry[] = [atm, scoped(atm, "133331")];

    const log = logOf({ snapshots: wide, transfers: [], statements, placeAt: dayStart });

    expect(externalLines(log).map((line) => line.amount)).toStrictEqual([-20_000]);
    expect(statementLines(log).map((line) => line.account?.accountId)).toStrictEqual(["133331"]);
  });

  it("一部だけを説明した明細の行は、どの残高変動の一部かを持つ", () => {
    // 区間ごとに、明細の行と残高変動の行を足して残高の差に戻せるようにする
    const wide: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 11, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 135_000 }],
      },
      {
        takenAt: new Date(2026, 6, 19, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
      },
    ];
    const atm = { ...atmWithdrawal, valueDate: "2026-07-12", amount: -15_000, balance: 120_000 };
    const statements: StatementEntry[] = [atm, scoped(atm, "133331")];

    const log = logOf({ snapshots: wide, transfers: [], statements, placeAt: dayStart });

    expect(statementLines(log).map((line) => [line.partOf, line.explains])).toStrictEqual([
      [externalLines(log)[0]?.change, undefined],
    ]);
  });

  it("口座の分からない明細は、説明の付かない変動が1つでもその口座から差し引かない", () => {
    // お財布は15,000円の出金と取り込めていない15,000円の入金で残高が動かず、
    // 積立だけが20,000円減った。7/12の出金がどちらの口座のものかは決まらない
    const wide: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 11, 9, 0).getTime(),
        updatedAt: null,
        accounts: [
          { id: "133331", name: "01: お財布", balance: 120_000 },
          { id: "133332", name: "02: 積立", balance: 50_000 },
        ],
      },
      {
        takenAt: new Date(2026, 6, 19, 9, 0).getTime(),
        updatedAt: null,
        accounts: [
          { id: "133331", name: "01: お財布", balance: 120_000 },
          { id: "133332", name: "02: 積立", balance: 30_000 },
        ],
      },
    ];
    const statements: StatementEntry[] = [
      { ...atmWithdrawal, valueDate: "2026-07-12", amount: -15_000, balance: 155_000 },
    ];

    const log = logOf({ snapshots: wide, transfers: [], statements, placeAt: dayStart });

    expect(externalLines(log).map((line) => line.amount)).toStrictEqual([-20_000]);
    expect(statementLines(log).map((line) => line.account)).toStrictEqual([undefined]);
  });

  it("残りの額の相手には、明細の行に出した取引の口座別明細を使わない", () => {
    // 30,000円減のうち、取り込めたのは7/12のATM出金15,000円だけ。残りの15,000円は
    // 同じ額でも別の出金で、相手は分からない
    const wide: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 11, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 135_000 }],
      },
      {
        takenAt: new Date(2026, 6, 19, 9, 0).getTime(),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 105_000 }],
      },
    ];
    const atm = { ...atmWithdrawal, valueDate: "2026-07-12", amount: -15_000, balance: 120_000 };
    const statements: StatementEntry[] = [atm, scoped(atm, "133331")];

    const log = logOf({ snapshots: wide, transfers: [], statements, placeAt: dayStart });

    expect(externalLines(log).map((line) => [line.amount, line.counterparty])).toStrictEqual([
      [-15_000, undefined],
    ]);
  });

  it("複数口座の動きが同じ区間に重なったら畳まない(どちらの金か決められない)", () => {
    // 同額の出金が2件。どの明細がどちらの口座のものかは読み取れない
    const statements: StatementEntry[] = [
      atmWithdrawal,
      { ...atmWithdrawal, entryNumber: "0002", balance: 80_000 },
    ];

    const log = logOf({
      snapshots: twoAccounts,
      transfers: [],
      statements,
      placeAt: dayStart,
    });

    expect(kinds(log).filter((kind) => kind === "external")).toHaveLength(2);
    expect(kinds(log).filter((kind) => kind === "statement")).toHaveLength(2);
  });

  it("重なっても、入出金の設定で口座が分かれる明細なら設定の口座の残高変動と畳む", () => {
    // ATM出金はお財布、口座振替は積立から出る設定。どちらの残高変動も20,000円減
    const directDebit = { ...atmWithdrawal, entryNumber: "0002", remark: "ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ" };

    const log = logOf({
      snapshots: twoAccounts,
      transfers: [],
      statements: [atmWithdrawal, directDebit],
      placeAt: dayStart,
      tranMapping: { ...noMapping, atmWithdrawal: "133331", directDebit: "133332" },
    });

    expect(
      statementLines(log).map((line) => [line.statement.remark, line.account?.accountId]),
    ).toStrictEqual([
      ["ATM セブン銀行", "133331"],
      ["ﾗｸﾃﾝｶ-ﾄﾞｻ-ﾋﾞｽ", "133332"],
    ]);
    expect(kinds(log)).not.toContain("external");
  });

  it("振替は、出金側と入金側の口座別明細から両方の口座の前後の残高を読む", () => {
    // 振替を2件続けると、残高記録には2件を合わせた後の残高しか残らない
    const transfer = {
      transferredAt: new Date(2026, 6, 16, 10, 0).getTime(),
      from: { id: "133331", name: "01: お財布" },
      to: { id: "133332", name: "02: 積立" },
      amount: 5000,
    };
    const statements = [
      scoped({ ...atmWithdrawal, amount: -5000, balance: 115_000, remark: "ﾌﾘｶｴ" }, "133331"),
      scoped({ ...atmWithdrawal, amount: 5000, balance: 55_000, remark: "ﾌﾘｶｴ" }, "133332"),
    ];

    const log = logOf({ snapshots: [], transfers: [transfer], statements, placeAt: dayStart });

    expect(log.find((entry) => entry.kind === "transfer")).toMatchObject({
      balances: {
        from: { before: 120_000, after: 115_000 },
        to: { before: 50_000, after: 55_000 },
      },
    });
  });

  it("日の終わりに置いた明細は、同じ日の振替より新しい順で先に並ぶ", () => {
    // 0時に置くと、後から取り込んだ入出金がその日の最初の出来事として
    // 振替の下に沈む。起きた順としては読めない
    const transfer = {
      transferredAt: new Date(2026, 6, 16, 10, 0).getTime(),
      from: { id: "133331", name: "01: お財布" },
      to: { id: "133332", name: "02: 積立" },
      amount: 5000,
    };

    const log = logOf({
      snapshots: [],
      transfers: [transfer],
      statements: [atmWithdrawal],
      placeAt: endOfDay,
    });

    expect(kinds(log)).toStrictEqual(["statement", "transfer"]);
  });

  it("同じ日の残高記録より前に済んだ明細は、記録の時刻に置く(記録の行より後に並べない)", () => {
    // 21:00 の記録の残高 100,000 は、この出金が済んだあとの残高。日の終わりに置くと、
    // 出金を反映した記録より後の出来事に見える
    const log = logOf({ snapshots, transfers: [], statements: [atmWithdrawal], placeAt: endOfDay });

    expect(statementLines(log).map((line) => line.at)).toStrictEqual([snapshots[1].takenAt]);
  });

  it("明細を日の終わりに置いても、その日の残高変動と突き合わせる", () => {
    // 並びを整えるために置く時刻は動かせる。突き合わせは起算日で見るため、
    // 21時のスナップショットより後ろ(23:59)に置いても二重には並ばない
    const log = logOf({
      snapshots,
      transfers: [],
      statements: [atmWithdrawal],
      placeAt: endOfDay,
    });

    expect(kinds(log)).toStrictEqual(["statement"]);
  });

  describe("口座別明細との照合", () => {
    /** 残高変動を作らない台帳。スナップショットの差分からは口座を補えない */
    const single: BalanceSnapshot[] = [
      {
        takenAt: new Date(2026, 6, 16, 9, 0).getTime(),
        updatedAt: null,
        accounts: [
          { id: "133331", name: "01: お財布", balance: 120_000 },
          { id: "133332", name: "02: 積立", balance: 50_000 },
        ],
      },
    ];

    function scopesOf(
      statements: StatementEntry[],
      tranMapping: TranMapping | null = null,
    ): StatementLine["account"][] {
      const log = logOf({
        snapshots: single,
        transfers: [],
        statements,
        placeAt: dayStart,
        tranMapping,
      });
      return statementLines(log).map((line) => line.account);
    }

    it("同じ日・同じ金額の口座別明細が1件あれば、その口座の動きとして読む", () => {
      const statements = [atmWithdrawal, scoped({ ...atmWithdrawal, entryNumber: "3" }, "133332")];

      expect(scopesOf(statements)).toStrictEqual([
        { accountId: "133332", accountName: "02: 積立" },
      ]);
    });

    it("対になった口座別明細の残高から、その口座の取引前と取引後の残高を読む", () => {
      // 代表口座の明細の残高は全口座の合計なので、口座ごとの残高は口座別明細にしか無い
      const pair = scoped({ ...atmWithdrawal, entryNumber: "3", balance: 30_000 }, "133332");
      const log = logOf({
        snapshots: single,
        transfers: [],
        statements: [atmWithdrawal, pair],
        placeAt: dayStart,
      });

      expect(statementLines(log).map((line) => line.balance)).toStrictEqual([
        { before: 50_000, after: 30_000 },
      ]);
    });

    it("同じ日・同じ金額が複数の口座にあれば、摘要が同じ方を採る", () => {
      const statements = [
        atmWithdrawal,
        scoped({ ...atmWithdrawal, entryNumber: "3", remark: "カード引落" }, "133331"),
        scoped({ ...atmWithdrawal, entryNumber: "4" }, "133332"),
      ];

      expect(scopesOf(statements)).toStrictEqual([
        { accountId: "133332", accountName: "02: 積立" },
      ]);
    });

    it("摘要でも絞れなければ口座を付けない(どちらの金か決められない)", () => {
      const statements = [
        atmWithdrawal,
        scoped({ ...atmWithdrawal, entryNumber: "3" }, "133331"),
        scoped({ ...atmWithdrawal, entryNumber: "4" }, "133332"),
      ];

      expect(scopesOf(statements)).toStrictEqual([undefined]);
    });

    it("絞れないときは、入出金の設定が指す口座が候補にあればそれを採る", () => {
      const statements = [
        atmWithdrawal,
        scoped({ ...atmWithdrawal, entryNumber: "3" }, "133331"),
        scoped({ ...atmWithdrawal, entryNumber: "4" }, "133332"),
      ];

      expect(scopesOf(statements, { ...noMapping, atmWithdrawal: "133332" })).toStrictEqual([
        { accountId: "133332", accountName: "02: 積立" },
      ]);
    });

    it("設定が指す口座に口座別明細の裏付けが無ければ、設定だけでは付けない", () => {
      // 設定は今のものしか取れない。明細の日には別の口座に向いていたかもしれない
      const statements = [
        atmWithdrawal,
        scoped({ ...atmWithdrawal, entryNumber: "3" }, "133331"),
        scoped({ ...atmWithdrawal, entryNumber: "4" }, "133332"),
      ];

      expect(scopesOf(statements, { ...noMapping, atmWithdrawal: "133333" })).toStrictEqual([
        undefined,
      ]);
    });

    it("同じ口座で同じ日・同じ金額が重なっても、その口座の動きとして読む", () => {
      const second = { ...atmWithdrawal, entryNumber: "0002", balance: 80_000 };
      const statements = [
        atmWithdrawal,
        second,
        scoped({ ...atmWithdrawal, entryNumber: "3" }, "133332"),
        scoped({ ...second, entryNumber: "4" }, "133332"),
      ];
      const scope = { accountId: "133332", accountName: "02: 積立" };

      expect(scopesOf(statements)).toStrictEqual([scope, scope]);
    });

    it("口座別明細で口座が付いた明細も、その口座の残高変動と二重に並べない", () => {
      const statements = [atmWithdrawal, scoped({ ...atmWithdrawal, entryNumber: "3" }, "133331")];

      expect(kinds(entries(statements))).toStrictEqual(["statement"]);
    });

    it("同じ口座の同じ日・同じ金額が残高記録をはさんで2件あっても、残高変動と二重に並べない", () => {
      // 1件目と2件目のあいだに残高を記録した。明細は起算日しか持たないので、
      // どちらの明細もどちらの区間にも入りうる。同じ口座の同じ額なので、どちらと組んでも同じ
      const account = { id: "133331", name: "01: お財布" };
      const split: BalanceSnapshot[] = [
        { takenAt: new Date(2026, 6, 15, 22, 30).getTime(), balance: 140_000 },
        { takenAt: new Date(2026, 6, 16, 12, 0).getTime(), balance: 120_000 },
        { takenAt: new Date(2026, 6, 16, 21, 0).getTime(), balance: 100_000 },
      ].map(({ takenAt, balance }) => ({
        takenAt,
        updatedAt: null,
        accounts: [{ ...account, balance }],
      }));
      const first = { ...atmWithdrawal, balance: 120_000 };
      const second = { ...atmWithdrawal, entryNumber: "0002", balance: 100_000 };
      const statements = [
        first,
        second,
        scoped({ ...first, entryNumber: "1" }, account.id),
        scoped({ ...second, entryNumber: "2" }, account.id),
      ];

      const log = logOf({ snapshots: split, transfers: [], statements, placeAt: endOfDay });

      expect(kinds(log)).toStrictEqual(["statement", "statement"]);
    });

    it("同じ口座の候補から選ぶときも、後の区間の合算に要る明細は取らない", () => {
      // 7/14〜7/16昼は 7/15 の -40,000 と +20,000 で -20,000。7/16昼〜夜は 7/16 の
      // -20,000 が2件で -40,000。先の区間に 7/16 の1件を当てると、後の区間を説明できなくなる。
      // 7/15 の入金の取引後の残高が記録とつながらないので、7/16 の明細が昼の記録の前か後かは
      // 残高からも決まらない
      const account = { id: "133331", name: "01: お財布" };
      const split: BalanceSnapshot[] = [
        { takenAt: new Date(2026, 6, 14, 21, 0).getTime(), balance: 100_000 },
        { takenAt: new Date(2026, 6, 16, 12, 0).getTime(), balance: 80_000 },
        { takenAt: new Date(2026, 6, 16, 21, 0).getTime(), balance: 40_000 },
      ].map(({ takenAt, balance }) => ({
        takenAt,
        updatedAt: null,
        accounts: [{ ...account, balance }],
      }));
      const lines: StatementEntry[] = [
        { ...atmWithdrawal, valueDate: "2026-07-15", amount: -40_000, balance: 60_000 },
        { ...atmWithdrawal, valueDate: "2026-07-15", entryNumber: "0002", amount: 20_000 },
        { ...atmWithdrawal, valueDate: "2026-07-16", balance: 60_000 },
        { ...atmWithdrawal, valueDate: "2026-07-16", entryNumber: "0002", balance: 40_000 },
      ];
      const statements = [
        ...lines,
        ...lines.map((line, index) =>
          scoped({ ...line, entryNumber: String(index + 1) }, account.id),
        ),
      ];

      const log = logOf({ snapshots: split, transfers: [], statements, placeAt: endOfDay });

      // 先の区間は、残高で区間の決まった 7/15 の2件だけで付く(区間の決まらない 7/16 の
      // 明細は足さない)。後の区間は 7/16 の2件で付く
      expect(externalLines(log)).toStrictEqual([]);
    });
  });

  it("入金と出金が混ざった区間も、残高で区間の決まったその口座の明細の合計で説明する", () => {
    // 給与と出金が同じ区間に入った。どちらの明細も、取引後の残高から昼の記録より前と分かる
    const account = { id: "133331", name: "01: お財布" };
    const split: BalanceSnapshot[] = [
      { takenAt: new Date(2026, 6, 16, 9, 0).getTime(), balance: 100_000 },
      { takenAt: new Date(2026, 6, 16, 12, 0).getTime(), balance: 330_000 },
    ].map(({ takenAt, balance }) => ({
      takenAt,
      updatedAt: null,
      accounts: [{ ...account, balance }],
    }));
    const lines: StatementEntry[] = [
      { ...atmWithdrawal, amount: 250_000, balance: 350_000, remark: "給与" },
      { ...atmWithdrawal, entryNumber: "0002", balance: 330_000 },
    ];
    const statements = [
      ...lines,
      ...lines.map((line, index) =>
        scoped({ ...line, entryNumber: String(index + 1) }, account.id),
      ),
    ];

    const log = logOf({ snapshots: split, transfers: [], statements, placeAt: endOfDay });

    expect(kinds(log)).toStrictEqual(["statement", "statement"]);
  });

  it("代表口座の明細だけでも、残高記録をはさむ同じ日・同じ額の2件をそれぞれの区間に当てる", () => {
    // 記録の合計(=代表口座の残高)と明細の取引後の残高を比べると、1件目は昼の記録より前、
    // 2件目は後に済んだと分かる。日付だけではどちらの明細もどちらの区間にも入りうる
    const split: BalanceSnapshot[] = [
      { takenAt: new Date(2026, 6, 16, 9, 0).getTime(), balance: 100_000 },
      { takenAt: new Date(2026, 6, 16, 12, 0).getTime(), balance: 80_000 },
      { takenAt: new Date(2026, 6, 16, 21, 0).getTime(), balance: 60_000 },
    ].map(({ takenAt, balance }) => ({
      takenAt,
      updatedAt: null,
      accounts: [{ id: "133331", name: "01: お財布", balance }],
    }));
    const statements = [
      { ...atmWithdrawal, balance: 80_000 },
      { ...atmWithdrawal, entryNumber: "0002", balance: 60_000 },
    ];

    const log = logOf({ snapshots: split, transfers: [], statements, placeAt: endOfDay });

    expect(kinds(log)).toStrictEqual(["statement", "statement"]);
  });

  it("外部入出金の相手は、口座の残高からその区間に済んだと分かる明細の摘要を採る", () => {
    // 同じ日に同じ額の引落が2件あり、あいだに残高を記録した。代表口座の明細は無く、
    // 残高変動が外部入出金の行として残る。日付だけでは、どちらの区間の引落か決まらない
    const split: BalanceSnapshot[] = [
      { takenAt: new Date(2026, 6, 16, 9, 0).getTime(), balance: 100_000 },
      { takenAt: new Date(2026, 6, 16, 12, 0).getTime(), balance: 80_000 },
      { takenAt: new Date(2026, 6, 16, 21, 0).getTime(), balance: 60_000 },
    ].map(({ takenAt, balance }) => ({
      takenAt,
      updatedAt: null,
      accounts: [{ id: "133331", name: "01: お財布", balance }],
    }));
    const statements = [
      scoped({ ...atmWithdrawal, entryNumber: "1", balance: 80_000, remark: "ｶﾞｽ" }, "133331"),
      scoped({ ...atmWithdrawal, entryNumber: "2", balance: 60_000, remark: "ｽｲﾄﾞｳ" }, "133331"),
    ];

    const log = logOf({ snapshots: split, transfers: [], statements, placeAt: endOfDay });

    const external = log.filter((entry) => entry.kind === "external");
    expect(external.map((entry) => entry.counterparty)).toStrictEqual(["ｽｲﾄﾞｳ", "ｶﾞｽ"]);
  });

  it("残高変動で説明できない明細は残す(取り込みの穴を隠さない)", () => {
    // 残高が動いていない日の明細。畳むと記録から消える
    const unexplained: StatementEntry = {
      ...atmWithdrawal,
      entryNumber: "0002",
      amount: -777,
      balance: 99_223,
    };

    expect(kinds(entries([unexplained]))).toContain("statement");
  });
});
