import { describe, expect, it } from "vitest";
import { moveProblem, planIssues, readMove } from "./reservation-rules.ts";
import type { Reservation } from "./reservation.ts";
import { createReservation } from "./reservation.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const bills = { id: "3", name: "03: 支払い箱" };

const move = { from: wallet, to: savings, amount: 5000 };

describe("readMove", () => {
  it("別々の口座の間の、1円以上の移動を読む", () => {
    expect(readMove(move)).toStrictEqual(move);
    expect(readMove({ ...move, amount: 1 })).toStrictEqual({ ...move, amount: 1 });
  });

  it("口座が決まっていなければ読まない", () => {
    expect(readMove({ ...move, from: undefined })).toContain("選んでください");
    expect(readMove({ ...move, to: { id: "", name: "" } })).toContain("選んでください");
  });

  it("同じ口座への移動は読まない", () => {
    expect(readMove({ ...move, to: { ...wallet, name: "別名" } })).toContain("別の口座");
  });

  it.each([null, 0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "1円以上の整数でない金額(%s)は読まない",
    (amount) => {
      expect(readMove({ ...move, amount })).toContain("1円以上");
    },
  );

  it("銀行の金額欄に入りきらない額は読まない", () => {
    const most = { ...move, amount: 999_999_999_999_999 };

    expect(readMove(most)).toStrictEqual(most);
    expect(readMove({ ...move, amount: most.amount + 1 })).toContain("大きすぎます");
  });
});

describe("moveProblem", () => {
  it("決まりを守っていればnull、外れていれば理由を返す", () => {
    expect(moveProblem(move)).toBeNull();
    expect(moveProblem({ ...move, amount: 0 })).toContain("1円以上");
  });
});

describe("planIssues", () => {
  const accounts = [
    { ...wallet, balance: 10_000 },
    { ...savings, balance: 0 },
  ];

  function reservation(id: string, overrides: Partial<Reservation> = {}): Reservation {
    return {
      ...createReservation({ from: wallet, to: savings, amount: 6000, memo: "" }, { id, at: 1 }),
      ...overrides,
    };
  }

  it("残高で足りる予約には何も言わない", () => {
    expect(planIssues([reservation("a", { amount: 10_000 })], accounts)).toStrictEqual([]);
  });

  it("1件ずつは足りても、合わせて足りなければ不足額を知らせる", () => {
    expect(planIssues([reservation("a"), reservation("b")], accounts)).toStrictEqual([
      { kind: "short", account: wallet, lacking: 2000 },
    ]);
  });

  it("予約で入ってくるぶんは、出ていくぶんに充てられる", () => {
    const passed = reservation("b", { from: savings, to: wallet, amount: 6000 });

    expect(planIssues([reservation("a"), passed], accounts)).toStrictEqual([]);
  });

  it("済んだ予約と削除した予約は数えない", () => {
    const settled = [
      reservation("a", { state: "done" }),
      reservation("b", { state: "deleted" }),
      reservation("c"),
    ];

    expect(planIssues(settled, accounts)).toStrictEqual([]);
  });

  it("いまの口座の一覧にない口座を知らせる", () => {
    expect(planIssues([reservation("a", { to: bills })], accounts)).toStrictEqual([
      { kind: "missing", account: bills },
    ]);
  });

  it("入ってくるだけの口座の残高がマイナスでも、予約のせいにはしない", () => {
    const overdrawn = [accounts[0], { ...savings, balance: -50_000 }];

    expect(planIssues([reservation("a")], overdrawn)).toStrictEqual([]);
  });
});
