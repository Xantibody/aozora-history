import { buildPanel, buildPrimaryButton, holdButtons, resolvePalette } from "./panel-style.ts";
import type { HistoryStore } from "./infrastructure/storage.ts";
import type { PanelPalette } from "./panel-style.ts";
import type { ReservationPanel } from "./reservation-panel.ts";
import type { Settlement } from "./domain/reservation.ts";
import type { TransferRecord } from "./domain/ledger.ts";
import { buildSettledPicker } from "./settled-picker.ts";

export const COMMENT_PANEL_ID = "aozora-history-comment";

/** 候補チップとして見せる件数。残りはdatalist(対応環境のみ)で補う */
const MAX_SUGGESTION_CHIPS = 5;

export interface CommentPrompt {
  key: string;
  suggestions: string[];
  record: TransferRecord;
  /** 記録と一緒に付けたコメント。書き直せるよう入力欄に出しておく。なければ空文字 */
  comment: string;
  /** この振替と予約の対応 */
  reservations: Settlement & Pick<ReservationPanel, "mark">;
  /**
   * 拡張機能に保存された明暗の設定。ダッシュボードと同じ見え方で出すために渡す。
   * 読める値かどうかの判断はここ(画面側)が持つため、文字列のまま受け取る
   */
  theme: string | null;
}

interface PromptContext extends CommentPrompt {
  doc: Document;
  store: HistoryStore;
  palette: PanelPalette;
  panel: HTMLDivElement;
  input: HTMLInputElement;
  /** この振替で済みにした予約。誤記録として取り消したら未実行に戻す */
  settledIds: Set<string>;
}

function buildInput(doc: Document, palette: PanelPalette, value: string): HTMLInputElement {
  const input = doc.createElement("input");
  input.type = "text";
  input.value = value;
  input.placeholder = "コメント";
  input.style.cssText =
    `flex:1;min-width:0;box-sizing:border-box;font:inherit;color:inherit;background:transparent;` +
    `border:1px solid ${palette.inputBorder};border-radius:8px;padding:8px 12px;min-height:40px;outline:none;`;
  // 銀行サイトに:focusのCSSを足せないため、リングはイベントで当てる
  input.addEventListener("focus", () => {
    input.style.borderColor = palette.focusRing;
    input.style.boxShadow = `0 0 0 1px ${palette.focusRing}`;
  });
  input.addEventListener("blur", () => {
    input.style.borderColor = palette.inputBorder;
    input.style.boxShadow = "none";
  });
  return input;
}

async function saveComment(context: PromptContext): Promise<void> {
  await context.store.setComment(context.key, context.input.value);
  context.panel.remove();
}

function buildSaveButton(context: PromptContext): HTMLButtonElement {
  const save = buildPrimaryButton(context.doc, "保存", context.palette);
  save.className = "save";
  save.addEventListener("click", () => {
    void holdButtons(context.panel, () => saveComment(context));
  });
  return save;
}

function buildInputRow(context: PromptContext): HTMLDivElement {
  const save = buildSaveButton(context);
  context.input.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Enter") {
      save.click();
    }
  });
  const row = context.doc.createElement("div");
  row.style.cssText = "display:flex;gap:8px;";
  row.append(context.input, save);
  return row;
}

function buildCloseButton(context: PromptContext): HTMLButtonElement {
  const close = context.doc.createElement("button");
  close.type = "button";
  close.className = "close";
  close.textContent = "×";
  close.setAttribute("aria-label", "閉じる");
  close.style.cssText =
    `font:inherit;font-size:16px;background:none;color:${context.palette.subtle};border:none;cursor:pointer;` +
    "width:36px;height:36px;margin:-8px -10px -8px 0;border-radius:9999px;";
  close.addEventListener("click", () => context.panel.remove());
  return close;
}

function buildHeader(context: PromptContext): HTMLDivElement {
  const header = context.doc.createElement("div");
  header.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
  const title = context.doc.createElement("span");
  const { settled } = context.reservations;
  title.textContent =
    settled.length > 0
      ? `振替を記録し、予約${settled.length}件を済みにしました`
      : "振替を記録しました";
  title.style.cssText = "font-weight:600;";
  header.append(title, buildCloseButton(context));
  return header;
}

function buildSuggestionList(context: PromptContext): HTMLDataListElement {
  const list = context.doc.createElement("datalist");
  list.id = `${COMMENT_PANEL_ID}-suggestions`;
  for (const text of context.suggestions) {
    const option = context.doc.createElement("option");
    option.value = text;
    list.append(option);
  }
  context.input.setAttribute("list", list.id);
  return list;
}

