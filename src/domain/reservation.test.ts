import {
  changeState,
  combinedMemo,
  createReservation,
  findSettlement,
  mergeReservations,
  pendingGroups,
  usedPairs,
} from "./reservation.ts";
import { describe, expect, it } from "vitest";
import type { Reservation } from "./reservation.ts";

const wallet = { id: "1", name: "01: お財布" };
const savings = { id: "2", name: "02: 積立" };
const bills = { id: "3", name: "03: 支払い箱" };

function reservation(id: string, overrides: Partial<Reservation> = {}): Reservation {
  return {
    ...createReservation({ from: wallet, to: savings, amount: 5000, memo: "" }, { id, at: 1 }),
    ...overrides,
  };
}

const idsOf = (reservations: Reservation[]): string[] => reservations.map(({ id }) => id);

describe("createReservation", () => {
  it("未実行の予約を作る。残高など口座の余分な情報は持ち込まない", () => {
    const from = { ...wallet, balance: 100 };

    expect(
      createReservation({ from, to: savings, amount: 5000, memo: " 旅行 " }, { id: "a", at: 7 }),
    ).toStrictEqual({
      id: "a",
      from: wallet,
      to: savings,
      amount: 5000,
      memo: "旅行",
      state: "pending",
      createdAt: 7,
      updatedAt: 7,
    });
  });
});

describe("pendingGroups", () => {
  it("同じ向きの予約を合算し、書いた順に並べる", () => {
    const groups = pendingGroups([
      reservation("a"),
      reservation("b", { to: bills, amount: 700 }),
      reservation("c", { amount: 3000 }),
    ]);

    expect(groups.map((group) => [group.to.id, group.amount])).toStrictEqual([
      ["2", 8000],
      ["3", 700],
    ]);
    expect(idsOf(groups[0].reservations)).toStrictEqual(["a", "c"]);
  });

  it("逆向きの予約とは相殺しない", () => {
    const groups = pendingGroups([
      reservation("a"),
      reservation("b", { from: savings, to: wallet, amount: 2000 }),
    ]);

    expect(groups.map(({ amount }) => amount)).toStrictEqual([5000, 2000]);
  });

  it("済んだ予約と削除した予約は含めない", () => {
    expect(
      pendingGroups([reservation("a", { state: "done" }), reservation("b", { state: "deleted" })]),
    ).toStrictEqual([]);
  });
});

describe("usedPairs", () => {
  const accounts = [wallet, savings, bills];

  it("予約がなければ、組もない", () => {
    expect(usedPairs([], accounts)).toStrictEqual([]);
  });

  it("予約に使った口座の組を返す", () => {
    expect(usedPairs([reservation("a")], accounts)).toStrictEqual([{ from: wallet, to: savings }]);
  });

  it("同じ組は1つにまとめ、使った順によらず口座の並びで返す", () => {
    const pairs = usedPairs(
      [
        reservation("a", { from: savings, to: wallet }),
        reservation("b", { to: bills, state: "done" }),
        reservation("c"),
        reservation("d", { from: savings, to: wallet }),
      ],
      accounts,
    );

    expect(pairs).toStrictEqual([
      { from: wallet, to: savings },
      { from: wallet, to: bills },
      { from: savings, to: wallet },
    ]);
  });

  it("削除した予約の組は、書き間違いかもしれないので出さない", () => {
    expect(usedPairs([reservation("a", { state: "deleted" })], accounts)).toStrictEqual([]);
  });

  it("いまの一覧にない口座の組は出さず、口座の名前はいまのものにする", () => {
    const renamed = { ...savings, name: "02: 旅行" };

    expect(
      usedPairs([reservation("a"), reservation("b", { to: bills })], [wallet, renamed]),
    ).toStrictEqual([{ from: wallet, to: renamed }]);
  });

  it("多すぎるときは、最近使った6組に絞る", () => {
    const many = ["0", "1", "2", "3", "4", "5", "6", "7"].map((id) => ({ id, name: id }));
    const [source, ...targets] = many;
    // 最初の組は古くに書いたきり、2つ目は古い予約のあとにもう一度使っている
    const stored = targets.map((to, index) =>
      reservation(to.id, { from: source, to, createdAt: index }),
    );
    const again = reservation("again", { from: source, to: targets[1], createdAt: 100 });

    const kept = usedPairs([...stored, again], many).map(({ to }) => to.id);

    expect(kept).toStrictEqual(["2", "3", "4", "5", "6", "7"]);
  });
});

