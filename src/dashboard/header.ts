import { DAY_MS, primaryStatements } from "../domain/statement.ts";
import { INK, INK_SOFT, SUCCESS, SURFACE, WARNING, el, signedCell } from "./dom.ts";
import type { RenderContext, UiState, ViewTab } from "./context.ts";
import { latestRecordAt, workspaceSummaries, workspaceTotals } from "../domain/ledger.ts";
import { searchButton, settingsButton, themeButton } from "./header-buttons.ts";
import type { WorkspaceSummary } from "../domain/ledger.ts";
import { accountStrip } from "./account-strip.ts";
import { formatShortDateTime } from "./format.ts";
import { icon } from "./icons.ts";
import { inPeriod } from "./period.ts";
import { monthNav } from "./month-nav.ts";

/** 記録がこれだけ止まっていたら、銀行サイトの変更に追従できていない可能性を警告する */
const STALE_DAYS = 7;
const STALE_AFTER_MS = STALE_DAYS * DAY_MS;

const STATUS_ICON_SIZE = 13;

function staleWarning(): HTMLElement {
  const warning = el(
    "span",
    `stale-warning inline-flex items-center gap-1.5 font-medium ${WARNING}`,
  );
  warning.append(icon("triangle-alert", STATUS_ICON_SIZE), "7日以上記録が増えていません");
  warning.title =
    "銀行サイトを見ても記録されない場合、サイトの変更に拡張が追従できていない可能性があります";
  return warning;
}

function syncMark(): HTMLElement {
  const mark = el("span", `sync-ok shrink-0 ${SUCCESS}`);
  mark.append(icon("circle-check", STATUS_ICON_SIZE));
  return mark;
}

function failedMark(): HTMLElement {
  const mark = el("span", `sync-failed-mark shrink-0 ${WARNING}`);
  mark.append(icon("triangle-alert", STATUS_ICON_SIZE));
  return mark;
}

type SyncFailure = NonNullable<RenderContext["data"]["syncFailure"]>;

/** 出す同期の失敗。同期をやめた端末に、やめる前の失敗を出し続けない */
function currentFailure(ctx: RenderContext): SyncFailure | null {
  return ctx.data.syncConfig === null ? null : ctx.data.syncFailure;
}

/**
 * 同期の失敗。ヘッダーにはどこで何が失敗したかだけを出し、詳細は設定画面で読む。
 * 記録の鮮度とは別に出す。記録が古いときや、まだないときこそ、取り込めない理由が要る
 */
function syncFailedEl(failure: SyncFailure): HTMLElement {
  const node = el(
    "span",
    `sync-failed inline-flex items-center gap-1.5 text-[11.5px] font-medium ${WARNING}`,
  );
  node.append(failedMark(), failure.summary);
  node.title = `同期失敗 ${formatShortDateTime(failure.at)} · 詳細は設定画面`;
  return node;
}

function lastSyncedEl(lastSyncedAt: number | null): HTMLElement {
  return el(
    "span",
    "last-synced",
    lastSyncedAt === null ? "まだ同期していません" : `同期済 ${formatShortDateTime(lastSyncedAt)}`,
  );
}

/** 失敗しているあいだは、同期できている印と最終同期は出さない。失敗の表示が代わりになる */
function freshnessParts(ctx: RenderContext, latest: number): HTMLElement[] {
  const failed = currentFailure(ctx) !== null;
  const parts = [
    ...(failed ? [] : [syncMark()]),
    el("span", "latest-record max-sm:hidden", `最終記録 ${formatShortDateTime(latest)}`),
  ];
  if (ctx.data.syncConfig === null || failed) {
    return parts;
  }
  return [
    ...parts,
    el("span", "freshness-separator max-sm:hidden", " · "),
    lastSyncedEl(ctx.data.lastSyncedAt),
  ];
}

/**
 * 取り込めなかった理由。ここから銀行サイトを開く導線は置かない。
 * 銀行のセッションは短く、押してもログイン画面が開くだけに終わるため
 * (取り込めるのは、利用者が自分でログインしているあいだだけ)
 */
