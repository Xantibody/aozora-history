import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { data, dotColor, render, visible } from "./render.fixture.ts";
import { usePhone, useWideScreen } from "./screen.fixture.ts";
import type { DashboardData } from "./render.ts";
import type { Reservation } from "../domain/reservation.ts";
import { createReservation } from "../domain/reservation.ts";

const wallet = { id: "133331", name: "01: お財布" };
const savings = { id: "133332", name: "02: 積立" };
const bills = { id: "133805", name: "03: 支払い箱" };

function reservation(id: string, overrides: Partial<Reservation> = {}): Reservation {
  return {
    ...createReservation(
      { from: wallet, to: savings, amount: 5000, memo: "" },
      { id, at: Date.UTC(2026, 6, 20, 3, 0) },
    ),
    ...overrides,
  };
}

describe("予約ページ", () => {
  const root = document.createElement("div");

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function tabNamed(label: string, marker = ".view-tab"): HTMLButtonElement {
    return [...root.querySelectorAll<HTMLButtonElement>(marker)].find(
      (tab) => tab.textContent === label,
    )!;
  }

  function open(overrides: Partial<DashboardData> = {}): ReturnType<typeof render> {
    const handlers = render(root, data(overrides));
    tabNamed("予約").click();
    return handlers;
  }

  function field(name: string): HTMLInputElement | HTMLSelectElement {
    return root.querySelector<HTMLInputElement | HTMLSelectElement>(
      `[name="reservation-${name}"]`,
    )!;
  }

  function write(values: { from?: string; to?: string; amount?: string; memo?: string }): void {
    for (const [name, value] of Object.entries(values)) {
      const control = field(name);
      control.value = value;
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function submit(): void {
    root.querySelector<HTMLButtonElement>("button.add-reservation")!.click();
  }

  it("いまある口座を残高つきで選べる", () => {
    open();

    const labels = [...field("from").querySelectorAll("option")].map(
      (option) => option.textContent,
    );
    expect(labels).toStrictEqual([
      "選んでください",
      "01: お財布（129,392円）",
      "02: 積立（82,520円）",
      "03: 支払い箱（272,469円）",
    ]);
  });

  it("月では絞らないので、月の切り替えを出さない", () => {
    open();
    expect(root.querySelector(".month-input")).toBeNull();

    tabNamed("ログ").click();
    expect(root.querySelector(".month-input")).not.toBeNull();
  });

  it("書いた内容で予約し、続けて書けるよう口座だけを残す", async () => {
    const { onAddReservation } = open();

    write({ from: wallet.id, to: bills.id, amount: "5,000", memo: "家賃" });
    submit();

    expect(onAddReservation).toHaveBeenCalledTimes(1);
    expect(onAddReservation.mock.calls[0][0]).toMatchObject({
      from: wallet,
      to: bills,
      amount: 5000,
      memo: "家賃",
    });
    await vi.waitFor(() => {
      expect(field("amount").value).toBe("");
    });
    expect([field("from").value, field("to").value, field("memo").value]).toStrictEqual([
      wallet.id,
      bills.id,
      "",
    ]);
  });

  it("開いたときから、最後に使った口座が入っている", () => {
    open({
      reservations: [
        reservation("new", { from: savings, to: bills, state: "done", createdAt: 20 }),
        reservation("old", { createdAt: 10 }),
      ],
    });

    expect([field("from").value, field("to").value]).toStrictEqual([savings.id, bills.id]);
  });

  it("開いている間に他の端末の予約が届いても、入っている口座は変わらない", () => {
    const shown = data({ reservations: [reservation("a", { createdAt: 10 })] });
    const { redraw } = render(root, shown);
    tabNamed("予約").click();

    shown.reservations = [
      ...shown.reservations,
      reservation("b", { from: savings, to: bills, createdAt: 20 }),
    ];
    redraw();

    expect([field("from").value, field("to").value]).toStrictEqual([wallet.id, savings.id]);
  });

  it("前に使った口座の組を押すと、書きかけを残したまま両方の口座が決まる", () => {
    const { onAddReservation } = open({
      reservations: [
        reservation("a", { from: savings, to: bills, state: "done", createdAt: 10 }),
        reservation("b", { createdAt: 20 }),
      ],
    });
    write({ amount: "5000", memo: "家賃" });

    const pairs = [...root.querySelectorAll<HTMLButtonElement>("button.pick-pair")];
    expect(pairs.map(({ textContent }) => textContent)).toStrictEqual([
      "01: お財布から02: 積立",
      "02: 積立から03: 支払い箱",
    ]);
    pairs[1].click();

    expect(["from", "to", "amount", "memo"].map((name) => field(name).value)).toStrictEqual([
      savings.id,
      bills.id,
      "5000",
      "家賃",
    ]);
    expect(onAddReservation).not.toHaveBeenCalled();

    submit();
    expect(onAddReservation.mock.calls[0][0]).toMatchObject({ from: savings, to: bills });
  });

  it("口座を選ぶ欄に、一覧と同じ口座の色が付き、選び直すと変わる", () => {
    open({ reservations: [reservation("a", { from: savings, to: bills })] });
    const chosen = (): string[][] =>
      ["from", "to"].map((name) =>
        [...field(name).parentElement!.querySelectorAll(".dot")].map((dot) => dotColor(dot)),
      );
    const listed = [...root.querySelectorAll(".reservation-group .dot")].map((dot) =>
      dotColor(dot),
    );

    expect(new Set(listed).size).toBe(2);
    expect(chosen()).toStrictEqual([[listed[0]], [listed[1]]]);

    write({ from: bills.id, to: "" });
    expect(chosen()).toStrictEqual([[listed[1]], []]);
  });

  it("まだ予約したことがなければ、前に使った口座の欄を出さない", () => {
    open();

    expect(root.querySelector(".reservation-pairs")).toBeNull();
  });

  it.each(["3000", "3,000", "３０００", "３，０００", "3、000", "¥3,000", "3,000円", " 3000 円 "])(
    "打ち方が違っても、同じ金額として読む: %s",
    (amount) => {
      const { onAddReservation } = open();

      write({ from: wallet.id, to: savings.id, amount });
      submit();

      expect(onAddReservation.mock.calls[0][0].amount).toBe(3000);
    },
  );

  it.each([
    [{ amount: "5000" }, "出金口座と入金口座を選んでください"],
    [{ from: wallet.id, to: wallet.id, amount: "5000" }, "別の口座を選んでください"],
    [{ from: wallet.id, to: savings.id, amount: "" }, "1円以上の整数"],
    [{ from: wallet.id, to: savings.id, amount: "0" }, "1円以上の整数"],
    [{ from: wallet.id, to: savings.id, amount: "-100" }, "1円以上の整数"],
    [{ from: wallet.id, to: savings.id, amount: "1.5" }, "小数は使えません"],
    [{ from: wallet.id, to: savings.id, amount: "１．５" }, "小数は使えません"],
    // 数として読むと1円や1000円になるが、桁の打ち間違いかもしれないので断る
    [{ from: wallet.id, to: savings.id, amount: "1.000" }, "小数は使えません"],
    [{ from: wallet.id, to: savings.id, amount: "1,000.0" }, "小数は使えません"],
    [{ from: wallet.id, to: savings.id, amount: "9".repeat(20) }, "大きすぎます"],
  ])("足りない・おかしい内容では予約せず、理由を出す: %o", (values, reason) => {
    const { onAddReservation } = open();

    write(values);
    submit();

    expect(onAddReservation).not.toHaveBeenCalled();
    expect(root.querySelector(".reservation-error")!.textContent).toContain(reason);
    expect(field("amount").value).toBe(values.amount);
  });

  it("保存が終わる前にもう一度押しても、同じ予約を2件作らない", async () => {
    const { onAddReservation, redraw } = open();
    const saving: (() => void)[] = [];
    onAddReservation.mockReturnValue(
      new Promise((resolve) => {
        saving.push(resolve);
      }),
    );
    write({ from: wallet.id, to: savings.id, amount: "5000" });

    submit();
    submit();
    // 保存を待つ間に同期などで描き直されても、押せるようには戻らない
    redraw();
    submit();
    expect(onAddReservation).toHaveBeenCalledTimes(1);

    saving[0]();
    await vi.waitFor(() => expect(field("amount").value).toBe(""));
    write({ amount: "3000" });
    submit();
    expect(onAddReservation).toHaveBeenCalledTimes(2);
  });

  it("保存が終わるまでは書き換えられず、書いた内容が黙って消えない", async () => {
    const { onAddReservation } = open();
    const saving: (() => void)[] = [];
    onAddReservation.mockReturnValue(
      new Promise((resolve) => {
        saving.push(resolve);
      }),
    );
    const editable = (): boolean[] =>
      ["from", "to", "amount", "memo"].map((name) => !field(name).matches(":disabled"));
    write({ from: wallet.id, to: savings.id, amount: "5000" });

    submit();
    expect(editable()).toStrictEqual([false, false, false, false]);

    saving[0]();
    await vi.waitFor(() => expect(editable()).toStrictEqual([true, true, true, true]));
  });

  it("保存に失敗したら書きかけを残し、もう一度押せる", async () => {
    const { onAddReservation } = open();
    onAddReservation.mockRejectedValueOnce(new Error("容量不足"));
    write({ from: wallet.id, to: savings.id, amount: "5000" });

    submit();
    await vi.waitFor(() =>
      expect(root.querySelector(".reservation-error")!.textContent).toContain("保存できません"),
    );
    expect(field("amount").value).toBe("5000");

    submit();
    expect(onAddReservation).toHaveBeenCalledTimes(2);
  });

  it("書きかけは、同期や取り込みで描き直しても消えない", () => {
    const { redraw } = open();
    write({ from: wallet.id, amount: "123", memo: "途中" });

    redraw();

    expect([field("from").value, field("amount").value, field("memo").value]).toStrictEqual([
      wallet.id,
      "123",
      "途中",
    ]);
  });

  it("同じ口座の組の予約はまとめて合計を出す", () => {
    open({
      reservations: [
        reservation("a", { memo: "旅行" }),
        reservation("b", { amount: 3000 }),
        reservation("c", { to: bills, amount: 700 }),
      ],
    });

    const groups = [...root.querySelectorAll(".reservation-group")];
    const amounts = groups.map((group) => group.querySelector(".group-amount")!.textContent);
    expect(amounts).toStrictEqual(["8,000円", "700円"]);
    expect(groups[0].textContent).toContain("2件を合算");
    expect(groups[0].querySelectorAll(".reservation")).toHaveLength(2);
  });

  it("全部実行すると残高が足りない口座と、一覧にない口座を知らせる", () => {
    const closed = { id: "999", name: "09: 解約した口座" };
    open({
      reservations: [
        reservation("a", { amount: 100_000 }),
        reservation("b", { amount: 30_000 }),
        reservation("c", { from: savings, to: closed, amount: 100 }),
      ],
    });

    const issues = [...root.querySelectorAll(".reservation-issues li")].map(
      (issue) => issue.textContent,
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain("01: お財布 が608円足りません");
    expect(issues[1]).toContain("09: 解約した口座 は、いまの口座の一覧にありません");
  });

  it("予約に困ることがなければ、何も知らせない", () => {
    open({ reservations: [reservation("a")] });

    expect(root.querySelector(".reservation-issues")).toBeNull();
  });

  it("未実行の予約を済みにできる", () => {
    const { onMarkReservations } = open({ reservations: [reservation("a")] });

    root.querySelector<HTMLButtonElement>("button.done-reservation")!.click();

    expect(onMarkReservations.mock.calls).toStrictEqual([[["a"], "done"]]);
  });

  it("削除は確かめてから行う", () => {
    const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(false);
    const { onMarkReservations } = open({ reservations: [reservation("a")] });
    const remove = root.querySelector<HTMLButtonElement>("button.delete-reservation")!;

    remove.click();
    expect(onMarkReservations).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    remove.click();
    expect(onMarkReservations.mock.calls).toStrictEqual([[["a"], "deleted"]]);
  });

  it("済んだ予約は畳んで新しい順に置き、未実行へ戻せる。削除した予約は出さない", () => {
    const { onMarkReservations } = open({
      reservations: [
        reservation("old", { state: "done", updatedAt: 10, memo: "先に済んだ" }),
        reservation("new", { state: "done", updatedAt: 20, memo: "後に済んだ" }),
        reservation("gone", { state: "deleted", memo: "消した予約" }),
      ],
    });
    const done = root.querySelector<HTMLDetailsElement>("details.reservation-done")!;

    expect(done.open).toBe(false);
    expect(done.querySelector("summary")!.textContent).toBe("済み 2件");
    const rows = [...done.querySelectorAll(".reservation")].map((row) => row.textContent);
    expect(rows.map((text) => text.includes("後に済んだ"))).toStrictEqual([true, false]);
    expect(root.textContent).not.toContain("消した予約");

    done.querySelector<HTMLButtonElement>("button.reopen-reservation")!.click();
    expect(onMarkReservations.mock.calls).toStrictEqual([[["new"], "pending"]]);
  });

  it("口座がまだ1つもなければ、書く欄の代わりに理由を出す", () => {
    open({
      snapshots: [],
      statements: [
        { entryNumber: "1", valueDate: "2026-07-24", amount: 1, balance: 1, remark: "" },
      ],
    });

    expect(root.querySelector(".reservation-form")).toBeNull();
    expect(root.querySelector(".reservations")!.textContent).toContain("残高を記録すると");
  });

  describe("狭い幅", () => {
    beforeEach(() => usePhone());
    afterEach(useWideScreen);

    it("下部バーから開け、横にはみ出さず、操作は44px以上で押せる", () => {
      const memo = "とても長い用途のメモ".repeat(5);
      render(root, data({ reservations: [reservation("a", { memo })] }));
      tabNamed("予約", ".bottom-tab").click();

      expect(visible(root.querySelector(".reservation-form")!)).toBe(true);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
      const controls = root.querySelectorAll(
        ".reservations button, .reservations select, .reservations input",
      );
      const heights = [...controls].map((control) => control.getBoundingClientRect().height);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    });
  });
});