describe("findSettlement", () => {
  const reservations = [
    reservation("a"),
    reservation("b", { amount: 3000 }),
    reservation("c", { to: bills }),
  ];
  const move = { from: wallet, to: savings };

  function settle(
    amount: number,
    { from, to } = move,
    stored = reservations,
  ): { settled: string[]; candidates: string[] } {
    const { settled, candidates } = findSettlement(stored, { from, to, amount });
    return { settled: idsOf(settled), candidates: idsOf(candidates) };
  }

  it("口座の組の合計と同じ額なら、その組のすべてを片づけたとみなす", () => {
    expect(settle(8000)).toStrictEqual({ settled: ["a", "b"], candidates: [] });
  });

  it("予約1件と同じ額なら、その1件だけを片づけたとみなす", () => {
    expect(settle(3000)).toStrictEqual({ settled: ["b"], candidates: [] });
  });

  it("同じ内容の予約が2件あれば、古い1件だけを選ぶ", () => {
    const twice = [reservation("a"), reservation("b")];

    expect(settle(5000, move, twice)).toStrictEqual({ settled: ["a"], candidates: [] });
  });

  it("額が合わなければ推測せず、同じ口座の予約だけを候補にする", () => {
    expect(settle(4999)).toStrictEqual({ settled: [], candidates: ["a", "b"] });
  });

  it("口座の違う振替や逆向きの振替とは突き合わせない", () => {
    const none = { settled: [], candidates: [] };

    expect(settle(5000, { from: savings, to: wallet })).toStrictEqual(none);
    expect(settle(5000, { from: savings, to: bills })).toStrictEqual(none);
  });

  it("済んだ予約は候補にもしない", () => {
    const done = [reservation("a", { state: "done" })];

    expect(settle(5000, move, done)).toStrictEqual({ settled: [], candidates: [] });
    expect(settle(4999, move, done)).toStrictEqual({ settled: [], candidates: [] });
  });
});

describe("combinedMemo", () => {
  it("空と重なりを除いてつなぐ", () => {
    const memos = ["旅行", "", "食費", "旅行"].map((memo, index) =>
      reservation(String(index), { memo }),
    );

    expect(combinedMemo(memos)).toBe("旅行、食費");
  });
});

describe("changeState", () => {
  it("選んだ予約だけの状態と時刻を変える", () => {
    const [first, second] = changeState([reservation("a"), reservation("b")], ["a"], {
      state: "done",
      at: 9,
    });

    expect(first).toStrictEqual(reservation("a", { state: "done", updatedAt: 9 }));
    expect(second).toStrictEqual(reservation("b"));
  });

  it("削除した予約は動かさない", () => {
    const deleted = reservation("a", { state: "deleted" });

    expect(changeState([deleted], ["a"], { state: "done", at: 9 })).toStrictEqual([deleted]);
  });

  it("時計の遅れた端末で済みにしても、他端末の古い未実行に負けない", () => {
    const remote = [reservation("a", { updatedAt: 100 })];
    const local = changeState(remote, ["a"], { state: "done", at: 50 });

    expect(mergeReservations(remote, local)[0].state).toBe("done");
  });
});

describe("mergeReservations", () => {
  it("両方の予約を書いた順に合わせる", () => {
    const local = [reservation("b", { createdAt: 3 })];
    const remote = [reservation("a", { createdAt: 5 }), reservation("c", { createdAt: 1 })];

    expect(idsOf(mergeReservations(local, remote))).toStrictEqual(["c", "b", "a"]);
  });

  it("同じ予約は後から変えた状態を採る", () => {
    const pending = reservation("a", { updatedAt: 1 });
    const done = reservation("a", { state: "done", updatedAt: 2 });

    expect(mergeReservations([pending], [done])).toStrictEqual([done]);
    expect(mergeReservations([done], [pending])).toStrictEqual([done]);
  });

  it("削除した予約は、他端末に残る古い予約で復活しない", () => {
    const deleted = reservation("a", { state: "deleted", updatedAt: 2 });

    expect(mergeReservations([reservation("a")], [deleted])).toStrictEqual([deleted]);
  });

  it("どちらの端末から見ても同じ並びになる", () => {
    const [first, second] = [reservation("a"), reservation("b")];

    expect(mergeReservations([first], [second])).toStrictEqual(
      mergeReservations([second], [first]),
    );
  });
});