function needsBankTab(): HTMLElement {
  const note = el("span", "needs-bank-tab", "銀行サイトを開くと更新されます");
  note.title = "残高と明細は、ログイン中の銀行サイトのタブでしか取り込めません";
  return note;
}

/**
 * 開いた時点の取り込みの状況。銀行サイトのタブがなければ画面の記録は
 * 古いままになるため、黙って出さずに理由を添える
 */
function collectState(ctx: RenderContext): HTMLElement | null {
  if (ctx.data.collectState === "collecting") {
    return el("span", "collecting", "取り込み中…");
  }
  if (ctx.data.collectState === "needs-bank-tab") {
    return needsBankTab();
  }
  return null;
}

/**
 * ヘッダー右上の鮮度表示。記録が止まっていたら警告に差し替える。
 * アイコンは状態の合図でしかないため、必ず文言と併記する
 */
function freshness(ctx: RenderContext, latest: number): HTMLElement {
  const node = el(
    "span",
    `freshness inline-flex items-center gap-1.5 text-right text-[11.5px] ${INK_SOFT}`,
  );
  const collect = collectState(ctx);
  if (collect !== null) {
    node.append(collect, el("span", "freshness-separator max-sm:hidden", " · "));
  }
  if (ctx.now() - latest > STALE_AFTER_MS) {
    node.append(staleWarning());
    return node;
  }
  node.append(...freshnessParts(ctx, latest));
  return node;
}

/** 期間の増減ラベル。「7月」のように月名または期間の種類を添える */
function periodLabel(state: UiState): string {
  if (state.monthValue !== "") {
    const [, month] = state.monthValue.split("-").map(Number);
    return `${month}月`;
  }
  if (state.periodFrom !== null || state.periodToExclusive !== null) {
    return "期間内";
  }
  return "全期間";
}

const TABS: { key: ViewTab; label: string }[] = [
  { key: "log", label: "ログ" },
  { key: "balance", label: "残高" },
  { key: "reserve", label: "予約" },
];

const TAB_BASE =
  "view-tab min-h-11 cursor-pointer border-b-2 bg-transparent px-0.5 pt-2 pb-2.5 text-sm transition-colors " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";

function tabButton(ctx: RenderContext, def: { key: ViewTab; label: string }): HTMLElement {
  const selected = def.key === ctx.state.activeTab;
  const tab = el(
    "button",
    selected
      ? `${TAB_BASE} active border-[#0f172a] font-bold ${INK} dark:border-[#e6ecf3]`
      : `${TAB_BASE} border-transparent ${INK_SOFT}`,
    def.label,
  );
  tab.setAttribute("role", "tab");
  tab.setAttribute("aria-selected", String(selected));
  tab.addEventListener("click", () => {
    ctx.state.activeTab = def.key;
    ctx.draw();
  });
  return tab;
}

function viewTabs(ctx: RenderContext): HTMLElement {
  const tabs = el("div", "view-tabs flex gap-6 max-sm:hidden");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "表示切り替え");
  for (const def of TABS) {
    tabs.append(tabButton(ctx, def));
  }
  return tabs;
}

/** 残高ページの合計。このページの主役なので大きく取る */
function summaryLabel(ctx: RenderContext, delta: number): HTMLElement {
  const label = el("div", `text-[11.5px] tracking-[.04em] ${INK_SOFT}`);
  label.append(`合計残高 · ${periodLabel(ctx.state)} `);
  const deltaCell = signedCell(delta);
  deltaCell.classList.add("total-delta", "text-sm", "font-bold");
  label.append(deltaCell);
  return label;
}

function bigBalance(balance: number): HTMLElement {
  const big = el(
    "div",
    `total-balance text-4xl font-bold tracking-[-.02em] tabular-nums ${INK}`,
    balance.toLocaleString("ja-JP"),
  );
  big.append(el("span", "text-base font-medium", "円"));
  return big;
}

