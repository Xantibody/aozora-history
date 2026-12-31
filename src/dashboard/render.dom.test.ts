import {
  ACHROMATIC_LIMIT,
  chroma,
  data,
  dotColor,
  ink,
  lightness,
  minGap,
  render,
  rightEdge,
  shortDateTime,
  snapshots,
  statements,
  swipe,
  transfers,
  visible,
} from "./render.fixture.ts";
import type { BalanceSnapshot, TransferRecord } from "../domain/ledger.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePhone, useWideScreen } from "./screen.fixture.ts";
import type { DashboardData } from "./render.ts";
import type { RegularTransferSetting } from "../domain/regular-transfer.ts";
import type { StatementEntry } from "../domain/statement.ts";
import type { SyncConfig } from "../infrastructure/r2client.ts";

/** when に起きた、R2側の障害による同期の失敗 */
function failureAt(when: number): NonNullable<DashboardData["syncFailure"]> {
  return {
    at: when,
    summary: "R2への保存に失敗: R2側の障害",
    detail: "PUT https://abc.r2.cloudflarestorage.com/b/k.json -> HTTP 503",
  };
}

describe("renderDashboard", () => {
  const root = document.createElement("div");

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
  });

  function clickTab(label: string): void {
    [...root.querySelectorAll<HTMLButtonElement>(".view-tab")]
      .find((tab) => tab.textContent === label)!
      .click();
  }

  /** 期間の絞り込みを外して全期間にする(既定は当月) */
  function clearPeriod(): void {
    root.querySelector<HTMLButtonElement>(".period-clear")!.click();
  }

  function clickChip(label: string): void {
    [...root.querySelectorAll<HTMLButtonElement>(".log-filters button")]
      .find((chip) => chip.textContent === label)!
      .click();
  }

  function clickAccountChip(name: string): void {
    [...root.querySelectorAll<HTMLButtonElement>(".account-chip")]
      .find((chip) => chip.querySelector(".chip-name")?.textContent === name)!
      .click();
  }

  it("記録がなければ空状態を表示する", () => {
    render(root, data({ snapshots: [], transfers: [] }));

    expect(root.textContent).toContain("まだ記録がありません");
    expect(root.querySelector("button.settings-button")).not.toBeNull();
  });

  describe("空の理由を言い分ける", () => {
    function setMonth(value: string): void {
      const input = root.querySelector<HTMLInputElement>('input[name="period-month"]')!;
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    // 記録があるのに「まだ記録がありません」と出すと、取り込みが止まったと読める。
    // 既定が当月なので、毎月1日はどのページもこの状態になる
    it("選んだ月に記録が無いだけなら、月を名指しする", () => {
      render(root);

      setMonth("2026-06");

      expect(root.querySelector(".log .empty")!.textContent).toBe("6月の記録はありません");
    });

    it("日付で絞ったときは期間が理由だと分かる", () => {
      render(root);
      root.querySelector<HTMLButtonElement>(".period-detail-toggle")!.click();
      const from = root.querySelector<HTMLInputElement>('input[name="period-from"]')!;
      from.value = "2026-09-01";
      from.dispatchEvent(new Event("change", { bubbles: true }));

      expect(root.querySelector(".log .empty")!.textContent).toBe("この期間の記録はありません");
    });

    it("絞り込みで0件になったときは絞り込みが理由だと分かる", () => {
      render(root, data({ transfers: [] }));

      clearPeriod();
      clickChip("振替");

      expect(root.querySelector(".log .empty")!.textContent).toBe(
        "この絞り込みに合う記録はありません",
      );
    });

    it("残高ページの口座カードも同じように言い分ける", () => {
      render(root);
      clickTab("残高");

      setMonth("2026-06");

      expect(root.querySelector(".accounts .empty")!.textContent).toBe("6月の記録はありません");
    });

    it("残高スナップショットの一覧も同じように言い分ける", () => {
      render(root);
      clickTab("残高");

      setMonth("2026-06");

      expect(root.querySelector(".snapshots .empty")!.textContent).toBe("6月の記録はありません");
    });
  });

  describe("ヘッダー", () => {
    it("ログでは合計を文脈として1行に圧縮する(面を持たせない)", () => {
      render(root);

      expect(root.querySelector(".account-strip .total-balance")!.textContent).toBe("484,381円");
    });

    it("残高では合計を大きく出し、期間と増減を添える", () => {
      render(root, data());
      clickTab("残高");

      const summary = root.querySelector(".total-summary")!;
      expect(summary.textContent).toContain("合計残高 · 7月");
      expect(summary.querySelector(".total-delta")!.textContent).toBe("+267,469円");
      expect(summary.querySelector(".total-balance")!.textContent).toBe("484,381円");
    });

    it("ログと残高で同じ合計・同じ増減を出す(単位まで揃える)", () => {
      render(root);

      const strip = root.querySelector(".account-strip")!;
      const stripTotal = strip.querySelector(".total-balance")!.textContent;
      const stripDelta = strip.querySelector(".total-delta")!.textContent;
      clickTab("残高");

      const summary = root.querySelector(".total-summary")!;
      expect(stripTotal).toBe(summary.querySelector(".total-balance")!.textContent);
      expect(stripDelta).toBe(summary.querySelector(".total-delta")!.textContent);
    });

    describe("テーマ切り替え", () => {
      afterEach(useWideScreen);

      function themeButton(): HTMLButtonElement {
        return root.querySelector<HTMLButtonElement>("button.theme-button")!;
      }

      it("いま選んでいるテーマを文字で示す(アイコンだけにしない)", () => {
        render(root, data({ theme: "dark" }));

        expect(themeButton().getAttribute("aria-label")).toBe("テーマ: ダーク");
      });

      it("押すたびに システム → ライト → ダーク と巡る", () => {
        const { onChangeTheme } = render(root, data({ theme: "system" }));

        themeButton().click();

        expect(onChangeTheme).toHaveBeenCalledWith("light");
      });

      it("狭い幅でも隠さない(下部バーに他の入口がない)", async () => {
        await usePhone();
        render(root);

        expect(visible(themeButton())).toBe(true);
      });
    });

    it("開いたときは当月を表示する", () => {
      render(root, data());

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe(
        "2026-07",
      );
    });

    it("月ナビはヘッダーの1段目に置く(独立した段を作らない)", () => {
      render(root);

      expect(root.querySelector(".dashboard-header .period")).not.toBeNull();
      expect(root.querySelector("main .period")).toBeNull();
    });

    it("月を空にすると全期間に戻る", () => {
      render(root, data());
      clickTab("残高");

      const input = root.querySelector<HTMLInputElement>('input[name="period-month"]')!;
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect(root.querySelector(".total-summary")!.textContent).toContain("全期間");
    });
  });

  describe("口座の色", () => {
    /** ログの「A → B」の行から、口座名とドットの色の組を集める */
    function coloredNames(): Map<string, string> {
      const pairs = new Map<string, string>();
      for (const label of root.querySelectorAll(".log-title .account-name")) {
        const dot = label.querySelector(".dot");
        if (dot !== null) {
          pairs.set(label.textContent ?? "", dotColor(dot));
        }
      }
      return pairs;
    }

    it("口座ごとに違う色を割り当てる(並び順で決めるのでぶつからない)", () => {
      render(root, data());

      const byName = coloredNames();
      expect(byName.size).toBeGreaterThan(1);
      expect(new Set(byName.values()).size).toBe(byName.size);
    });

    it("同じ口座には残高ページでも同じ色を使う", () => {
      render(root, data());
      const wallet = coloredNames().get("01: お財布");
      clickTab("残高");

      const card = [...root.querySelectorAll(".workspace-card")].find((node) =>
        node.textContent?.includes("01: お財布"),
      )!;

      expect(dotColor(card.querySelector(".dot")!)).toBe(wallet);
    });
  });

  describe("タブ", () => {
    it("初期表示はログタブで、role/aria-selectedを付ける", () => {
      render(root);

      expect(root.querySelector(".view-tabs")!.getAttribute("role")).toBe("tablist");
      const active = root.querySelector(".view-tab.active")!;
      expect(active.textContent).toBe("ログ");
      expect(active.getAttribute("role")).toBe("tab");
      expect(active.getAttribute("aria-selected")).toBe("true");
      expect(root.querySelector(".log")).not.toBeNull();
    });

    it("残高ページには口座カードと推移をまとめて置く", () => {
      render(root);

      clickTab("残高");

      expect(root.querySelector(".accounts")).not.toBeNull();
      expect(root.querySelector(".history")).not.toBeNull();
      expect(root.querySelector(".log")).toBeNull();
    });

    it("タブはログ・残高・予約の3つだけ", () => {
      render(root);

      expect([...root.querySelectorAll(".view-tab")].map((tab) => tab.textContent)).toStrictEqual([
        "ログ",
        "残高",
        "予約",
      ]);
    });

    it("タブを切り替えてもフォーカスは選んだタブに残る", () => {
      render(root);

      const tab = [...root.querySelectorAll<HTMLButtonElement>(".view-tab")].find(
        (candidate) => candidate.textContent === "残高",
      )!;
      tab.focus();
      tab.click();

      const nowActive = root.querySelector(".view-tab.active")!;
      expect(nowActive.textContent).toBe("残高");
      expect(document.activeElement).toBe(nowActive);
    });
  });

  describe("ログタブ", () => {
    it("振替・外部入出金を新しい順の1本のログに表示する", () => {
      render(root);

      const rows = [...root.querySelectorAll(".log .log-row")];
      expect(rows).toHaveLength(4);
      // 2つ目のスナップショット時点の外部入出金 → 振替 5,000円 → 7/8の振替 30,000円
      expect(rows.map((row) => row.textContent)).toStrictEqual([
        expect.stringMatching(/02: 積立 → 外部[\s\S]*-5,000円/u),
        expect.stringMatching(/外部 → 03: 支払い箱[\s\S]*\+272,469円/u),
        expect.stringMatching(/01: お財布 → 02: 積立[\s\S]*5,000円/u),
        expect.stringMatching(/02: 積立 → 03: 支払い箱[\s\S]*30,000円/u),
      ]);
    });

    it("残高記録を従属行として表示する", () => {
      render(root);

      const records = [...root.querySelectorAll(".log .snapshot-row")];
      expect(records).toHaveLength(2);
      expect(records[0].textContent).toContain("記録");
      expect(records[0].textContent).toContain("残高スナップショット");
      expect(records[0].textContent).toContain("484,381円");
      expect(records[1].textContent).toContain("216,912円");
    });

    it("日付ごとに見出しを置き、外部入出金の日計を添える", () => {
      render(root);

      const headings = [...root.querySelectorAll(".log .day-heading")];
      // 7/10(外部入出金+振替+記録)、7/9(記録)、7/8(振替) の3グループ
      expect(headings).toHaveLength(3);
      const date = new Date(snapshots[1].takenAt);
      expect(headings[0].textContent).toContain(`${date.getMonth() + 1}月${date.getDate()}日`);
      // 日計は外部入出金の合計のみ。振替だけ・記録だけの日には出さない
      expect(headings[0].querySelector(".day-total")!.textContent).toBe("+267,469円");
      expect(headings[1].querySelector(".day-total")).toBeNull();
      expect(headings[2].querySelector(".day-total")).toBeNull();
    });

    it("金額の列は桁数によらず同じ幅で、行の種類によらず右端が揃う", () => {
      render(root);

      // 金額セルが可変幅だと、後続のコメント欄の位置が桁数分ずれてガタガタに見える。
      // 削除ボタンは振替行にしかないため、外部入出金行に同じ幅のスペーサーが無いと
      // 金額の右端が振替行より右へはみ出す
      const amounts = [...root.querySelectorAll<HTMLElement>(".log .log-row .amount")];
      expect(amounts.length).toBeGreaterThan(1);
      expect(new Set(amounts.map((amount) => rightEdge(amount)))).toHaveLength(1);
      expect(
        new Set(amounts.map((amount) => Math.round(amount.getBoundingClientRect().width))),
      ).toHaveLength(1);
      expect(getComputedStyle(amounts[0]).textAlign).toBe("right");
    });

    it("極性を色で分けず、符号とインクの濃淡で示す", () => {
      render(root);

      const amounts = [...root.querySelectorAll<HTMLElement>(".log .log-row .amount")];
      // 外部出金 −5,000 は控えめに、外部入金 +272,469 は濃く
      expect(ink(amounts[0])).not.toBe(ink(amounts[1]));
      expect(lightness(amounts[0])).toBeGreaterThan(lightness(amounts[1]));
      // 緑と赤で極性を語らない。無彩色に近いことを彩度で確かめる
      for (const amount of amounts) {
        expect(chroma(amount)).toBeLessThan(ACHROMATIC_LIMIT);
      }
    });

    it("1取引を1カードにし、残高記録は面を持たない従属行にする", () => {
      render(root);

      const card = root.querySelector<HTMLElement>(".log .log-row")!;
      const subordinate = root.querySelector<HTMLElement>(".log .snapshot-row")!;
      expect(getComputedStyle(card).borderTopLeftRadius).toBe("12px");
      expect(getComputedStyle(subordinate).borderTopLeftRadius).toBe("0px");
    });

    describe("記録が多いとき", () => {
      const DAY = 24 * 60 * 60 * 1000;

      /** 1日1件の振替だけを持つ台帳。ログの件数だけを増やす */
      function manyTransfers(count: number): DashboardData {
        const base = Date.UTC(2026, 6, 18, 5, 30);
        const many: TransferRecord[] = [];
        for (let index = 0; index < count; index += 1) {
          many.push({
            transferredAt: base - index * DAY,
            from: { id: "133331", name: "01: お財布" },
            to: { id: "133332", name: "02: 積立" },
            amount: 1000 + index,
          });
        }
        return data({ snapshots: [], transfers: many });
      }

      function moreButton(): HTMLButtonElement | null {
        return root.querySelector<HTMLButtonElement>(".log-more");
      }

      it("最初は直近の分だけ組み立てる(全件だと開くたびに数千行を作ることになる)", () => {
        render(root, manyTransfers(300));
        clearPeriod();

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(100);
        expect(moreButton()!.textContent).toContain("残り200件");
      });

      it("「さらに表示」で続きを継ぎ足す", () => {
        render(root, manyTransfers(300));
        clearPeriod();

        moreButton()!.click();

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(200);
      });

      it("すべて出したら「さらに表示」を消す", () => {
        render(root, manyTransfers(150));
        clearPeriod();

        moreButton()!.click();

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(150);
        expect(moreButton()).toBeNull();
      });

      it("収まる件数なら「さらに表示」を出さない", () => {
        render(root, manyTransfers(20));
        clearPeriod();

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(20);
        expect(moreButton()).toBeNull();
      });

      it("絞り込みを変えたら最初の分まで戻す(別の並びの続きを見せない)", () => {
        render(root, manyTransfers(300));
        clearPeriod();
        moreButton()!.click();

        clickChip("振替");

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(100);
      });
    });

    describe("フィルタ", () => {
      it("「振替」は振替だけを表示し、記録行も隠す", () => {
        render(root);

        clickChip("振替");

        const rows = [...root.querySelectorAll(".log .log-row")];
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain("5,000円");
        expect(rows[1].textContent).toContain("30,000円");
        expect(root.querySelectorAll(".log .snapshot-row")).toHaveLength(0);
      });

      it("「入金」は外部入金だけを表示する", () => {
        render(root);

        clickChip("入金");

        const rows = [...root.querySelectorAll(".log .log-row")];
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).toContain("+272,469円");
      });

      it("「出金」は外部出金だけを表示する", () => {
        render(root);

        clickChip("出金");

        const rows = [...root.querySelectorAll(".log .log-row")];
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).toContain("-5,000円");
      });

      it("「すべて」に戻すと全件表示する", () => {
        render(root);

        clickChip("振替");
        clickChip("すべて");

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);
        expect(root.querySelectorAll(".log .snapshot-row")).toHaveLength(2);
      });

      it("口座チップで絞り込むと関わる行だけを表示する", () => {
        render(root);

        clickAccountChip("02: 積立");

        // 積立が関わる振替2件と積立の外部出金1件。記録行は隠す
        const rows = [...root.querySelectorAll(".log .log-row")];
        expect(rows).toHaveLength(3);
        expect(root.querySelectorAll(".log .snapshot-row")).toHaveLength(0);
      });

      it("同じ口座チップをもう一度押すと絞り込みを解除する", () => {
        render(root);

        clickAccountChip("02: 積立");
        clickAccountChip("02: 積立");

        expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);
      });

      it("該当がなければ空状態を表示する", () => {
        render(root, data({ transfers: [] }));

        clickChip("振替");

        expect(root.querySelector(".log .empty")).not.toBeNull();
      });

      it("フィルタを切り替えてもフォーカスは選んだチップに残る", () => {
        render(root);

        const chip = [...root.querySelectorAll<HTMLButtonElement>(".log-filters button")].find(
          (candidate) => candidate.textContent === "振替",
        )!;
        chip.focus();
        chip.click();

        expect((document.activeElement as HTMLElement).textContent).toBe("振替");
      });
    });

    describe("メモ", () => {
      it("保存済みのメモを2段目の本文として出す(入力欄は出さない)", () => {
        const key = `transfer:${transfers[0].transferredAt}`;

        render(root, data({ comments: { [key]: { text: "積立へ移動", updatedAt: 1 } } }));

        clickChip("振替");
        const row = root.querySelector(".log .log-row")!;
        expect(row.querySelector(".memo")!.textContent).toBe("積立へ移動");
        expect(visible(row.querySelector("input.comment")!)).toBe(false);
      });

      it("メモがなければ書き込める場所だと分かる誘い文を出す", () => {
        render(root);

        clickChip("振替");
        expect(root.querySelector(".log .memo-add")!.textContent).toBe("メモを追加");
      });

      it("行をタップするとメモが入力欄に入れ替わる", () => {
        render(root);

        const row = root.querySelector<HTMLElement>(".log .log-row")!;
        const input = row.querySelector<HTMLInputElement>("input.comment")!;
        expect(visible(input)).toBe(false);

        row.querySelector<HTMLElement>(".log-title")!.click();

        expect(visible(input)).toBe(true);
        expect(visible(row.querySelector(".memo")!.firstElementChild!)).toBe(false);
      });

      it("振替のコメントを編集するとキー付きで通知する", () => {
        const { onCommentChange } = render(root);

        clickChip("振替");
        const input = root.querySelector<HTMLInputElement>(".log input.comment")!;
        input.value = "定期積立";
        input.dispatchEvent(new Event("change", { bubbles: true }));

        expect(onCommentChange).toHaveBeenCalledWith(
          `transfer:${transfers[0].transferredAt}`,
          "定期積立",
        );
      });

      it("外部入出金のコメントも編集できる", () => {
        const { onCommentChange } = render(root);

        clickChip("入金");
        const input = root.querySelector<HTMLInputElement>(".log input.comment")!;
        input.value = "給料";
        input.dispatchEvent(new Event("change", { bubbles: true }));

        expect(onCommentChange).toHaveBeenCalledWith(expect.stringMatching(/^change:/u), "給料");
      });

      it("入力欄のタップでは編集の開始を繰り返さない", () => {
        render(root);

        const row = root.querySelector<HTMLElement>(".log .log-row")!;
        row.querySelector<HTMLInputElement>("input.comment")!.click();

        expect(visible(row.querySelector("input.comment")!)).toBe(false);
      });

      it("過去のコメントを入力候補として提示する", () => {
        render(
          root,
          data({
            comments: {
              "transfer:1": { text: "家賃", updatedAt: 1 },
              "transfer:2": { text: "家賃", updatedAt: 1 },
              "change:101:3": { text: "給料", updatedAt: 1 },
            },
          }),
        );

        const input = root.querySelector<HTMLInputElement>("input.comment")!;
        const listId = input.getAttribute("list")!;
        const options = [...root.querySelectorAll(`#${listId} option`)];
        expect(options.map((option) => option.getAttribute("value"))).toStrictEqual([
          "家賃",
          "給料",
        ]);
      });

      it("コメントがなければ候補も空にする", () => {
        render(root);

        const input = root.querySelector<HTMLInputElement>("input.comment")!;
        const listId = input.getAttribute("list")!;
        expect(root.querySelectorAll(`#${listId} option`)).toHaveLength(0);
      });

      it("フィルタを切り替えてもコメントは保持して表示する", () => {
        const key = `transfer:${transfers[0].transferredAt}`;

        render(root, data({ comments: { [key]: { text: "積立へ移動", updatedAt: 1 } } }));
        clickChip("振替");
        clickChip("すべて");
        clickChip("振替");

        const input = root.querySelector<HTMLInputElement>(".log input.comment")!;
        expect(input.value).toBe("積立へ移動");
      });
    });

    describe("スワイプ削除 (モバイル)", () => {
      function transferRow(): HTMLElement {
        // 振替行だけがスワイプ削除できる(先頭2行は外部入出金)
        return [...root.querySelectorAll<HTMLElement>(".log .log-row")].find(
          (row) => row.querySelector(".swipe-delete") !== null,
        )!;
      }

      it("左に大きくスワイプすると削除パネルの分だけ行が滑る", () => {
        render(root);
        const row = transferRow();

        swipe(row, -80);

        expect(row.querySelector<HTMLElement>(".swipe-slider")!.style.transform).toBe(
          "translateX(-72px)",
        );
      });

      it("スワイプ量が小さければ元の位置に戻る", () => {
        render(root);
        const row = transferRow();

        swipe(row, -20);

        expect(row.querySelector<HTMLElement>(".swipe-slider")!.style.transform).toBe(
          "translateX(0px)",
        );
      });

      it("縦方向の動きが主ならスクロールを優先して滑らせない", () => {
        render(root);
        const row = transferRow();

        swipe(row, -80, 200);

        expect(row.querySelector<HTMLElement>(".swipe-slider")!.style.transform).not.toBe(
          "translateX(-72px)",
        );
      });

      it("削除パネルをタップし確認するとハンドラへ振替を渡す", () => {
        vi.spyOn(globalThis, "confirm").mockReturnValue(true);
        const { onDeleteTransfer } = render(root);
        const row = transferRow();

        swipe(row, -80);
        row.querySelector<HTMLButtonElement>("button.swipe-delete")!.click();

        expect(onDeleteTransfer).toHaveBeenCalledWith(transfers[0]);
      });

      it("開いた状態の行タップはパネルを閉じるだけでメモの編集を開かない", () => {
        render(root);
        const row = transferRow();

        swipe(row, -80);
        row.querySelector<HTMLElement>(".log-title")!.click();

        expect(row.querySelector<HTMLElement>(".swipe-slider")!.style.transform).toBe(
          "translateX(0px)",
        );
        expect(visible(row.querySelector("input.comment")!)).toBe(false);
      });

      it("外部入出金と残高記録の行にはスワイプ削除を付けない", () => {
        render(root);

        expect(root.querySelectorAll(".log .swipe-delete")).toHaveLength(2);
      });
    });

    describe("振替の削除", () => {
      it("削除ボタンを押し確認するとハンドラへ振替を渡す", () => {
        vi.spyOn(globalThis, "confirm").mockReturnValue(true);
        const { onDeleteTransfer } = render(root);

        root.querySelector<HTMLButtonElement>(".log button.delete-transfer")!.click();

        // 削除ボタンは振替行にだけ付くので、先頭は新しい方の振替のもの
        expect(onDeleteTransfer).toHaveBeenCalledWith(transfers[0]);
      });

      it("確認ダイアログをキャンセルしたら削除しない", () => {
        vi.spyOn(globalThis, "confirm").mockReturnValue(false);
        const { onDeleteTransfer } = render(root);

        root.querySelector<HTMLButtonElement>(".log button.delete-transfer")!.click();

        expect(onDeleteTransfer).not.toHaveBeenCalled();
      });

      it("外部入出金と残高記録には削除ボタンを付けない", () => {
        render(root);

        expect(root.querySelectorAll(".log button.delete-transfer")).toHaveLength(2);
      });
    });
  });

  describe("残高ページ · 口座カード", () => {
    function card(name: string): HTMLElement {
      return [...root.querySelectorAll<HTMLElement>(".accounts .workspace-card")].find(
        (candidate) => candidate.querySelector(".workspace-name")!.textContent!.includes(name),
      )!;
    }

    it("口座ごとのカードに残高・変動・振替・外部入出金のKPIを表示する", () => {
      render(root);
      clickTab("残高");

      const cards = root.querySelectorAll(".accounts .workspace-card");
      expect(cards).toHaveLength(3);

      const wallet = card("01: お財布");
      // 残高 129,392円、期間内変動 -5,000円(振替 -5,000円、外部 ±0円)
      expect(wallet.querySelector(".kpi-balance")!.textContent).toContain("129,392円");
      expect(wallet.querySelector(".kpi-delta")!.textContent).toContain("-5,000円");
      expect(wallet.querySelector(".kpi-transfer")!.textContent).toContain("-5,000円");
      expect(wallet.querySelector(".kpi-external")!.textContent).toContain("±0円");
    });

    it("合計に占める割合をバーで示す(スパークラインは推移パネルに一本化)", () => {
      render(root);
      clickTab("残高");

      const payments = [...root.querySelectorAll(".workspace-card")].find((node) =>
        node.textContent?.includes("03: 支払い箱"),
      )!;
      expect(payments.querySelector(".share-value")!.textContent).toBe("56.3%");
      expect(payments.querySelector("svg.workspace-sparkline")).toBeNull();
    });

    it("割合がマイナスでもバーはトラックに収める(満杯に見せない)", () => {
      const overdrawn: BalanceSnapshot[] = [
        {
          takenAt: Date.UTC(2026, 6, 10, 13, 34),
          updatedAt: null,
          accounts: [
            { id: "133331", name: "01: お財布", balance: 300_000 },
            { id: "133332", name: "02: 積立", balance: -100_000 },
          ],
        },
      ];
      render(root, data({ snapshots: overdrawn, transfers: [] }));
      clickTab("残高");

      const savings = card("02: 積立");
      const fill = savings.querySelector(".share-fill")!;
      const track = fill.parentElement!;
      expect(savings.querySelector(".share-value")!.textContent).toBe("-50.0%");
      expect(fill.getBoundingClientRect().width).toBeLessThan(
        track.getBoundingClientRect().width / 2,
      );
    });

    it("期間で絞り込むとサマリーも追随する", () => {
      render(root);
      clickTab("残高");

      const input = root.querySelector<HTMLInputElement>('input[name="period-to"]')!;
      input.value = "2026-07-09";
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect(root.querySelectorAll(".accounts .workspace-card")).toHaveLength(2);
      expect(card("01: お財布").querySelector(".kpi-balance")!.textContent).toContain("134,392円");
    });

    it("期間内にスナップショットがなければ空状態を表示する", () => {
      render(root, data({ snapshots: [] }));
      clickTab("残高");

      expect(root.querySelector(".accounts .empty")).not.toBeNull();
    });
  });

  describe("残高ページ · 推移", () => {
    it("推移パネルに折れ線と出入りの目盛りを描く", () => {
      render(root);
      clickTab("残高");

      const chart = root.querySelector(".history svg.balance-chart");
      expect(chart).not.toBeNull();
      expect(chart!.querySelector(".chart-line")).not.toBeNull();
      expect(chart!.querySelector(".chart-rug")).not.toBeNull();
    });

    it("グラフの中に文字を置かない(縮小で読めなくなり、互いに重なるため)", () => {
      render(root);
      clickTab("残高");

      const chart = root.querySelector(".history svg.balance-chart")!;
      expect(chart.querySelectorAll("text")).toHaveLength(0);
    });

    it("最新の合計と期間の両端をグラフの外に文字で出す", () => {
      render(root);
      clickTab("残高");

      // 最新の合計 129,392 + 82,520 + 272,469 = 484,381円
      expect(root.querySelector(".history .chart-latest")!.textContent).toContain("484,381円");
      const axis = root.querySelector(".history .chart-axis")!;
      expect(axis.querySelector(".chart-axis-from")!.textContent).toBe("7/9");
      expect(axis.querySelector(".chart-axis-to")!.textContent).toBe("7/10");
    });

    it("年をまたぐ期間では両端に年を添える(M/Dだけでは区別できないため)", () => {
      const older: BalanceSnapshot = {
        ...snapshots[0],
        takenAt: Date.UTC(2025, 6, 9, 13, 0),
      };
      render(root, data({ snapshots: [older, snapshots[1]], transfers: [] }));
      clearPeriod();
      clickTab("残高");

      const axis = root.querySelector(".history .chart-axis")!;
      expect(axis.querySelector(".chart-axis-from")!.textContent).toBe("2025/7/9");
      expect(axis.querySelector(".chart-axis-to")!.textContent).toBe("2026/7/10");
    });

    it("目盛りは出金元の口座色で塗る(SVGの塗りはbg-*では変わらない)", () => {
      render(root);
      clickTab("残高");

      // いちばん古い振替 (7/8) の出金元は 02: 積立。口座の並び順で2色目が付く
      const rug = root.querySelector(".history rect.chart-rug")!;
      expect(rug.getAttribute("fill")).toBe("currentColor");
      expect(dotColor(rug)).toBe("text-[#D55E00] dark:text-[#E69F00]");
    });

    it("出来事は破線と同じ数の凡例を日付付きで出す", () => {
      render(root);
      clickTab("残高");

      const lines = root.querySelectorAll(".history .chart-event");
      const items = root.querySelectorAll(".history .chart-event-item");
      expect(items).toHaveLength(lines.length);
      expect(items.length).toBeGreaterThan(0);
      expect(items[0].textContent).toContain("7/10");
      expect(items[0].textContent).toContain("03: 支払い箱");
    });

    it("記録が1件なら推移を描かない", () => {
      render(root, data({ snapshots: [snapshots[0]], transfers: [] }));
      clickTab("残高");

      expect(root.querySelector(".history svg.balance-chart")).toBeNull();
    });

    it("スナップショットを新しい順に前回比付きで一覧する", () => {
      render(root);
      clickTab("残高");

      const items = [...root.querySelectorAll(".snapshots .snapshot-item")];
      expect(items).toHaveLength(2);
      expect(items[0].textContent).toContain(shortDateTime(snapshots[1].takenAt));
      expect(items[0].querySelector(".snapshot-total")!.textContent).toBe("484,381円");
      expect(items[0].querySelector(".snapshot-diff")!.textContent).toBe("+267,469円");
      // 最古の行は比べる相手がないので前回比を出さない
      expect([
        items[1].querySelector(".snapshot-total")!.textContent,
        items[1].querySelector(".snapshot-diff"),
      ]).toStrictEqual(["216,912円", null]);
    });

    it("閉じている間は内訳を組み立てない(開かれない行のぶんだけ無駄になる)", () => {
      render(root);
      clickTab("残高");

      expect(root.querySelector(".snapshots .snapshot-detail")).toBeNull();
    });

    it("行を開くと口座ごとの内訳を表示する", () => {
      render(root);
      clickTab("残高");

      const item = root.querySelector<HTMLDetailsElement>(".snapshots .snapshot-item")!;
      item.open = true;
      item.dispatchEvent(new Event("toggle"));

      const detail = item.querySelector(".snapshot-detail")!;
      expect(detail.textContent).toContain("01: お財布");
      expect(detail.textContent).toContain("129,392円");
      expect(detail.textContent).toContain("03: 支払い箱");
      expect(detail.textContent).toContain("272,469円");
    });

    it("二度開いても内訳は1つだけ", () => {
      render(root);
      clickTab("残高");

      const item = root.querySelector<HTMLDetailsElement>(".snapshots .snapshot-item")!;
      for (const open of [true, false, true]) {
        item.open = open;
        item.dispatchEvent(new Event("toggle"));
      }

      expect(item.querySelectorAll(".snapshot-detail")).toHaveLength(1);
    });

    it("期間で絞り込むと一覧も追随する", () => {
      render(root);
      clickTab("残高");

      const input = root.querySelector<HTMLInputElement>('input[name="period-to"]')!;
      input.value = "2026-07-09";
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect(root.querySelectorAll(".snapshots .snapshot-item")).toHaveLength(1);
    });

    it("記録が多いときは直近の分だけ並べ、続きは足せるようにする", () => {
      const DAY = 24 * 60 * 60 * 1000;
      const base = Date.UTC(2026, 6, 18, 5, 30);
      const many: BalanceSnapshot[] = [];
      for (let index = 0; index < 300; index += 1) {
        many.push({
          takenAt: base - (300 - index) * DAY,
          updatedAt: null,
          accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 + index }],
        });
      }
      render(root, data({ snapshots: many, transfers: [] }));
      clearPeriod();
      clickTab("残高");

      expect(root.querySelectorAll(".snapshots .snapshot-item")).toHaveLength(100);
      root.querySelector<HTMLButtonElement>(".snapshots .list-more")!.click();
      expect(root.querySelectorAll(".snapshots .snapshot-item")).toHaveLength(200);
    });

    it("いちばん新しい記録を先頭に置く(打ち切っても最新から読める)", () => {
      render(root);
      clickTab("残高");

      const first = root.querySelector(".snapshots .snapshot-item")!;
      expect(first.textContent).toContain(shortDateTime(snapshots[1].takenAt));
    });
  });

  describe("残高ページ · 推移 (記録が多いとき)", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const base = Date.UTC(2026, 6, 18, 5, 30);

    function denseData(count: number): DashboardData {
      const dense: BalanceSnapshot[] = [];
      const moves: TransferRecord[] = [];
      for (let index = 0; index < count; index += 1) {
        const takenAt = base - (count - 1 - index) * DAY;
        dense.push({
          takenAt,
          updatedAt: null,
          accounts: [
            { id: "133331", name: "01: お財布", balance: 100_000 + index * 1000 },
            { id: "133332", name: "02: 積立", balance: 50_000 },
          ],
        });
        moves.push({
          transferredAt: takenAt - 1000,
          from: { id: "133331", name: "01: お財布" },
          to: { id: "133332", name: "02: 積立" },
          amount: 1000 + index,
        });
      }
      return data({ snapshots: dense, transfers: moves });
    }

    /** SVGの座標属性。jsdomはレイアウトを持たないため、属性値で間隔を測る */
    function xs(selector: string): number[] {
      return [...root.querySelectorAll(`.history ${selector}`)].map((node) =>
        Number(node.getAttribute("cx") ?? node.getAttribute("x")),
      );
    }

    it("点が密集したら途中のマーカーを間引く(潰れて線が読めなくなるため)", () => {
      render(root, denseData(200));
      clearPeriod();
      clickTab("残高");

      const points = xs("circle.chart-point");
      expect(points.length).toBeLessThan(200);
      expect(minGap(points)).toBeGreaterThanOrEqual(8);
    });

    it("目盛り帯も同じ位置に重ねず、いちばん大きいものを残す", () => {
      render(root, denseData(400));
      clearPeriod();
      clickTab("残高");

      const rug = xs("rect.chart-rug");
      expect(rug.length).toBeLessThan(400);
      expect(minGap(rug)).toBeGreaterThanOrEqual(3);
    });

    it("当たり判定も見えているマーカーの数に合わせる(重ねても隣を選べない)", () => {
      render(root, denseData(200));
      clearPeriod();
      clickTab("残高");

      const hits = root.querySelectorAll(".history circle.chart-hit");
      const markers = root.querySelectorAll(".history circle.chart-point");
      expect(hits).toHaveLength(markers.length + 1);
    });

    it("終端のマーカーは間引かず、必ず最新の位置に残す", () => {
      render(root, denseData(200));
      clearPeriod();
      clickTab("残高");

      const end = root.querySelector(".history circle.chart-end")!;
      expect(Number(end.getAttribute("cx"))).toBeCloseTo(632, 0);
    });
  });

  describe("推移とログの連動", () => {
    function pickPoints(count: number): void {
      const hits = [...root.querySelectorAll<SVGElement>(".history .chart-hit")];
      for (const hit of hits.slice(0, count)) {
        hit.dispatchEvent(new Event("click", { bubbles: true }));
      }
    }

    it("点を2つ選ぶと区間になり、増減を出す", () => {
      render(root);
      clickTab("残高");

      pickPoints(2);

      expect(root.querySelector(".history .chart-span")).not.toBeNull();
      expect(root.querySelector(".span-total")!.textContent).toContain("この区間");
    });

    it("選ぶ前は選び方を案内する", () => {
      render(root);
      clickTab("残高");

      expect(root.querySelector(".span-summary")!.textContent).toContain("点を2つ選ぶ");
    });

    it("「この区間をログで見る」でログへ移り、区間チップを出す", () => {
      render(root);
      clickTab("残高");
      pickPoints(2);

      root.querySelector<HTMLButtonElement>(".span-open")!.click();

      expect(root.querySelector(".log")).not.toBeNull();
      expect(root.querySelector(".span-chip")!.textContent).toContain("区間で絞り込み中");
    });

    it("区間チップの×で絞り込みを解除する", () => {
      render(root);
      clickTab("残高");
      pickPoints(2);
      root.querySelector<HTMLButtonElement>(".span-open")!.click();

      root.querySelector<HTMLButtonElement>(".span-clear")!.click();

      expect(root.querySelector(".span-chip")).toBeNull();
    });

    it("区間チップ本体を押すと残高ページへ戻る", () => {
      render(root);
      clickTab("残高");
      pickPoints(2);
      root.querySelector<HTMLButtonElement>(".span-open")!.click();

      root.querySelector<HTMLButtonElement>(".span-back")!.click();

      expect(root.querySelector(".history")).not.toBeNull();
    });

    it("区間の外の記録はログに出さない", () => {
      render(root);
      clickTab("残高");
      // 1点だけ選ぶと、その1点だけの区間になる
      pickPoints(1);
      const before = root.querySelectorAll(".log .log-row").length;
      root.querySelector<HTMLButtonElement>(".view-tab")!.click();

      expect(root.querySelectorAll(".log .log-row").length).toBeLessThan(before + 4);
    });
  });

  describe("期間フィルタ", () => {
    function setPeriod(name: "period-from" | "period-to", value: string): void {
      const input = root.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function setMonth(value: string): void {
      const input = root.querySelector<HTMLInputElement>('input[name="period-month"]')!;
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    it("詳細指定は開閉できる", () => {
      render(root);

      expect(root.querySelector(".period-detail")!.classList.contains("hidden")).toBe(true);

      root.querySelector<HTMLButtonElement>(".period-detail-toggle")!.click();

      expect(root.querySelector(".period-detail")!.classList.contains("hidden")).toBe(false);
    });

    it("開始日以降だけに絞り込む", () => {
      render(root);

      setPeriod("period-from", "2026-07-10");

      // 7/8の振替30,000円は範囲外
      const rows = [...root.querySelectorAll(".log .log-row")];
      expect(rows).toHaveLength(3);
      expect(root.textContent).not.toContain("30,000円");
    });

    it("終了日までに絞り込む", () => {
      render(root);

      setPeriod("period-to", "2026-07-09");

      // 残るのは7/8の振替と7/9の記録だけ
      const rows = [...root.querySelectorAll(".log .log-row")];
      expect(rows).toHaveLength(1);
      expect(rows[0].textContent).toContain("30,000円");
      expect(root.querySelectorAll(".log .snapshot-row")).toHaveLength(1);
    });

    it("期間をクリアすると全件に戻る", () => {
      render(root);
      setPeriod("period-from", "2026-07-10");

      root.querySelector<HTMLButtonElement>(".period .period-clear")!.click();

      expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);
    });

    it("月を選択するとその月の記録だけ表示する", () => {
      render(root);

      setMonth("2026-07");
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);

      setMonth("2026-06");
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(0);
      expect(root.querySelector(".log .empty")!.textContent).toBe("6月の記録はありません");
    });

    it("前の月・次の月ボタンで月を移動する", () => {
      render(root);
      setMonth("2026-07");

      root.querySelector<HTMLButtonElement>(".period .month-next")!.click();

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe(
        "2026-08",
      );
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(0);

      root.querySelector<HTMLButtonElement>(".period .month-prev")!.click();
      root.querySelector<HTMLButtonElement>(".period .month-prev")!.click();

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe(
        "2026-06",
      );
    });

    it("年をまたぐ月の移動もできる", () => {
      render(root);
      setMonth("2026-01");

      root.querySelector<HTMLButtonElement>(".period .month-prev")!.click();

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe(
        "2025-12",
      );
    });

    it("全期間から月を送るときも、渡された時計の月を基準にする", () => {
      render(root);
      clearPeriod();

      root.querySelector<HTMLButtonElement>(".period .month-next")!.click();

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe(
        "2026-08",
      );
    });

    it("月送りボタンで再描画してもフォーカスを保つ", () => {
      render(root);

      const prev = root.querySelector<HTMLButtonElement>(".month-prev")!;
      prev.focus();
      prev.click();

      expect((document.activeElement as HTMLElement).classList.contains("month-prev")).toBe(true);
    });

    it("日付を指定すると月の選択は解除する", () => {
      render(root);
      setMonth("2026-06");

      setPeriod("period-from", "2026-07-10");

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe("");
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(3);
    });

    it("月を選択すると日付の指定は解除する", () => {
      render(root);
      setPeriod("period-from", "2026-07-10");

      setMonth("2026-07");

      expect(root.querySelector<HTMLInputElement>('input[name="period-from"]')!.value).toBe("");
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);
    });

    it("クリアで月も日付も解除する", () => {
      render(root);
      setMonth("2026-06");

      root.querySelector<HTMLButtonElement>(".period .period-clear")!.click();

      expect(root.querySelector<HTMLInputElement>('input[name="period-month"]')!.value).toBe("");
      expect(root.querySelectorAll(".log .log-row")).toHaveLength(4);
    });

    it("期間を変えてもタブとフィルタの選択は保持する", () => {
      render(root);
      clickChip("振替");

      setPeriod("period-from", "2026-07-01");

      expect(root.querySelector(".log-filters .active")!.textContent).toBe("振替");
      expect(root.querySelector(".view-tab.active")!.textContent).toBe("ログ");
    });
  });

  describe("記録の鮮度", () => {
    // 最新の記録は2つ目のスナップショット (7/10 13:34 UTC)
    const latestAt = Date.UTC(2026, 6, 10, 13, 34);
    const DAY = 24 * 60 * 60 * 1000;
    const config = {
      accountId: "abc",
      bucket: "b",
      objectKey: "k.json",
      accessKeyId: "ak",
      secretAccessKey: "sk",
    };

    it("最終記録の時刻をヘッダーに表示する", () => {
      render(root, data(), () => latestAt + DAY);

      expect(root.querySelector(".freshness .latest-record")!.textContent).toBe(
        `最終記録 ${shortDateTime(latestAt)}`,
      );
    });

    it("7日以上記録が増えていなければ警告する", () => {
      render(root, data(), () => latestAt + 8 * DAY);

      expect(root.querySelector(".freshness .stale-warning")).not.toBeNull();
      expect(root.querySelector(".freshness .latest-record")).toBeNull();
    });

    it("記録が新しければ警告しない", () => {
      render(root, data(), () => latestAt + DAY);

      expect(root.querySelector(".freshness .stale-warning")).toBeNull();
    });

    it("同期設定があれば最終同期時刻を表示する", () => {
      const syncedAt = latestAt + DAY;
      render(root, data({ syncConfig: config, lastSyncedAt: syncedAt }), () => syncedAt);

      expect(root.querySelector(".freshness .last-synced")!.textContent).toBe(
        `同期済 ${shortDateTime(syncedAt)}`,
      );
    });

    it("同期に失敗していたら、最終同期の代わりに、どこで何が失敗したかを短く出す", () => {
      const failedAt = latestAt + DAY;
      const syncFailure = {
        at: failedAt,
        summary: "R2への保存に失敗: APIトークンに権限がない",
        detail: "PUT https://abc.r2.cloudflarestorage.com/b/k.json -> HTTP 403 AccessDenied",
      };
      render(
        root,
        data({ syncConfig: config, lastSyncedAt: latestAt, syncFailure }),
        () => failedAt,
      );

      const failed = root.querySelector<HTMLElement>(".dashboard-header .sync-failed")!;
      expect(failed.textContent).toBe(syncFailure.summary);
      expect(failed.title).toBe(`同期失敗 ${shortDateTime(failedAt)} · 詳細は設定画面`);
      expect(root.querySelector(".freshness .last-synced")).toBeNull();
      expect(root.querySelector(".freshness .sync-ok")).toBeNull();
    });

    describe("同期の失敗は、記録の新しさによらず出す", () => {
      const syncFailure = {
        at: latestAt,
        summary: "R2からの取得に失敗: R2に接続できない",
        detail: "GET https://abc.r2.cloudflarestorage.com/b/k.json -> no response (TypeError)",
      };

      // 記録が止まっているときほど、他端末の記録を取り込めていないことを知りたい
      it("7日以上記録が増えていなくても、警告と並べて出す", () => {
        render(root, data({ syncConfig: config, syncFailure }), () => latestAt + 8 * DAY);

        expect(root.querySelector(".freshness .stale-warning")).not.toBeNull();
        expect(root.querySelector(".dashboard-header .sync-failed")!.textContent).toBe(
          syncFailure.summary,
        );
      });

      // 新しい端末の最初の同期が失敗すると、記録は1件もない
      it("記録がまだなくても出す", () => {
        render(root, data({ snapshots: [], transfers: [], syncConfig: config, syncFailure }));

        expect(root.querySelector(".dashboard-header .sync-failed")!.textContent).toBe(
          syncFailure.summary,
        );
      });

      it("同期をやめた端末には、やめる前の失敗を出さない", () => {
        render(root, data({ snapshots: [], transfers: [], syncFailure }));

        expect(root.querySelector(".dashboard-header .sync-failed")).toBeNull();
      });
    });

    it("同期設定はあるがまだ同期していなければその旨を表示する", () => {
      render(root, data({ syncConfig: config }), () => latestAt);

      expect(root.querySelector(".freshness .last-synced")!.textContent).toContain(
        "まだ同期していません",
      );
    });

    it("同期設定がなければ最終同期は表示しない", () => {
      render(root, data(), () => latestAt);

      expect(root.querySelector(".freshness .last-synced")).toBeNull();
    });

    it("開いた時点の取り込みが走っていれば、その旨を表示する", () => {
      render(root, data({ collectState: "collecting" }), () => latestAt);

      expect(root.querySelector(".freshness .collecting")!.textContent).toContain("取り込み中");
    });

    it("銀行サイトのタブがなければ、更新できない理由を出す", () => {
      render(root, data({ collectState: "needs-bank-tab" }), () => latestAt);

      expect(root.querySelector(".freshness .needs-bank-tab")!.textContent).toContain(
        "銀行サイトを開くと更新されます",
      );
    });

    // 記録が止まっているときこそ、なぜ更新されないのかが要る
    it("7日以上記録が増えていなくても、更新できない理由は出す", () => {
      render(root, data({ collectState: "needs-bank-tab" }), () => latestAt + 8 * DAY);

      expect(root.querySelector(".freshness .stale-warning")).not.toBeNull();
      expect(root.querySelector(".freshness .needs-bank-tab")).not.toBeNull();
    });

    it("取り込みが済んでいれば取り込みの表示は出さない", () => {
      render(root, data(), () => latestAt);

      expect(root.querySelector(".freshness .collecting")).toBeNull();
      expect(root.querySelector(".freshness .needs-bank-tab")).toBeNull();
    });
  });

  describe("設定画面 (R2同期)", () => {
    const savedConfig = {
      accountId: "abc123",
      bucket: "aozora",
      objectKey: "aozora-history.json",
      accessKeyId: "AKID",
      secretAccessKey: "SECRET",
    };

    function openSettings(): void {
      root.querySelector<HTMLButtonElement>("button.settings-button")!.click();
    }

    function syncInput(name: string): HTMLInputElement {
      return root.querySelector<HTMLInputElement>(`.sync input[name="${name}"]`)!;
    }

    it("ダッシュボードには同期設定を表示しない", () => {
      render(root);

      expect(root.querySelector(".sync")).toBeNull();
      expect(root.querySelector("button.settings-button")).not.toBeNull();
    });

    it("歯車ボタンで設定画面に切り替わる", () => {
      render(root, data({ syncConfig: savedConfig }));

      openSettings();

      expect(root.querySelector(".settings-view")).not.toBeNull();
      expect(root.querySelector(".dashboard-header")).toBeNull();
      expect(syncInput("sync-account-id").value).toBe("abc123");
      expect(syncInput("sync-secret").type).toBe("password");
    });

    it("戻るボタンでダッシュボードに戻る", () => {
      render(root);
      openSettings();

      root.querySelector<HTMLButtonElement>("button.back-button")!.click();

      expect(root.querySelector(".settings-view")).toBeNull();
      expect(root.querySelector(".dashboard-header")).not.toBeNull();
    });

    it("設定を保存すると入力値を渡し結果を表示する", async () => {
      const { onSaveSyncConfig } = render(root);
      openSettings();

      syncInput("sync-account-id").value = "acc";
      syncInput("sync-bucket").value = "bkt";
      syncInput("sync-access-key-id").value = "ak";
      syncInput("sync-secret").value = "sk";
      root.querySelector<HTMLButtonElement>(".sync button.save-config")!.click();
      await vi.waitFor(() => {
        expect(root.querySelector(".sync .sync-status")!.textContent).toBe("保存しました");
      });

      expect(onSaveSyncConfig).toHaveBeenCalledWith({
        accountId: "acc",
        bucket: "bkt",
        objectKey: "aozora-history.json",
        accessKeyId: "ak",
        secretAccessKey: "sk",
      });
    });

    it("同期に失敗していたら、時刻と要約に続けて、調べるための詳細を出す", () => {
      const failure = {
        at: Date.UTC(2026, 11, 20, 10, 30),
        summary: "R2への保存に失敗: APIトークンに権限がない",
        detail: "PUT https://abc.r2.cloudflarestorage.com/b/k.json -> HTTP 403 AccessDenied",
      };
      render(root, data({ syncConfig: savedConfig, syncFailure: failure }));
      openSettings();

      expect(root.querySelector(".sync .sync-failure-summary")!.textContent).toBe(
        `${shortDateTime(failure.at)} ${failure.summary}`,
      );
      expect(root.querySelector(".sync .sync-failure-detail")!.textContent).toBe(
        `2026-12-20T10:30:00.000Z ${failure.detail}`,
      );
    });

    it("今すぐ同期を押すと結果を表示する", async () => {
      const { onSyncNow } = render(root, data({ syncConfig: savedConfig }));
      openSettings();

      root.querySelector<HTMLButtonElement>(".sync button.sync-now")!.click();
      await vi.waitFor(() => {
        expect(root.querySelector(".sync .sync-status")!.textContent).toBe("同期しました");
      });

      expect(onSyncNow).toHaveBeenCalledWith();
    });

    describe("押した操作の結果と、残っている同期の失敗", () => {
      const at = Date.UTC(2026, 6, 27, 0, 0);

      function clickSyncNow(): void {
        root.querySelector<HTMLButtonElement>(".sync button.sync-now")!.click();
      }

      function statusText(): string {
        return root.querySelector(".sync .sync-status")!.textContent;
      }

      // 画面を開いたままでも、あとの自動同期の失敗が前の「同期しました」に隠れない
      it("操作の結果より後に失敗したら、結果を消して失敗を出す", async () => {
        let clock = at;
        const shown = data({ syncConfig: savedConfig });
        const { redraw } = render(root, shown, () => clock);
        openSettings();
        clickSyncNow();
        await vi.waitFor(() => {
          expect(statusText()).toBe("同期しました");
        });

        clock = at + 1000;
        shown.syncFailure = failureAt(clock);
        redraw();

        expect(statusText()).toBe("");
        expect(root.querySelector(".sync .sync-failure-summary")).not.toBeNull();
      });

      // 設定を保存しても、同期できるようになったとは限らない
      it("失敗より後の操作の結果は、失敗と並べて出す", async () => {
        const { onSaveSyncConfig } = render(
          root,
          data({ syncConfig: savedConfig, syncFailure: failureAt(at - 1000) }),
          () => at,
        );
        openSettings();

        root.querySelector<HTMLButtonElement>(".sync button.save-config")!.click();
        await vi.waitFor(() => {
          expect(statusText()).toBe("保存しました");
        });

        expect(onSaveSyncConfig).toHaveBeenCalledTimes(1);
        expect(root.querySelector(".sync .sync-failure-summary")).not.toBeNull();
      });

      // 手動の失敗を結果の欄に出すと、あとの自動同期が成功しても残り続ける
      it("今すぐ同期が失敗したら、残った失敗だけを出し、あとで同期できたら消える", async () => {
        const shown = data({ syncConfig: savedConfig });
        const { onSyncNow, redraw } = render(root, shown, () => at);
        vi.mocked(onSyncNow).mockImplementation(() => {
          shown.syncFailure = failureAt(at);
          return Promise.resolve("");
        });
        openSettings();
        clickSyncNow();
        await vi.waitFor(() => {
          expect(root.querySelector(".sync .sync-failure-summary")).not.toBeNull();
        });
        expect(statusText()).toBe("");

        shown.syncFailure = null;
        redraw();

        expect(root.querySelector(".sync .sync-failure")).toBeNull();
        expect(statusText()).toBe("");
      });
    });

    it("記録が空でも設定画面を開ける", () => {
      render(root, data({ snapshots: [], transfers: [] }));

      openSettings();

      expect(root.querySelector(".sync")).not.toBeNull();
    });

    it("保存済みの同期設定をエクスポートリンクに含める", () => {
      render(root, data({ syncConfig: savedConfig }));
      openSettings();

      const link = root.querySelector<HTMLAnchorElement>(".sync a.export-config")!;

      expect(link.download).toBe("aozora-history-sync-config.json");
      const prefix = "data:application/json;charset=utf-8,";
      expect(link.href.startsWith(prefix)).toBe(true);
      const exported = JSON.parse(decodeURIComponent(link.href.slice(prefix.length)));
      expect(exported).toStrictEqual(savedConfig);
    });

    it("同期設定が未保存ならエクスポートリンクを出さない", () => {
      render(root);
      openSettings();

      expect(root.querySelector(".sync a.export-config")).toBeNull();
    });

    it("設定JSONを選ぶと保存して結果を表示する", async () => {
      const { onSaveSyncConfig } = render(root);
      openSettings();

      const input = root.querySelector<HTMLInputElement>('input[name="import-config-file"]')!;
      const file = new File([JSON.stringify(savedConfig)], "aozora-history-sync-config.json", {
        type: "application/json",
      });
      Object.defineProperty(input, "files", { value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));

      await vi.waitFor(() => {
        expect(root.querySelector(".sync .sync-status")!.textContent).toBe("保存しました");
      });
      expect(onSaveSyncConfig).toHaveBeenCalledWith(savedConfig);
    });

    it("不正な設定JSONはエラーを表示して保存しない", async () => {
      const { onSaveSyncConfig } = render(root);
      openSettings();

      const input = root.querySelector<HTMLInputElement>('input[name="import-config-file"]')!;
      const file = new File(["not json"], "config.json", { type: "application/json" });
      Object.defineProperty(input, "files", { value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));

      await vi.waitFor(() => {
        expect(root.querySelector(".sync .sync-status")!.textContent).toBe(
          "読み込みに失敗しました: JSONとして読み込めませんでした",
        );
      });
      expect(onSaveSyncConfig).not.toHaveBeenCalled();
    });
  });

  describe("インポート / エクスポート", () => {
    function openSettings(): void {
      root.querySelector<HTMLButtonElement>("button.settings-button")!.click();
    }

    it("エクスポートリンクがR2オブジェクトと同じ形式で現在のデータを含む", () => {
      const comments = { "transfer:1": { text: "メモ", updatedAt: 1 } };
      const deletions = { "9:1:2:100": 5 };
      render(root, data({ comments, deletions }));
      openSettings();

      const link = root.querySelector<HTMLAnchorElement>("a.export")!;

      expect(link.download).toBe("aozora-history.json");
      const prefix = "data:application/json;charset=utf-8,";
      expect(link.href.startsWith(prefix)).toBe(true);
      const json = JSON.parse(decodeURIComponent(link.href.slice(prefix.length)));
      expect(json).toStrictEqual({
        snapshots,
        transfers,
        statements: [],
        comments,
        deletions,
        reservations: [],
      });
    });

    it("CSVエクスポートリンクが振替履歴とコメントを含む", () => {
      const comments = {
        [`transfer:${transfers[0].transferredAt}`]: { text: "積立へ", updatedAt: 1 },
      };
      render(root, data({ comments }));
      openSettings();

      const link = root.querySelector<HTMLAnchorElement>("a.export-csv")!;

      expect(link.download).toBe("aozora-history.csv");
      const prefix = "data:text/csv;charset=utf-8,";
      expect(link.href.startsWith(prefix)).toBe(true);
      const csv = decodeURIComponent(link.href.slice(prefix.length));
      expect(csv).toContain("日時,出金口座,入金口座,金額,コメント");
      expect(csv).toContain("積立へ");
    });

    it("JSONファイルを選ぶと内容を渡して結果を表示する", async () => {
      const { onImportFile } = render(root);
      openSettings();

      const input = root.querySelector<HTMLInputElement>('input[name="import-file"]')!;
      const file = new File(['{"transfers":[]}'], "aozora-history.json", {
        type: "application/json",
      });
      Object.defineProperty(input, "files", { value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));

      await vi.waitFor(() => {
        expect(root.querySelector(".import-status")!.textContent).toBe("読み込みました");
      });
      expect(onImportFile).toHaveBeenCalledWith('{"transfers":[]}');
    });

    it("ファイル未選択のchangeでは何もしない", () => {
      const { onImportFile } = render(root);
      openSettings();

      const input = root.querySelector<HTMLInputElement>('input[name="import-file"]')!;
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect(onImportFile).not.toHaveBeenCalled();
    });
  });

  it("口座名のHTMLをそのまま解釈しない", () => {
    const malicious: BalanceSnapshot = {
      takenAt: 1,
      updatedAt: null,
      accounts: [{ id: "1", name: "<img src=x onerror=alert(1)>", balance: 1 }],
    };
    const evilTransfer: TransferRecord = {
      transferredAt: 2,
      from: { id: "1", name: "<img src=x onerror=alert(1)>" },
      to: { id: "2", name: "<b>B</b>" },
      amount: 1,
    };

    render(root, data({ snapshots: [malicious], transfers: [evilTransfer] }));

    expect(root.querySelector("img")).toBeNull();
  });

  it("再描画すると前の内容を置き換える", () => {
    render(root);
    render(root);

    expect(root.querySelectorAll(".dashboard-header")).toHaveLength(1);
  });

  describe("再描画関数", () => {
    it("選択中のフィルタを保ったまま最新のデータを表示する", () => {
      const dashboardData = data();
      const { redraw } = render(root, dashboardData);
      clickChip("振替");

      // 開いている間に別の場所(銀行サイトのタブや自動同期)で振替が増えた
      dashboardData.transfers = [
        ...transfers,
        {
          transferredAt: Date.UTC(2026, 6, 10, 14, 0),
          from: { id: "133331", name: "01: お財布" },
          to: { id: "133805", name: "03: 支払い箱" },
          amount: 700,
        },
      ];
      redraw();

      expect(root.querySelector(".log-filters .active")!.textContent).toBe("振替");
      expect(root.querySelector(".log")!.textContent).toContain("700円");
    });
  });
});

