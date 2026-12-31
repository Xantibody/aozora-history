import type {
  AccountPair,
  Reservation,
  ReservationGroup,
  ReservationState,
  Settlement,
} from "./domain/reservation.ts";
import { RESERVATION_PANEL_ID, buildReservationPanel } from "./reservation-view.ts";
import { fillTransferForm, findTransferForm } from "./domain/transfer-form.ts";
import { findSettlement, pendingGroups, sameMove } from "./domain/reservation.ts";
import { COMMENT_PANEL_ID } from "./comment-prompt.ts";
import type { HistoryStore } from "./infrastructure/storage.ts";
import type { TransferInput } from "./domain/parser.ts";
import { latestSnapshot } from "./domain/ledger.ts";
import { parseTransferForm } from "./domain/parser.ts";
import { resolvePalette } from "./panel-style.ts";

/**
 * 銀行の振替ページで、予約した移動をフォームへ入力する。
 *
 * 開いただけでは何も入力せず、内容を見せて「入力する」を押されたときだけ
 * フォームへ入れる。「確認」「実行」は拡張からは押さない。お金を動かす最後の
 * 判断は、銀行の確認画面を見た人がする
 */

/** 確認・完了のモーダル。下の方のボタンに重ならないよう、出ている間はパネルを隠す */
const MODAL_SELECTOR = ".confirm-info";

/** 入力してから、画面に残っているかを確かめるまでの待ち時間。サイトの再描画を挟む */
const FILL_VERIFY_DELAY_MS = 300;

const FILLED = "入力しました。内容を確かめて「確認」へ進んでください";
const NOT_FILLED = "入力できませんでした。画面の口座と金額を確かめて、手で入力してください";
const CHANGED = "予約が変わっていたので、一覧を更新しました";

interface PanelState {
  doc: Document;
  store: HistoryStore;
  formOpen: boolean;
  /** 「あとで」を押した。振替ページを開き直すまで出さない */
  dismissed: boolean;
  groups: ReservationGroup[];
  /** いまの口座の一覧。口座の色を決めるために使う */
  accounts: AccountPair["from"][];
  theme: string | null;
  /** フォームへ入力した予約。後から予約が増えて合計が変わっていても、これを済みにする */
  filled: ReservationGroup | null;
  message: string;
  verifyTimer: ReturnType<typeof setTimeout> | undefined;
  redraw: () => void;
}

function idsOf(reservations: Reservation[]): string[] {
  return reservations.map(({ id }) => id);
}

function sameGroup(left: ReservationGroup, right: ReservationGroup): boolean {
  return (
    sameMove(left, right) &&
    idsOf(left.reservations).join(" ") === idsOf(right.reservations).join(" ")
  );
}

/** サイトの再描画で消されることがあるため、入力した内容が残っているかを確かめて伝える */
function verifyFill(state: PanelState, group: ReservationGroup): void {
  state.verifyTimer = setTimeout(() => {
    const entered = parseTransferForm(state.doc);
    state.message = entered !== null && sameMove(entered, group) ? FILLED : NOT_FILLED;
    state.redraw();
  }, FILL_VERIFY_DELAY_MS);
}

/** 見せた後に他のタブや端末で片づいていることがあるため、入力の直前に読み直す */
async function fill(state: PanelState, group: ReservationGroup): Promise<void> {
  clearTimeout(state.verifyTimer);
  state.groups = pendingGroups(await state.store.reservations.load());
  const current = state.groups.some((candidate) => sameGroup(candidate, group));
  if (current && fillTransferForm(state.doc, group)) {
    state.filled = group;
    verifyFill(state, group);
    return;
  }
  state.message = current ? NOT_FILLED : CHANGED;
  state.redraw();
}

/** 確認・完了のモーダルとコメント欄が出ている間は、場所を譲る */
function updateVisibility(doc: Document, panel: HTMLElement): void {
  const covered =
    doc.querySelector(MODAL_SELECTOR) !== null ||
    doc.querySelector(`#${COMMENT_PANEL_ID}`) !== null;
  const display = covered ? "none" : "flex";
  // 同じ値でも書けばDOMの変化として届き、監視が回り続けてしまう
  if (panel.style.display !== display) {
    panel.style.display = display;
  }
}

function draw(state: PanelState): void {
  const { doc } = state;
  doc.querySelector(`#${RESERVATION_PANEL_ID}`)?.remove();
  if (!state.formOpen || state.dismissed || state.groups.length === 0) {
    return;
  }
  const panel = buildReservationPanel({
    doc,
    palette: resolvePalette(doc, state.theme),
    groups: state.groups,
    accounts: state.accounts,
    message: state.message,
    onFill: (group) => {
      void fill(state, group);
    },
    onLater: () => {
      state.dismissed = true;
      state.redraw();
    },
  });
  updateVisibility(doc, panel);
  doc.body.append(panel);
}