/** ログページの帯と同じ数え方。2ページで違う合計を出さないための1本 */
function summariesInPeriod(ctx: RenderContext): WorkspaceSummary[] {
  return workspaceSummaries(ctx.data.snapshots, ctx.reading.changes, (ms) =>
    inPeriod(ctx.state, ms),
  );
}

function totalSummary(ctx: RenderContext): HTMLElement {
  const inside = summariesInPeriod(ctx);
  const summary = el("div", "total-summary pt-1 pb-3");
  summary.append(summaryLabel(ctx, workspaceTotals(inside).delta));
  // 大きい数字は期間内最新の合計。期間に記録が無ければ、いまの残高だけは出す
  const shown =
    inside.length > 0 ? inside : workspaceSummaries(ctx.data.snapshots, ctx.reading.changes);
  if (shown.length > 0) {
    summary.append(bigBalance(workspaceTotals(shown).balance));
  }
  return summary;
}

function headerTitle(ctx: RenderContext, latest: number | null): HTMLElement {
  const left = el(
    "div",
    "flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 sm:w-auto sm:flex-nowrap",
  );
  left.append(el("h1", `shrink-0 text-[15px] font-bold ${INK}`, "つかいわけ口座"));
  // 予約は月で絞らない。効かない操作は出さない
  if (latest !== null && ctx.state.activeTab !== "reserve") {
    left.append(monthNav(ctx));
  }
  return left;
}

function headerStatus(ctx: RenderContext, latest: number | null): HTMLElement {
  const side = el("div", "flex min-w-0 items-center gap-2 max-sm:w-full sm:gap-3");
  // 狭い幅では鮮度が1行を占めるので、設定は下部バーに任せて歯車を出さない
  if (latest !== null) {
    side.append(freshness(ctx, latest));
  }
  const failure = currentFailure(ctx);
  if (failure !== null) {
    side.append(syncFailedEl(failure));
  }
  side.append(searchButton(ctx), themeButton(ctx), settingsButton(ctx));
  return side;
}

function headerTopRow(ctx: RenderContext, latest: number | null): HTMLElement {
  const row = el("div", "flex flex-wrap items-center justify-between gap-x-4 gap-y-1");
  row.append(headerTitle(ctx, latest), headerStatus(ctx, latest));
  return row;
}

/** つかいわけ口座の記録がまだない場合。明細だけあるならタブは出す */
function noRecordsBody(ctx: RenderContext): HTMLElement[] {
  const spacer = el("div", "pb-3");
  return primaryStatements(ctx.data.statements).length > 0 ? [spacer, viewTabs(ctx)] : [spacer];
}

/** 2段目に出す、ページごとの残高。予約のページは書く欄の口座に残高を添えるので出さない */
function pageSummary(ctx: RenderContext): HTMLElement {
  if (ctx.state.activeTab === "reserve") {
    return el("div", "pb-3");
  }
  return ctx.state.activeTab === "log" ? accountStrip(ctx) : totalSummary(ctx);
}

/**
 * ヘッダー。1段目にタイトル・月ナビ・鮮度・設定、2段目にページごとの残高、
 * 3段目にタブ。月ナビを独立した段にしていたのをやめ、4段積みを解消している
 */
export function header(ctx: RenderContext): HTMLElement {
  const node = el(
    "header",
    `dashboard-header border-b border-[#e8ebf0] ${SURFACE} dark:border-[#1e2733]`,
  );
  const inner = el("div", "mx-auto max-w-[1040px] px-4 pt-3.5 sm:px-7");
  node.append(inner);
  const latest = latestRecordAt(ctx.data.snapshots, ctx.data.transfers);
  inner.append(headerTopRow(ctx, latest));
  if (latest === null) {
    inner.append(...noRecordsBody(ctx));
    return node;
  }
  inner.append(pageSummary(ctx), viewTabs(ctx));
  return node;
}
