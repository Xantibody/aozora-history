import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore } from "./infrastructure/storage.ts";
import type { Reservation } from "./domain/reservation.ts";
import type { StorageArea } from "./infrastructure/storage.ts";
import { setupContentScript } from "./content-script.ts";

function fakeStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: (key) => Promise.resolve(data.has(key) ? { [key]: data.get(key) } : {}),
    set: (items) => {
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
      return Promise.resolve();
    },
  };
}

const wallet = { id: "133331", name: "01: お財布" };
const savings = { id: "133332", name: "02: 積立" };
const bills = { id: "133805", name: "03: 支払い箱" };

const options = [wallet, savings, bills]
  .map(({ id, name }) => `<option value="${id}">${name}</option>`)
  .join("");

const formHtml = `
<div class="exchange-accounts">
  <div class="panel"><select class="from">${options}</select></div>
  <div class="panel">
    <select class="to">${options}</select>
    <input type="text" class="num input-amount">
  </div>
</div>
<button id="sp-account-account-to-account-confirm" type="button">確認</button>`;

const modalHtml = `
<div class="modal">
  <div class="confirm-info">
    <button id="sp-account-account-to-account-execute" type="button">実行</button>
  </div>
  <div class="confirm-info" style="display: none;">
    <p>つかいわけ口座の振替が完了しました。</p>
    <button id="sp-account-account-to-account-close" type="button">閉じる</button>
  </div>
</div>`;

const PANEL = "#aozora-history-reservations";

const COMMENT_PANEL = "#aozora-history-comment";

const prompt = (): HTMLElement | null => document.querySelector<HTMLElement>(COMMENT_PANEL);
const choices = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(`${COMMENT_PANEL} button.settled-choice`),
];

/** 実サイトの閉じるボタンはモーダルをその場で外す */
function closeModal(): void {
  document.querySelector<HTMLElement>("#sp-account-account-to-account-close")!.click();
  document.querySelector(".modal")!.remove();
}

