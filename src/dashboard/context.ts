import type { DashboardData, DashboardHandlers } from "./data.ts";
import { applyBounds, monthOf } from "./period.ts";
import type { AccountColor } from "./dom.ts";
import type { LedgerReading } from "../domain/ledger-reading.ts";
import type { Paging } from "./paging.ts";
import { initialPaging } from "./paging.ts";
import { lastUsedPair } from "../domain/reservation.ts";

// 記録の型は data.ts にある。読む側はどちらから来た型かを意識しなくてよい
export type {
  DashboardData,
  DashboardHandlers,
  DashboardOptions,
  ThemePreference,
} from "./data.ts";

/**
 * 「ログ」は毎日開いて取引を読むページ、「残高」は週に数回、口座の配分と
 * 推移を見るページ、「予約」はこれから動かす移動を書き溜めるページ。
 * 1画面に全部載せると情報量が多すぎるため役割で分けている
 */
export type ViewTab = "log" | "balance" | "reserve";

export type LogFilter = "all" | "transfer" | "in" | "out";
type StatementFilter = "all" | "in" | "out";

/** 金額の揺れ検索の、近さの段階。同額 → ほぼ同額(±10%) → 同じ桁(±50%) */
export const SAME_TIER = 0;
export const NEAR_TIER = 1;
export const SCALE_TIER = 2;
export type SearchTier = typeof SAME_TIER | typeof NEAR_TIER | typeof SCALE_TIER;

/** 適用済みの検索。ログの絞り込みとして月・口座・種類のフィルタとANDで効く */
export type AppliedSearch =
  | { kind: "text"; query: string }
  | { kind: "amount"; amount: number; tier: SearchTier };

/** 書きかけの予約。同期や取り込みで描き直しても消えないよう、画面の状態として持つ */
interface ReservationDraft {
  fromId: string;
  toId: string;
  amount: string;
  memo: string;
}

/** 再描画をまたいで保持するUI状態(選択中のタブ・期間・フィルタなど) */
export interface UiState {
  view: "dashboard" | "settings";
  activeTab: ViewTab;
  logFilter: LogFilter;
  statementFilter: StatementFilter;
  filterAccountId: string | null;
  detailOpen: boolean;
  /**
   * 推移で選んだ区間。残高ページで選び、ログページで絞り込みとして効く。
   * ページをまたいで保つことで「この山は何だったのか」を辿れる
   */
  selectedSpan: { from: number; to: number } | null;
  periodFrom: number | null;
  periodToExclusive: number | null;
  periodFromValue: string;
  periodToValue: string;
  monthValue: string;
  /** ログと残高スナップショット一覧の、いま並べている件数 */
  logPaging: Paging;
  snapshotPaging: Paging;
  /** 同期の欄で押した操作の結果と、その時刻。より後の同期の失敗には譲る */
  syncStatus: string;
  syncStatusAt: number;
  importStatus: string;
  /** 検索パレットの開閉と入力中のクエリ。テーマと違い保存しない(開き直したらリセット) */
  searchOpen: boolean;
  searchQuery: string;
  /** 金額の揺れ検索で選んでいる近さの段階 */
  searchTier: SearchTier;
  /** 適用済みの検索。nullなら未適用 */
  appliedSearch: AppliedSearch | null;
  reservationDraft: ReservationDraft;
  /** 予約できなかった理由。なければ空文字 */
  reservationError: string;
  /** 予約を保存している間。書く欄を使えなくする */
  reservationSaving: boolean;
  reservationDoneOpen: boolean;
}

/**
 * 予約の書き始め。動かす口座はだいたい決まっているので、最後に使った口座を入れておく。
 * 入れるのは開いたときの1回だけ。描き直すたびに入れると、書いている途中に他の端末の
 * 予約が届いたとき、口座が黙って入れ替わる
 */
function startingDraft({ reservations, snapshots }: DashboardData): ReservationDraft {
  const pair = lastUsedPair(reservations, snapshots.at(-1)?.accounts ?? []);
  return { fromId: pair?.from.id ?? "", toId: pair?.to.id ?? "", amount: "", memo: "" };
}

/**
 * 開いたときは当月を表示する。記録が増えるほど全期間は見るものが多くなり、
 * 直近の出入りを確かめたいという普段の使い方から遠ざかるため
 */
export function initialUiState(data: DashboardData, now: () => number = Date.now): UiState {
  const state: UiState = {
    view: "dashboard",
    activeTab: "log",
    logFilter: "all",
    statementFilter: "all",
    filterAccountId: null,
    detailOpen: false,
    selectedSpan: null,
    periodFrom: null,
    periodToExclusive: null,
    periodFromValue: "",
    periodToValue: "",
    monthValue: monthOf(now()),
    logPaging: initialPaging(),
    snapshotPaging: initialPaging(),
    syncStatus: "",
    syncStatusAt: 0,
    importStatus: "",
    searchOpen: false,
    searchQuery: "",
    searchTier: NEAR_TIER,
    appliedSearch: null,
    reservationDraft: startingDraft(data),
    reservationError: "",
    reservationSaving: false,
    reservationDoneOpen: false,
  };
  applyBounds(state);
  return state;
}

/** 各セクションの描画関数に渡す描画コンテキスト */
export interface RenderContext {
  root: HTMLElement;
  data: DashboardData;
  /**
   * 記録から読み取ったお金の動き(振替・説明できない増減・ログの行)。集計と表示は
   * こちらを使う。dataは保存された記録そのもので、定額自動振替のように拡張が
   * 検知できない口座間の移動が入っていないため、そのまま集計すると収支が合わない
   */
  reading: LedgerReading;
  /** 口座の色。並び順で決めるため、口座一覧を持っている描画側で解決する */
  colorOf: (accountId: string) => AccountColor;
  handlers: DashboardHandlers;
  state: UiState;
  now: () => number;
  draw: () => void;
}
