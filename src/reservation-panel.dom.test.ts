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

    it("入力した予約を済みにし、メモを振替のコメントに残す", async () => {
      await pressFill();
      await execute();

      await expect(states()).resolves.toStrictEqual(["done", "done", "pending"]);
      await expect(store!.loadComments()).resolves.toMatchObject({
        "transfer:42": { text: "旅行、食費" },
      });
      const prompt = document.querySelector("#aozora-history-comment")!;
      expect(prompt.textContent).toContain("予約2件を済みにしました");
      expect(prompt.querySelector("input")!.value).toBe("旅行、食費");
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

    it("金額を直して実行したら、済みにしない", async () => {
      await pressFill();
      document.querySelector<HTMLInputElement>("input.input-amount")!.value = "4999";
      await execute();

      await expect(store!.loadTransfers()).resolves.toHaveLength(1);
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