describe("振替ページの予約パネル", () => {
  let store: HistoryStore | null = null;
  let teardown: (() => void) | null = null;
  /** 実サイト(Vue)のように、イベントで受け取った入力だけを覚える */
  let site: { model: Record<string, string>; confirmed: number } | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    site = { model: {}, confirmed: 0 };
    let tick = 0;
    store = new HistoryStore(fakeStorage(), () => {
      tick += 1;
      return tick;
    });
    teardown = setupContentScript(document, store, { now: () => 42 });
  });

  afterEach(() => {
    teardown!();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function openForm(): Promise<void> {
    document.body.innerHTML = formHtml;
    const [from, to] = document.querySelectorAll("select");
    const amount = document.querySelector<HTMLInputElement>("input.input-amount")!;
    from.addEventListener("change", () => {
      site!.model.from = from.value;
    });
    to.addEventListener("change", () => {
      site!.model.to = to.value;
    });
    amount.addEventListener("input", () => {
      site!.model.amount = amount.value;
    });
    document
      .querySelector("#sp-account-account-to-account-confirm")!
      .addEventListener("click", () => {
        site!.confirmed += 1;
      });
    await vi.runAllTimersAsync();
  }

  const panel = (): HTMLElement | null => document.querySelector<HTMLElement>(PANEL);
  const rows = (): string[] =>
    [...document.querySelectorAll(`${PANEL} .reservation`)].map((row) => row.textContent);

  async function pressFill(index = 0): Promise<void> {
    document.querySelectorAll<HTMLButtonElement>(`${PANEL} button.fill`)[index].click();
    await vi.runAllTimersAsync();
  }

  /** 銀行の画面で人が「確認」「実行」を押し、完了表示が出るところまで */
  async function execute(): Promise<void> {
    document.querySelector<HTMLElement>("#sp-account-account-to-account-confirm")!.click();
    document.body.insertAdjacentHTML("beforeend", modalHtml);
    await vi.advanceTimersByTimeAsync(0);
    const [confirmStep, completeStep] = document.querySelectorAll<HTMLElement>(".confirm-info");
    confirmStep.style.display = "none";
    completeStep.style.display = "";
    await vi.runAllTimersAsync();
  }

  async function states(): Promise<Reservation["state"][]> {
    const reservations = await store!.reservations.load();
    return reservations.map(({ state }) => state);
  }

  it("予約がなければ出さない", async () => {
    await openForm();

    expect(panel()).toBeNull();
  });

  it("振替フォームのないページでは出さない", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "" });
    document.body.innerHTML = "<p>別のページ</p>";
    await vi.runAllTimersAsync();

    expect(panel()).toBeNull();
  });

  it("内容を見せて尋ねるだけで、押されるまで何も入力しない", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "旅行" });

    await openForm();

    expect(panel()!.textContent).toContain("予約した移動を入力しますか？");
    expect(rows()).toStrictEqual(["01: お財布 → 02: 積立5,000円旅行入力する"]);
    expect(site!.model).toStrictEqual({});
    expect(document.querySelector<HTMLInputElement>("input.input-amount")!.value).toBe("");
  });

  it("口座名の横に、ダッシュボードと同じ並びで決めた口座の色を付ける", async () => {
    const accounts = [
      { ...wallet, balance: 1 },
      { ...savings, balance: 1 },
      { ...bills, balance: 1 },
    ];
    await store!.recordSnapshot({ takenAt: 1, updatedAt: null, accounts });
    await store!.reservations.add({ from: savings, to: bills, amount: 5000, memo: "" });

    await openForm();

    const dots = [...document.querySelectorAll(`${PANEL} .dot`)];
    expect(dots.map((dot) => getComputedStyle(dot).backgroundColor)).toStrictEqual([
      "rgb(213, 94, 0)",
      "rgb(0, 158, 115)",
    ]);
    expect(dots.every((dot) => dot.getBoundingClientRect().width > 0)).toBe(true);
    expect(rows()).toStrictEqual(["02: 積立 → 03: 支払い箱5,000円入力する"]);
  });

  it("いまの一覧にない口座には、別の口座と取り違える色を付けない", async () => {
    await store!.reservations.add({ from: savings, to: bills, amount: 5000, memo: "" });

    await openForm();

    expect(panel()!.querySelector(".dot")).toBeNull();
  });

  it("「入力する」でサイトが受け取れる形で入力し、「確認」は押さない", async () => {
    await store!.reservations.add({ from: savings, to: bills, amount: 12_000, memo: "" });
    await openForm();

    await pressFill();

    expect(site!.model).toStrictEqual({ from: savings.id, to: bills.id, amount: "12000" });
    expect(panel()!.querySelector(".status")!.textContent).toContain("入力しました");
    expect(site!.confirmed).toBe(0);
    await expect(states()).resolves.toStrictEqual(["pending"]);
  });

  it("同じ口座の組の予約は合算して1回で入力する", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "旅行" });
    await store!.reservations.add({ from: wallet, to: savings, amount: 3000, memo: "" });
    await openForm();

    expect(rows()).toStrictEqual(["01: お財布 → 02: 積立8,000円2件を合算 · 旅行入力する"]);
    await pressFill();

    expect(site!.model.amount).toBe("8000");
  });

  it("「あとで」で閉じ、振替ページを開き直すとまた出す", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "" });
    await openForm();

    panel()!.querySelector<HTMLButtonElement>("button.later")!.click();
    await vi.runAllTimersAsync();
    expect(panel()).toBeNull();

    document.body.innerHTML = "";
    await vi.runAllTimersAsync();
    await openForm();
    expect(panel()).not.toBeNull();
  });

  it("口座が選択肢になければ、途中まで入れずに知らせる", async () => {
    await store!.reservations.add({
      from: wallet,
      to: { id: "999", name: "09: 解約した口座" },
      amount: 5000,
      memo: "",
    });
    await openForm();

    await pressFill();

    expect(site!.model).toStrictEqual({});
    expect(panel()!.querySelector(".status")!.textContent).toContain("入力できませんでした");
  });

  it("合わせて銀行の金額欄に入りきらない額は、途中まで入れずに知らせる", async () => {
    const most = 999_999_999_999_999;
    await store!.reservations.add({ from: wallet, to: savings, amount: most, memo: "" });
    await store!.reservations.add({ from: wallet, to: savings, amount: 1, memo: "" });
    await openForm();

    await pressFill();

    expect(site!.model).toStrictEqual({});
    expect(panel()!.querySelector(".status")!.textContent).toContain("入力できませんでした");
  });

  it("サイトが入力を消したら、入力できたと言わない", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "" });
    await openForm();
    const amount = document.querySelector<HTMLInputElement>("input.input-amount")!;
    amount.addEventListener("change", () => {
      amount.value = "";
    });

    await pressFill();

    expect(panel()!.querySelector(".status")!.textContent).toContain("入力できませんでした");
  });

  it("見せた後に別の画面で片づいた予約は、入力せずに一覧を直す", async () => {
    await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "" });
    await store!.reservations.add({ from: wallet, to: bills, amount: 700, memo: "" });
    await openForm();
    const [first] = await store!.reservations.load();
    await store!.reservations.mark([first.id], "done");

    await pressFill();

    expect(site!.model).toStrictEqual({});
    expect(rows()).toStrictEqual(["01: お財布 → 03: 支払い箱700円入力する"]);
    expect(panel()!.querySelector(".status")!.textContent).toContain("予約が変わっていた");
  });

  describe("振替が完了したとき", () => {
    beforeEach(async () => {
      await store!.reservations.add({ from: wallet, to: savings, amount: 5000, memo: "旅行" });
      await store!.reservations.add({ from: wallet, to: savings, amount: 3000, memo: "食費" });
      await store!.reservations.add({ from: wallet, to: bills, amount: 700, memo: "" });
      await openForm();
    });

    /** 「入力する」の後、人が金額を直して実行する */
    async function executeAmount(amount: string): Promise<void> {
      await pressFill();
      document.querySelector<HTMLInputElement>("input.input-amount")!.value = amount;
      await execute();
    }

    async function choose(index: number): Promise<void> {
      choices()[index].click();
      await vi.runAllTimersAsync();
    }

    it("入力した予約を済みにし、メモを振替のコメントに残す", async () => {
      await pressFill();
      await execute();

      await expect(states()).resolves.toStrictEqual(["done", "done", "pending"]);
      await expect(store!.loadComments()).resolves.toMatchObject({
        "transfer:42": { text: "旅行、食費" },
      });
      expect(prompt()!.textContent).toContain("予約2件を済みにしました");
      expect(prompt()!.querySelector("input")!.value).toBe("旅行、食費");
      expect(choices()).toStrictEqual([]);
    });

    it("確認・完了の表示とコメント欄に場所を譲り、閉じたら残りの予約を出す", async () => {
      await pressFill();
      await execute();
      expect(panel()!.checkVisibility()).toBe(false);

      closeModal();
      await vi.runAllTimersAsync();
      expect(panel()!.checkVisibility()).toBe(false);

      document.querySelector<HTMLButtonElement>("#aozora-history-comment button.close")!.click();
      await vi.runAllTimersAsync();
      expect(panel()!.checkVisibility()).toBe(true);
      expect(rows()).toStrictEqual(["01: お財布 → 03: 支払い箱700円入力する"]);
    });

    it("入力した後に予約が増えても、入力したぶんだけを済みにする", async () => {
      await pressFill();
      await store!.reservations.add({ from: wallet, to: savings, amount: 100, memo: "" });
      await execute();

      await expect(states()).resolves.toStrictEqual(["done", "done", "pending", "pending"]);
    });

    it("入力した後に別の画面で片づいた予約は、いまある同じ内容の予約に譲る", async () => {
      await pressFill();
      const [first, second] = await store!.reservations.load();
      await store!.reservations.mark([first.id, second.id], "deleted");
      await store!.reservations.add({ from: wallet, to: savings, amount: 8000, memo: "新しい" });

      await execute();

      await expect(states()).resolves.toStrictEqual(["deleted", "deleted", "pending", "done"]);
      expect(prompt()!.textContent).toContain("予約1件を済みにしました");
      expect(prompt()!.querySelector("input")!.value).toBe("新しい");
    });

    it("入力したまま離れた振替ページを開き直したら、前の入力は覚えておかない", async () => {
      await pressFill();
      document.body.innerHTML = "";
      await vi.runAllTimersAsync();
      await store!.reservations.add({ from: wallet, to: savings, amount: 1000, memo: "" });
      await openForm();

      // いまの合計は9,000円。8,000円は前に入力した額と同じだが、手で入れたもの
      document.querySelector<HTMLSelectElement>("select.to")!.value = savings.id;
      document.querySelector<HTMLInputElement>("input.input-amount")!.value = "8000";
      await execute();

      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending", "pending"]);
      expect(choices()).toHaveLength(3);
    });

    it("金額を直して実行したら、勝手には済みにせず、同じ口座の予約から選んでもらう", async () => {
      await executeAmount("4999");

      await expect(store!.loadTransfers()).resolves.toHaveLength(1);
      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending"]);
      expect(prompt()!.textContent).toContain("この振替で済んだ予約は？");
      expect(choices().map((choice) => choice.textContent)).toStrictEqual([
        "5,000円 旅行",
        "3,000円 食費",
      ]);
    });

    it("選んだ予約はすぐ済みになり、メモがコメントに残り、一覧から消える", async () => {
      await executeAmount("4999");

      await choose(0);
      expect(choices()[0].getAttribute("aria-pressed")).toBe("true");
      await expect(states()).resolves.toStrictEqual(["done", "pending", "pending"]);
      await expect(store!.loadComments()).resolves.toMatchObject({
        "transfer:42": { text: "旅行" },
      });

      closeModal();
      prompt()!.querySelector<HTMLButtonElement>("button.close")!.click();
      await vi.runAllTimersAsync();
      expect(rows()).toStrictEqual([
        "01: お財布 → 02: 積立3,000円食費入力する",
        "01: お財布 → 03: 支払い箱700円入力する",
      ]);
    });

    it("選び間違えたら、もう一度押すと未実行に戻る", async () => {
      await executeAmount("4999");

      await choose(0);
      await choose(1);
      expect(prompt()!.querySelector("input")!.value).toBe("旅行、食費");
      await choose(0);

      await expect(states()).resolves.toStrictEqual(["pending", "done", "pending"]);
      expect(prompt()!.querySelector("input")!.value).toBe("食費");
    });

    it("自分で書いたコメントは、予約を選んでも書き換えない", async () => {
      await executeAmount("4999");
      prompt()!.querySelector("input")!.value = "自分のメモ";

      await choose(0);

      expect(prompt()!.querySelector("input")!.value).toBe("自分のメモ");
    });

    it("選んだ後に誤記録として取り消したら、選んだ予約だけを未実行に戻す", async () => {
      vi.spyOn(globalThis, "confirm").mockReturnValue(true);
      await executeAmount("4999");
      await choose(0);
      const [, second] = await store!.reservations.load();
      await store!.reservations.mark([second.id], "done");

      prompt()!.querySelector<HTMLButtonElement>("button.undo")!.click();
      await vi.runAllTimersAsync();

      await expect(states()).resolves.toStrictEqual(["pending", "done", "pending"]);
    });

    it("予約を選んだ直後に取り消しても、記録のない予約だけが済みで残らない", async () => {
      vi.spyOn(globalThis, "confirm").mockReturnValue(true);
      await executeAmount("4999");

      choices()[0].click();
      document.querySelector<HTMLButtonElement>(`${COMMENT_PANEL} button.undo`)!.click();
      await vi.runAllTimersAsync();
      // 選んだことの保存が終わるまで、取り消しは受け付けない
      await expect(store!.loadTransfers()).resolves.toHaveLength(1);
      await expect(states()).resolves.toStrictEqual(["done", "pending", "pending"]);

      document.querySelector<HTMLButtonElement>(`${COMMENT_PANEL} button.undo`)!.click();
      await vi.runAllTimersAsync();
      await expect(store!.loadTransfers()).resolves.toStrictEqual([]);
      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending"]);
    });

    it("同じ口座の予約がない振替では、予約のことを尋ねない", async () => {
      document.querySelector<HTMLSelectElement>("select.from")!.value = savings.id;
      document.querySelector<HTMLSelectElement>("select.to")!.value = bills.id;
      document.querySelector<HTMLInputElement>("input.input-amount")!.value = "10";
      await execute();

      expect(prompt()!.textContent).toContain("振替を記録しました");
      expect(choices()).toStrictEqual([]);
      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending"]);
    });

    it("手で入力した振替でも、同じ内容の予約があれば済みにする", async () => {
      document.querySelector<HTMLSelectElement>("select.to")!.value = bills.id;
      document.querySelector<HTMLInputElement>("input.input-amount")!.value = "700";
      await execute();

      await expect(states()).resolves.toStrictEqual(["pending", "pending", "done"]);
    });

    it("誤記録として取り消したら、予約を未実行に戻す", async () => {
      vi.spyOn(globalThis, "confirm").mockReturnValue(true);
      await pressFill();
      await execute();

      document.querySelector<HTMLButtonElement>("#aozora-history-comment button.undo")!.click();
      await vi.runAllTimersAsync();

      await expect(store!.loadTransfers()).resolves.toStrictEqual([]);
      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending"]);
      expect(rows()).toStrictEqual([
        "01: お財布 → 02: 積立8,000円2件を合算 · 旅行、食費入力する",
        "01: お財布 → 03: 支払い箱700円入力する",
      ]);
    });

    it("セッションが切れて成立しなかった振替では済みにしない", async () => {
      await pressFill();
      document.body.insertAdjacentHTML(
        "beforeend",
        "<div>セッションの有効期限が切れました。</div>",
      );
      await execute();

      await expect(states()).resolves.toStrictEqual(["pending", "pending", "pending"]);
    });
  });
});