describe("代表口座の明細をログに統合する", () => {
  const root = document.createElement("div");

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
  });

  function open(): void {
    render(root, data({ statements }));
  }

  function titles(): string[] {
    return [...root.querySelectorAll(".log .log-title")].map((node) => node.textContent ?? "");
  }

  function clickChip(label: string): void {
    [...root.querySelectorAll<HTMLButtonElement>(".log-filters button")]
      .find((chip) => chip.textContent === label)!
      .click();
  }

  it("振替と同じ時系列に並べる(別タブに分けない)", () => {
    open();

    expect(titles()).toContain("給与  カ）アツトマーク → 普通預金");
    expect(titles()).toContain("普通預金 → 振込 ラクテン");
    expect(root.querySelector(".statements")).toBeNull();
  });

  describe("定額自動振込", () => {
    // 実行されると、契約の受取人名がそのまま摘要に入る
    const rentStatements: StatementEntry[] = [
      {
        entryNumber: "0001",
        valueDate: "2026-07-26",
        amount: -173_000,
        balance: 907_425,
        remark: "振込 ラクテン アイザワ　リユウ",
      },
    ];

    const rent: RegularTransferSetting = {
      id: "000003",
      payeeName: "アイザワ　リユウ",
      bankName: "楽天銀行",
      amount: 173_000,
      active: true,
      groupName: "家賃－投資",
    };

    function openRent(regularTransfers: RegularTransferSetting[]): void {
      render(root, data({ statements: rentStatements, regularTransfers }));
    }

    it("契約と一致する明細には、毎月の振込だと分かるバッジを出す", () => {
      openRent([rent]);

      expect(root.querySelector(".regular-badge")!.textContent).toBe("定額自動振込");
    });

    // 銀行側で用途をグループに書いてあるなら、それが何の振込かの答えになる
    it("グループを付けている契約なら、その名前を添える", () => {
      openRent([rent]);

      expect(root.querySelector<HTMLElement>(".regular-badge")!.title).toContain("家賃－投資");
    });

    it("契約と結び付かない明細にはバッジを出さない", () => {
      openRent([{ ...rent, amount: 50_000 }]);

      expect(root.querySelector(".regular-badge")).toBeNull();
    });

    it("契約をまだ取り込めていなければバッジは出さない", () => {
      openRent([]);

      expect(root.querySelector(".regular-badge")).toBeNull();
    });
  });

  it("明細に時刻は出さない(銀行が持つのは起算日だけ)", () => {
    // 並べるために日の終わりへ寄せているが、その 23:59 は記録された時刻ではない
    open();

    const statement = [...root.querySelectorAll(".log .log-row")].find((row) =>
      row.textContent?.includes("振込 ラクテン"),
    )!;
    const transfer = [...root.querySelectorAll(".log .log-row")].find((row) =>
      row.textContent?.includes("01: お財布 → 02: 積立"),
    )!;

    expect(statement.querySelector(".time")!.textContent).not.toMatch(/\d/u);
    expect(transfer.querySelector(".time")!.textContent).toMatch(/\d{2}:\d{2}/u);
  });

  it("つかいわけ口座の残高変動と突き合わせが付けば、その口座名と色で出す", () => {
    // 代表口座の残高はつかいわけ口座の合計なので、ATM出金は明細としても
    // つかいわけ口座の残高減としても現れる。二重に並べず、口座を補って1行にする
    const atm: BalanceSnapshot[] = [
      {
        takenAt: Date.UTC(2026, 6, 16, 0, 0),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 120_000 }],
      },
      {
        takenAt: Date.UTC(2026, 6, 16, 12, 0),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
      },
    ];
    const withdrawal = {
      entryNumber: "0001",
      valueDate: "2026-07-16",
      amount: -20_000,
      balance: 100_000,
      remark: "ATM セブン銀行",
    };

    render(root, data({ snapshots: atm, transfers: [], statements: [withdrawal] }));

    const rows = [...root.querySelectorAll(".log .log-row")];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".log-title")!.textContent).toBe("01: お財布 → ATM セブン銀行");
    // 灰色ではなく、その口座に配られた色で出す
    expect(getComputedStyle(rows[0].querySelector(".dot")!).backgroundColor).not.toBe(
      "rgb(148, 163, 184)",
    );
  });

  describe("口座チップで絞り込んだとき", () => {
    const atm: BalanceSnapshot[] = [
      {
        takenAt: Date.UTC(2026, 6, 16, 0, 0),
        updatedAt: null,
        accounts: [
          { id: "133331", name: "01: お財布", balance: 120_000 },
          { id: "133332", name: "02: 積立", balance: 50_000 },
        ],
      },
      {
        takenAt: Date.UTC(2026, 6, 16, 12, 0),
        updatedAt: null,
        accounts: [
          { id: "133331", name: "01: お財布", balance: 100_000 },
          { id: "133332", name: "02: 積立", balance: 50_000 },
        ],
      },
    ];
    const withdrawal = {
      entryNumber: "0001",
      valueDate: "2026-07-16",
      amount: -20_000,
      balance: 150_000,
      remark: "ATM セブン銀行",
    };

    function clickAccountChip(name: string): void {
      [...root.querySelectorAll<HTMLButtonElement>(".account-chip")]
        .find((chip) => chip.querySelector(".chip-name")?.textContent === name)!
        .click();
    }

    it("その口座の動きと分かった明細を出す(給与や引落が口座のログから消えない)", () => {
      render(root, data({ snapshots: atm, transfers: [], statements: [withdrawal] }));

      clickAccountChip("01: お財布");

      expect(titles()).toStrictEqual(["01: お財布 → ATM セブン銀行"]);
    });

    it("ほかの口座の動きと分かった明細は出さない", () => {
      render(root, data({ snapshots: atm, transfers: [], statements: [withdrawal] }));

      clickAccountChip("02: 積立");

      expect(titles()).toStrictEqual([]);
    });

    it("どの口座の動きか分からない明細は出さない", () => {
      open();

      clickAccountChip("01: お財布");

      expect(titles().some((title) => title.includes("普通預金"))).toBe(false);
    });
  });

  it("口座別明細と対になった明細には、その口座の取引前と取引後の残高を出す", () => {
    const withdrawal = {
      entryNumber: "0001",
      valueDate: "2026-07-16",
      amount: -20_000,
      balance: 480_000,
      remark: "ATM セブン銀行",
    };
    const pair = { ...withdrawal, entryNumber: "7", balance: 100_000, accountId: "133331" };

    render(root, data({ transfers: [], statements: [withdrawal, pair] }));

    const row = [...root.querySelectorAll(".log .log-row")].find((node) =>
      node.textContent?.includes("ATM セブン銀行"),
    )!;
    expect(row.querySelector(".balance-line")!.textContent).toBe(
      "残高 01: お財布 120,000 → 100,000円",
    );
  });

  it("振替には出金側と入金側の両方の残高を出す", () => {
    const transfer = {
      transferredAt: new Date(2026, 6, 16, 10, 0).getTime(),
      from: { id: "133331", name: "01: お財布" },
      to: { id: "133332", name: "02: 積立" },
      amount: 5000,
    };
    const line = { entryNumber: "1", valueDate: "2026-07-16", remark: "ﾌﾘｶｴ" };
    const accountLines = [
      { ...line, amount: -5000, balance: 115_000, accountId: "133331" },
      { ...line, amount: 5000, balance: 55_000, accountId: "133332" },
    ];

    render(root, data({ transfers: [transfer], statements: accountLines }));

    const row = [...root.querySelectorAll(".log .log-row")].find(
      (node) => node.querySelector(".balance-line") !== null,
    )!;
    expect(row.querySelector(".balance-line")!.textContent).toBe(
      "残高 01: お財布 120,000 → 115,000円 · 02: 積立 50,000 → 55,000円",
    );
  });

  it("残高の分からない行には残高を出さない", () => {
    open();

    expect(root.querySelectorAll(".log .balance-line")).toHaveLength(0);
  });

  it("代表口座は口座色を割り当てず灰色で示す", () => {
    open();

    const row = [...root.querySelectorAll(".log .log-row")].find((node) =>
      node.textContent?.includes("給与"),
    )!;
    // つかいわけ口座に配る色とは違う灰色。SVGやbg-*の指定漏れは塗りに現れる
    expect(getComputedStyle(row.querySelector(".dot")!).backgroundColor).toBe("rgb(148, 163, 184)");
  });

  it("その日の合計に明細の出入りを含める", () => {
    open();

    // 7/24 は 給与 +635,144 と 振込 −173,000
    const heading = [...root.querySelectorAll(".log .day-heading")].find((node) =>
      node.textContent?.includes("7月24日"),
    )!;
    expect(heading.querySelector(".day-total")!.textContent).toBe("+462,144円");
  });

  it("入金・出金の絞り込みが明細にも効く", () => {
    open();
    clickChip("入金");

    expect(titles()).toContain("給与  カ）アツトマーク → 普通預金");
    expect(titles()).not.toContain("普通預金 → 振込 ラクテン");
  });

  it("振替で絞ると明細は出さない(口座間の移動ではない)", () => {
    open();
    clickChip("振替");

    expect(titles().some((title) => title.includes("普通預金"))).toBe(false);
  });

  it("摘要が空でも行として読める", () => {
    render(root, data({ statements: [{ ...statements[0], remark: "" }] }));

    expect(titles()).toContain("普通預金 → (摘要なし)");
  });

  it("明細にもメモを付けられる", () => {
    const { onCommentChange } = render(root, data({ statements }));

    const row = [...root.querySelectorAll<HTMLElement>(".log .log-row")].find((node) =>
      node.textContent?.includes("給与"),
    )!;
    const input = row.querySelector<HTMLInputElement>("input.comment")!;
    input.value = "月給";
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect(onCommentChange).toHaveBeenCalledWith("statement:2026-07-24:0001", "月給");
  });

  describe("残高変動に付けたメモ", () => {
    // 明細を取り込む前は、ATM出金は残高変動の行として出ており、そこにメモを付けられた。
    // 取り込んだあとは明細の行にまとめられ、残高変動の行は出なくなる
    const atm: BalanceSnapshot[] = [
      {
        takenAt: Date.UTC(2026, 6, 16, 0, 0),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 120_000 }],
      },
      {
        takenAt: Date.UTC(2026, 6, 16, 12, 0),
        updatedAt: null,
        accounts: [{ id: "133331", name: "01: お財布", balance: 100_000 }],
      },
    ];
    const withdrawal = {
      entryNumber: "0001",
      valueDate: "2026-07-16",
      amount: -20_000,
      balance: 100_000,
      remark: "ATM セブン銀行",
    };
    const changeKey = `change:133331:${Date.UTC(2026, 6, 16, 12, 0)}`;
    const statementKey = "statement:2026-07-16:0001";

    function openWith(comments: DashboardData["comments"]): ReturnType<typeof render> {
      return render(
        root,
        data({ snapshots: atm, transfers: [], statements: [withdrawal], comments }),
      );
    }

    function memoRow(): HTMLElement {
      return root.querySelector<HTMLElement>(".log .log-row")!;
    }

    it("明細の行にメモが無ければ、まとめた残高変動のメモを出す", () => {
      openWith({ [changeKey]: { text: "ATMで下ろした", updatedAt: 1 } });

      expect(memoRow().querySelector(".memo")!.textContent).toBe("ATMで下ろした");
      expect(memoRow().querySelector<HTMLInputElement>("input.comment")!.value).toBe(
        "ATMで下ろした",
      );
    });

    it("書き直したメモは明細の行に付ける", () => {
      const { onCommentChange } = openWith({
        [changeKey]: { text: "ATMで下ろした", updatedAt: 1 },
      });

      const input = memoRow().querySelector<HTMLInputElement>("input.comment")!;
      input.value = "旅行のお金";
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect(onCommentChange).toHaveBeenCalledWith(statementKey, "旅行のお金");
    });

    it("明細の行で消したメモは、残高変動のメモに戻らない", () => {
      openWith({
        [changeKey]: { text: "ATMで下ろした", updatedAt: 1 },
        [statementKey]: { text: "", updatedAt: 2 },
      });

      expect(memoRow().querySelector(".memo")!.textContent).toBe("メモを追加");
    });
  });
});