async function refresh(state: PanelState): Promise<void> {
  const [reservations, snapshots, theme] = await Promise.all([
    state.store.reservations.load(),
    state.store.loadSnapshots(),
    state.store.loadTheme(),
  ]);
  state.groups = pendingGroups(reservations);
  state.accounts = latestSnapshot(snapshots)?.accounts ?? [];
  state.theme = theme;
  state.redraw();
}

/** フォームが出た・消えたときに、前のフォームのことを忘れる */
function switchForm(state: PanelState, open: boolean): void {
  state.formOpen = open;
  state.dismissed = false;
  state.message = "";
  clearTimeout(state.verifyTimer);
  // 消えただけでは忘れない。完了の表示へ進むときに、フォームが外れるかもしれない
  if (open) {
    state.filled = null;
  }
}

function handleMutation(state: PanelState): void {
  const open = findTransferForm(state.doc) !== null;
  if (open !== state.formOpen) {
    switchForm(state, open);
    void refresh(state);
    return;
  }
  const panel = state.doc.querySelector<HTMLElement>(`#${RESERVATION_PANEL_ID}`);
  if (panel !== null) {
    updateVisibility(state.doc, panel);
  }
}

/** 予約の状態を変え、一覧に反映する */
async function mark(state: PanelState, ids: string[], next: ReservationState): Promise<void> {
  // 予約と関係のない振替のたびに書き込むと、中身が同じでも同期が走る
  if (ids.length > 0) {
    await state.store.reservations.mark(ids, next);
  }
  await refresh(state);
}

/**
 * 入力した予約どおりの振替ならその予約、手で入れた振替なら内容で探す。
 * 入力した後に別の画面で片づいていることがあるため、いまも未実行のものに限る
 */
async function settlementOf(state: PanelState, transfer: TransferInput): Promise<Settlement> {
  const { filled } = state;
  const reservations = await state.store.reservations.load();
  if (filled !== null && sameMove(filled, transfer)) {
    const ids = new Set(idsOf(filled.reservations));
    const settled = reservations.filter(({ id, state: now }) => now === "pending" && ids.has(id));
    if (settled.length > 0) {
      return { settled, candidates: [] };
    }
  }
  return findSettlement(reservations, transfer);
}

async function settle(state: PanelState, transfer: TransferInput): Promise<Settlement> {
  const settlement = await settlementOf(state, transfer);
  // 入力した内容はこの振替で使い終わった。次の振替を、済んだ予約と取り違えない
  state.filled = null;
  state.message = "";
  await mark(state, idsOf(settlement.settled), "done");
  return settlement;
}

export interface ReservationPanel {
  /** DOMが変わるたびに呼ぶ。振替フォームが出たら一覧を出す */
  handleMutation: () => void;
  /** 振替が成立したときに呼ぶ。片づいた予約があれば済みにする */
  settle: (transfer: TransferInput) => Promise<Settlement>;
  /** 予約の状態を変える。storeを直に変えると、一覧に古い予約が残る */
  mark: (ids: string[], state: ReservationState) => Promise<void>;
  cancel: () => void;
}

function initialState(doc: Document, store: HistoryStore): PanelState {
  const state: PanelState = {
    doc,
    store,
    formOpen: false,
    dismissed: false,
    groups: [],
    accounts: [],
    theme: null,
    filled: null,
    message: "",
    verifyTimer: undefined,
    // 描画はボタンの操作を渡し、その操作は描画を呼ぶ。輪を切るため後から入れる
    redraw: (): void => undefined,
  };
  state.redraw = (): void => draw(state);
  return state;
}

export function createReservationPanel(doc: Document, store: HistoryStore): ReservationPanel {
  const state = initialState(doc, store);
  // ダッシュボードで予約を書いてから戻ってきたときに、開き直さなくても出す
  const onVisible = (): void => {
    if (doc.visibilityState === "visible" && state.formOpen) {
      void refresh(state);
    }
  };
  doc.addEventListener("visibilitychange", onVisible);
  return {
    handleMutation: (): void => handleMutation(state),
    settle: (transfer) => settle(state, transfer),
    mark: (ids, next) => mark(state, ids, next),
    cancel: (): void => {
      clearTimeout(state.verifyTimer);
      doc.removeEventListener("visibilitychange", onVisible);
    },
  };
}
