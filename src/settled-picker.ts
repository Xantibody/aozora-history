import type { PanelPalette } from "./panel-style.ts";
import type { Reservation } from "./domain/reservation.ts";
import type { ReservationPanel } from "./reservation-panel.ts";
import { combinedMemo } from "./domain/reservation.ts";
import { holdButtons } from "./panel-style.ts";

/**
 * 振替の記録に添える「この振替で済んだ予約は？」。
 *
 * 予約と口座は同じでも金額が違うと、どの予約が済んだのかを拡張は決められない。
 * そのまま未実行に残すと、もう動かした分まで予約として数え続け、二重に振り替えて
 * しまう。振替の直後、覚えているうちにその場で選んでもらう
 */
export interface SettledPicker {
  doc: Document;
  palette: PanelPalette;
  /** 選んだことを書き込む間、操作を止めるパネル */
  panel: HTMLElement;
  candidates: Reservation[];
  /** 済みにした予約のid。選ぶたびに書き換える */
  settledIds: Set<string>;
  mark: ReservationPanel["mark"];
  /** 選んだ予約が変わったときに、変わる前と後のメモを渡す */
  onMemoChange: (before: string, after: string) => Promise<void>;
}

function chosenMemo({ candidates, settledIds }: SettledPicker): string {
  return combinedMemo(candidates.filter(({ id }) => settledIds.has(id)));
}

function paint(
  { palette, settledIds }: SettledPicker,
  chip: HTMLElement,
  reservation: Reservation,
): void {
  const done = settledIds.has(reservation.id);
  const label = `${reservation.amount.toLocaleString("ja-JP")}円 ${reservation.memo}`.trim();
  chip.textContent = done ? `✓ ${label}` : label;
  chip.setAttribute("aria-pressed", String(done));
  chip.style.background = done ? palette.accent : "transparent";
  chip.style.color = done ? palette.accentText : palette.text;
}

/** 「保存」を待たずに済みにする。選んだだけで閉じても、選んだことが消えない */
async function toggle(picker: SettledPicker, reservation: Reservation): Promise<void> {
  const done = !picker.settledIds.has(reservation.id);
  await picker.mark([reservation.id], done ? "done" : "pending");
  const before = chosenMemo(picker);
  if (done) {
    picker.settledIds.add(reservation.id);
  } else {
    picker.settledIds.delete(reservation.id);
  }
  await picker.onMemoChange(before, chosenMemo(picker));
}

function buildChip(picker: SettledPicker, reservation: Reservation): HTMLButtonElement {
  const chip = picker.doc.createElement("button");
  chip.type = "button";
  chip.className = "settled-choice";
  chip.style.cssText =
    `font:inherit;font-size:13px;border:1px solid ${picker.palette.inputBorder};border-radius:9999px;` +
    "padding:6px 14px;min-height:40px;cursor:pointer;overflow-wrap:anywhere;";
  paint(picker, chip, reservation);
  const press = async (): Promise<void> => {
    await toggle(picker, reservation);
    paint(picker, chip, reservation);
  };
  chip.addEventListener("click", () => {
    void holdButtons(picker.panel, press);
  });
  return chip;
}

const QUESTION = "この振替で済んだ予約は？";

function buildQuestion({ doc, palette }: SettledPicker): HTMLElement {
  const question = doc.createElement("div");
  question.textContent = QUESTION;
  question.style.cssText = `flex-basis:100%;font-size:13px;color:${palette.subtle};`;
  return question;
}

/** 選べる予約がなければ何も出さない */
export function buildSettledPicker(picker: SettledPicker): HTMLElement[] {
  if (picker.candidates.length === 0) {
    return [];
  }
  const group = picker.doc.createElement("div");
  group.className = "settled-choices";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", QUESTION);
  group.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
  group.append(
    buildQuestion(picker),
    ...picker.candidates.map((reservation) => buildChip(picker, reservation)),
  );
  return [group];
}