function buildSuggestionChip(
  context: PromptContext,
  text: string,
  onPick: () => void,
): HTMLButtonElement {
  const chip = context.doc.createElement("button");
  chip.type = "button";
  chip.className = "suggestion";
  chip.textContent = text;
  chip.style.cssText =
    `font:inherit;font-size:13px;background:transparent;color:${context.palette.subtle};` +
    `border:1px solid ${context.palette.border};border-radius:9999px;padding:6px 14px;min-height:36px;cursor:pointer;`;
  chip.addEventListener("click", () => {
    context.input.value = text;
    context.input.focus();
    onPick();
  });
  return chip;
}

// datalistが使えないAndroid Firefox向けに、よく使う候補はチップでも見せる。
// 入力中はその文字を含む候補に絞り込み、タイプ中でも候補が使えるようにする
function appendSuggestionChips(context: PromptContext): void {
  if (context.suggestions.length === 0) {
    return;
  }
  const chips = context.doc.createElement("div");
  chips.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
  const renderChips = (): void => {
    chips.textContent = "";
    const query = context.input.value.trim();
    const matches = context.suggestions.filter((text) => text.includes(query));
    for (const text of matches.slice(0, MAX_SUGGESTION_CHIPS)) {
      chips.append(buildSuggestionChip(context, text, renderChips));
    }
    chips.style.display = matches.length > 0 ? "flex" : "none";
  };
  context.input.addEventListener("input", renderChips);
  renderChips();
  context.panel.append(chips);
}

async function undoRecord(context: PromptContext): Promise<void> {
  // セッション切れなどで成立していない振替が記録されてしまった場合の取り消し。
  // 誤タップで正しい記録を失わないよう、確認してから削除する
  if (!globalThis.confirm("この振替の記録を取り消しますか?")) {
    return;
  }
  await context.store.deleteTransfer(context.record);
  await context.reservations.mark([...context.settledIds], "pending");
  context.panel.remove();
}

function buildUndoButton(context: PromptContext): HTMLButtonElement {
  const undo = context.doc.createElement("button");
  undo.type = "button";
  undo.className = "undo";
  undo.textContent = "誤記録なら取り消す";
  undo.style.cssText =
    `font:inherit;font-size:13px;background:transparent;color:${context.palette.danger};` +
    "border:none;border-radius:8px;padding:6px 0;min-height:36px;cursor:pointer;align-self:flex-start;";
  undo.addEventListener("click", () => {
    void holdButtons(context.panel, () => undoRecord(context));
  });
  return undo;
}

/** 選んだ予約のメモをコメントにする。自分で書いたコメントには触らない */
async function followMemo(context: PromptContext, before: string, after: string): Promise<void> {
  if (context.input.value.trim() !== before || before === after) {
    return;
  }
  context.input.value = after;
  await context.store.setComment(context.key, after);
}

function buildPicker(context: PromptContext): HTMLElement[] {
  const { doc, palette, panel, reservations, settledIds } = context;
  return buildSettledPicker({
    doc,
    palette,
    panel,
    candidates: reservations.candidates,
    settledIds,
    mark: reservations.mark,
    onMemoChange: (before, after) => followMemo(context, before, after),
  });
}

function buildContext(doc: Document, store: HistoryStore, prompt: CommentPrompt): PromptContext {
  const palette = resolvePalette(doc, prompt.theme);
  return {
    ...prompt,
    doc,
    store,
    palette,
    panel: buildPanel(doc, COMMENT_PANEL_ID, palette),
    input: buildInput(doc, palette, prompt.comment),
    settledIds: new Set(prompt.reservations.settled.map(({ id }) => id)),
  };
}

/** 銀行サイトのCSSに影響されないよう、スタイルはすべてインラインで当てる */
export function showCommentPrompt(doc: Document, store: HistoryStore, prompt: CommentPrompt): void {
  doc.querySelector(`#${COMMENT_PANEL_ID}`)?.remove();
  const context = buildContext(doc, store, prompt);
  const { panel, input } = context;
  panel.append(
    buildHeader(context),
    ...buildPicker(context),
    buildInputRow(context),
    buildSuggestionList(context),
  );
  appendSuggestionChips(context);
  panel.append(buildUndoButton(context));
  doc.body.append(panel);
  input.focus();
}