describe("記録にない口座間の移動(定額自動振替など)", () => {
  const root = document.createElement("div");

  // 定額自動振替: 01: お財布 → 03: 支払い箱 に 80,000円。
  // 振替ページを経由しないため、拡張には残高の変化しか見えない
  const autoTransferSnapshots: BalanceSnapshot[] = [
    {
      takenAt: Date.UTC(2026, 6, 25, 13, 0),
      updatedAt: null,
      accounts: [
        { id: "133331", name: "01: お財布", balance: 500_000 },
        { id: "133805", name: "03: 支払い箱", balance: 10_000 },
      ],
    },
    {
      takenAt: Date.UTC(2026, 6, 26, 13, 0),
      updatedAt: null,
      accounts: [
        { id: "133331", name: "01: お財布", balance: 420_000 },
        { id: "133805", name: "03: 支払い箱", balance: 90_000 },
      ],
    },
  ];

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
    render(root, data({ snapshots: autoTransferSnapshots, transfers: [], statements: [] }));
  });

  function logTitles(): string[] {
    return [...root.querySelectorAll(".log-title")].map((title) => title.textContent ?? "");
  }

  function clickAccountsTab(): void {
    [...root.querySelectorAll<HTMLButtonElement>(".view-tab")]
      .find((tab) => tab.textContent === "残高")!
      .click();
  }

  function externalKpis(): string[] {
    return [...root.querySelectorAll(".kpi-external")].map(
      (kpi) => kpi.lastElementChild?.textContent ?? "",
    );
  }

  it("打ち消し合う増減を1件の振替として表示する", () => {
    expect(logTitles()).toStrictEqual(["01: お財布 → 03: 支払い箱自動"]);
  });

  it("定額自動振替の設定と一致すれば、何の移動かを言い切る", () => {
    render(
      root,
      data({
        snapshots: autoTransferSnapshots,
        transfers: [],
        statements: [],
        autoTransfers: [
          {
            id: "9001",
            from: { id: "133331", name: "01: お財布" },
            to: { id: "133805", name: "03: 支払い箱" },
            amount: 80_000,
          },
        ],
      }),
    );

    expect(root.querySelector(".detected-badge")!.textContent).toBe("定額自動振替");
  });

  it("つかいわけ口座の明細があれば、外部への出金の相手を摘要で出す", () => {
    // 支払い箱からの自動引落。相手になる口座がないので振替にはならない
    const withDebit: BalanceSnapshot[] = [
      autoTransferSnapshots[1],
      {
        ...autoTransferSnapshots[1],
        takenAt: Date.UTC(2026, 6, 26, 14, 0),
        accounts: [
          { id: "133331", name: "01: お財布", balance: 420_000 },
          { id: "133805", name: "03: 支払い箱", balance: 40_000 },
        ],
      },
    ];

    render(
      root,
      data({
        snapshots: withDebit,
        transfers: [],
        statements: [
          {
            entryNumber: "0001",
            valueDate: "2026-07-26",
            amount: -50_000,
            balance: 40_000,
            remark: "カ）ジェーシービー",
            accountId: "133805",
          },
        ],
      }),
    );

    expect(logTitles()).toContain("03: 支払い箱 → カ）ジェーシービー");
  });

  it("起算日がスナップショットの前日でも突き合わせる(深夜の入金など)", () => {
    const withDebit: BalanceSnapshot[] = [
      autoTransferSnapshots[1],
      {
        ...autoTransferSnapshots[1],
        takenAt: Date.UTC(2026, 6, 26, 16, 6),
        accounts: [
          { id: "133331", name: "01: お財布", balance: 420_000 },
          { id: "133805", name: "03: 支払い箱", balance: 40_000 },
        ],
      },
    ];

    render(
      root,
      data({
        snapshots: withDebit,
        transfers: [],
        statements: [
          {
            entryNumber: "0001",
            // 区間の始まり(7/26 22:00 JST)より前の日付だが、同じ暦日なので拾う
            valueDate: "2026-07-26",
            amount: -50_000,
            balance: 40_000,
            remark: "カ）ジェーシービー",
            accountId: "133805",
          },
        ],
      }),
    );

    expect(logTitles()).toContain("03: 支払い箱 → カ）ジェーシービー");
  });

  it("外部入出金には数えない(口座間で動いただけなので収支は増減しない)", () => {
    clickAccountsTab();

    expect(externalKpis()).toStrictEqual(["±0円", "±0円"]);
  });

  it("記録ではないため削除できない", () => {
    expect(root.querySelector(".delete-transfer")).toBeNull();
  });
});

describe("狭い幅 (スマホ)", () => {
  const root = document.createElement("div");

  // 幅で変わる見た目を確かめる場所なので、実際に画面を狭めてから描く
  beforeEach(async () => {
    await usePhone();
    root.replaceChildren();
    document.body.replaceChildren(root);
    render(root, data({ statements }));
  });

  afterEach(useWideScreen);

  function bottomTab(label: string): HTMLButtonElement {
    return [...root.querySelectorAll<HTMLButtonElement>(".bottom-tab")].find(
      (tab) => tab.textContent === label,
    )!;
  }

  it("ページ切り替えを下部バーに置く(親指の届く位置に主要な操作を集める)", () => {
    expect([...root.querySelectorAll(".bottom-tab")].map((tab) => tab.textContent)).toStrictEqual([
      "ログ",
      "残高",
      "予約",
      "検索",
      "設定",
    ]);
  });

  it("下部バーから残高ページへ移れる", () => {
    bottomTab("残高").click();

    expect(root.querySelector(".accounts")).not.toBeNull();
  });

  it("下部バーから設定へ移れる(ヘッダーの歯車は狭い幅では隠す)", () => {
    bottomTab("設定").click();

    expect(root.querySelector(".settings-view")).not.toBeNull();
    expect(root.querySelector(".bottom-tab.active")!.textContent).toBe("設定");
  });

  it("ヘッダーのタブと歯車は狭い幅で隠す(下部バーと二重にしない)", () => {
    expect(visible(root.querySelector(".view-tabs")!)).toBe(false);
    expect(visible(root.querySelector(".settings-button")!)).toBe(false);
  });

  it("口座チップは合計と同じ行に押し込めない(先頭のチップが欠ける)", () => {
    const rail = root.querySelector(".account-chips")!;
    const first = root.querySelector(".account-chip")!;

    expect(first.getBoundingClientRect().width).toBeLessThanOrEqual(
      rail.getBoundingClientRect().width,
    );
  });

  it("横に続きがある合図は、スクロールする前から見える位置に置く", () => {
    const rail = root.querySelector(".account-chips")!;
    const hint = root.querySelector(".scroll-hint")!;

    expect(rail.scrollWidth).toBeGreaterThan(rail.clientWidth);
    expect(hint.getBoundingClientRect().right).toBeLessThanOrEqual(
      Math.ceil(rail.getBoundingClientRect().right),
    );
  });

  it("時刻を左の固定列から2段目へ回し、口座名に幅を空ける", () => {
    const row = root.querySelector(".log .log-row")!;
    expect(visible(row.querySelector(".time")!)).toBe(false);
    expect(visible(row.querySelector(".time-inline")!)).toBe(true);
  });

  it("口座カードのKPIは畳む(残高・増減・構成比まで読めれば足りる)", () => {
    bottomTab("残高").click();

    expect(visible(root.querySelector(".workspace-card .kpis")!)).toBe(false);
    expect(visible(root.querySelector(".workspace-card .share")!)).toBe(true);
  });

  it("下部バーは広い幅では出さない(ヘッダーのタブと二重にしない)", async () => {
    await useWideScreen();
    root.replaceChildren();
    render(root, data({ statements }));

    expect(root.querySelectorAll(".bottom-tab")).not.toHaveLength(0);
    expect(visible(root.querySelector(".bottom-tab")!)).toBe(false);
    expect(visible(root.querySelector(".view-tabs")!)).toBe(true);
  });
});

describe("設定画面 (整理)", () => {
  const root = document.createElement("div");

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
  });

  function openSettings(config: SyncConfig | null = null): void {
    render(root, data({ syncConfig: config, statements }));
    root.querySelector<HTMLButtonElement>("button.settings-button")!.click();
  }

  const savedConfig: SyncConfig = {
    accountId: "abc123",
    bucket: "aozora",
    objectKey: "aozora-history.json",
    accessKeyId: "AKID",
    secretAccessKey: "SECRET",
  };

  it("接続の状態と記録の時刻を同期カードの先頭に出す", () => {
    openSettings(savedConfig);

    expect(root.querySelector(".sync-state")!.textContent).toContain("接続済み");
    expect(root.querySelector(".record-state")!.textContent).toContain("最終記録");
  });

  it("未接続ならその旨を出す", () => {
    openSettings();

    expect(root.querySelector(".sync-state")!.textContent).toContain("未接続");
  });

  it("接続設定は既定で畳む(接続済みなら普段触らない)", () => {
    openSettings(savedConfig);

    const details = root.querySelector<HTMLDetailsElement>("details.sync-connection")!;
    expect(details.open).toBe(false);
    expect(details.querySelector('input[name="sync-account-id"]')).not.toBeNull();
  });

  it("書き出しは3つのボタンにする", () => {
    openSettings();

    expect(
      [".export", ".export-csv", ".export-statement-csv"].map(
        (marker) => root.querySelector(marker)!.textContent,
      ),
    ).toStrictEqual(["JSON(全記録)", "振替CSV", "明細CSV"]);
  });

  it("読み込みは面で受け、生のファイル入力は隠す", () => {
    openSettings();

    const row = root.querySelector(".import-row")!;
    expect(row.textContent).toContain("ドロップ");
    // 目には出さないが、支援技術からは触れる場所に残す(display:noneにはしない)
    const input = row.querySelector<HTMLInputElement>('input[name="import-file"]')!;
    expect(input.getBoundingClientRect().width).toBeLessThan(2);
    expect(getComputedStyle(input).display).not.toBe("none");
  });

  it("保存されている記録の件数を出す(書き出す前に量が分かる)", () => {
    openSettings();

    expect(root.querySelector(".record-counts")!.textContent).toBe(
      "保存されている記録 / 振替 2件 · 明細 3件 · スナップショット 2件",
    );
  });
});

describe("設定画面 (デバッグ)", () => {
  const root = document.createElement("div");

  const report = {
    at: Date.UTC(2026, 6, 26, 6, 41),
    build: "2026-07-26 15:30:00",
    skipped: false,
    balances: { count: 3, saved: false },
    statements: { count: 100, saved: true },
    accountStatements: { count: null, saved: false },
    autoTransfers: { count: 1, saved: true },
    errors: [],
  };

  beforeEach(() => {
    root.replaceChildren();
    document.body.replaceChildren(root);
  });

  function openSettings(): void {
    root.querySelector<HTMLButtonElement>("button.settings-button")!.click();
  }

  function statTexts(): string[] {
    return [...root.querySelectorAll(".collect-stat")].map((row) => row.textContent ?? "");
  }

  it("既定では取り込みの詳細を出さない", () => {
    render(root, data({ debugMode: false, lastCollect: report }));
    openSettings();

    expect(root.querySelector(".debug-toggle")).not.toBeNull();
    expect(root.querySelector(".last-collect")).toBeNull();
  });

  it("有効にすると、APIごとに取れた件数と記録の更新有無を出す", () => {
    render(root, data({ debugMode: true, lastCollect: report }));
    openSettings();

    expect(statTexts()).toStrictEqual([
      "つかいわけ口座の残高3件 · 変化なし",
      "代表口座の明細100件 · 記録を更新",
      "つかいわけ口座の明細取得できず",
      "定額自動振替の設定1件 · 記録を更新",
    ]);
  });

  it("エラーはstackごとそのまま出す", () => {
    const stack = "GET balances/sp-accounts が HTTP 403\n    at get (content.js:812:15)";
    render(root, data({ debugMode: true, lastCollect: { ...report, errors: [stack] } }));
    openSettings();

    expect(root.querySelector(".collect-error")!.textContent).toBe(stack);
  });

  it("どのビルドが取り込んだのかを出す(入れ替えたつもりの取り違えを防ぐ)", () => {
    render(root, data({ debugMode: true, lastCollect: report }));
    openSettings();

    expect(root.querySelector(".build-stamp")!.textContent).toContain(
      "取り込み 2026-07-26 15:30:00",
    );
  });

  it("見送った回はその旨だけ出す", () => {
    render(root, data({ debugMode: true, lastCollect: { ...report, skipped: true } }));
    openSettings();

    expect(root.querySelector(".last-collect")!.textContent).toContain("間隔が空いていない");
    expect(statTexts()).toStrictEqual([]);
  });

  it("一度も走っていなければ、その旨を出す", () => {
    render(root, data({ debugMode: true, lastCollect: null }));
    openSettings();

    expect(root.querySelector(".last-collect")!.textContent).toContain(
      "まだ取り込みが走っていません",
    );
  });

  it("トグルの切り替えを通知する", () => {
    const { onToggleDebug } = render(root, data({ debugMode: false }));
    openSettings();

    root.querySelector<HTMLInputElement>('input[name="debug-mode"]')!.click();

    expect(onToggleDebug).toHaveBeenCalledWith(true);
  });

  it("「今すぐ取り込む」で取り込みを要求する", () => {
    const { onRequestCollect } = render(root, data({ debugMode: true, lastCollect: report }));
    openSettings();

    root.querySelector<HTMLButtonElement>("button.collect-now")!.click();

    expect(onRequestCollect).toHaveBeenCalledWith();
  });
});
