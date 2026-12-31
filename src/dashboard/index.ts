import {
  AUTO_TRANSFERS_KEY,
  LAST_COLLECT_KEY,
  LAST_SYNCED_KEY,
  LEDGER_KEYS,
  REGULAR_TRANSFERS_KEY,
  SYNC_FAILURE_KEY,
} from "../infrastructure/storage.ts";
import type { DashboardData, DashboardHandlers } from "./render.ts";
import {
  applyLedger,
  applyStored,
  deleteTransfer,
  importFile,
  loadDashboardData,
  loadStoredState,
  sameAsShown,
} from "./stored-data.ts";
import type { FetchLike } from "../infrastructure/r2client.ts";
import type { HistoryStore } from "../infrastructure/storage.ts";
import { R2Client } from "../infrastructure/r2client.ts";
import { applyTheme } from "./theme.ts";
import { createPageStore } from "../infrastructure/page-store.ts";
import { renderDashboard } from "./render.ts";
import { startCollectOnOpen } from "./collect-on-open.ts";
import { syncWithR2 } from "../infrastructure/r2sync.ts";

const fetchFn: FetchLike = (url, init) => fetch(url, init);

async function syncNow(store: HistoryStore, data: DashboardData): Promise<string> {
  if (data.syncConfig === null) {
    return "先に同期設定を保存してください";
  }
  try {
    const client = new R2Client(data.syncConfig, fetchFn, () => new Date());
    const merged = await syncWithR2(store, client);
    applyLedger(data, merged);
    return `同期しました（スナップショット${merged.snapshots.length}件・振替${merged.transfers.length}件）`;
  } catch {
    // 失敗は同期の手順が残す。結果の欄に写すと、あとの同期が成功しても残り続けるので、
    // 残った失敗を読み直して出すだけにする
    data.syncFailure = await store.syncStatus.loadSyncFailure();
    return "";
  }
}

function createHandlers(app: AppContext): DashboardHandlers {
  const { store, data } = app;
  return {
    onCommentChange: (key, text) => {
      // 再描画時に最新のコメントが出るようローカルにも反映する
      data.comments[key] = { text: text.trim(), updatedAt: Date.now() };
      void store.setComment(key, text);
    },

    onDeleteTransfer: (transfer) => {
      deleteTransfer(store, data, transfer);
    },

    onSaveSyncConfig: async (config) => {
      if (!config.accountId || !config.bucket || !config.accessKeyId || !config.secretAccessKey) {
        return "すべての項目を入力してください";
      }
      await store.saveSyncConfig(config);
      data.syncConfig = config;
      return "設定を保存しました";
    },

    onImportFile: (text) => importFile(store, data, text),

    onSyncNow: () => syncNow(store, data),

    onToggleDebug: (enabled) => {
      data.debugMode = enabled;
      void store.saveDebugMode(enabled);
    },

    onChangeTheme: (preference) => {
      data.theme = preference;
      applyTheme(document.documentElement, preference);
      void store.saveTheme(preference);
    },

    onRequestCollect: () => {
      void store.requestCollect();
    },

    onAddReservation: async (input) => {
      data.reservations = await store.reservations.add(input);
    },

    onMarkReservations: async (ids, state) => {
      data.reservations = await store.reservations.mark(ids, state);
    },
  };
}

interface AppContext {
  root: Element;
  store: HistoryStore;
  data: DashboardData;
  redraw: () => void;
}

/** 入力中か。再描画するとフォーカスを奪い、開いている選択肢も閉じてしまう */
function isEditing(app: AppContext): boolean {
  const active = document.activeElement;
  return (
    (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) &&
    app.root.contains(active)
  );
}

async function refreshFromStorage(app: AppContext): Promise<void> {
  const stored = await loadStoredState(app.store);
  if (sameAsShown(app.data, stored)) {
    return;
  }
  // 取り込みの結果が届いた合図。見送りも記録されるため、走ったかどうかは問わない
  const collected = JSON.stringify(stored.lastCollect) !== JSON.stringify(app.data.lastCollect);
  applyStored(app.data, stored);
  if (collected) {
    app.data.collectState = "idle";
  }
  // 入力中は見送る。dataには反映済みなので、次の描画で追いつく
  if (!isEditing(app)) {
    app.redraw();
  }
}

// 開いている間の変更(銀行サイトのタブでの記録・backgroundの自動同期)を反映する
function watchStorage(app: AppContext): void {
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    const watched = [
      ...LEDGER_KEYS,
      LAST_SYNCED_KEY,
      SYNC_FAILURE_KEY,
      AUTO_TRANSFERS_KEY,
      REGULAR_TRANSFERS_KEY,
      LAST_COLLECT_KEY,
    ];
    if (!watched.some((key) => key in changes)) {
      return;
    }
    void refreshFromStorage(app);
  });
}

// 起動時に他端末の記録を取り込む。取り込んだ変更は上の購読が拾って再描画する。
// 失敗は同期の手順が残し、上の購読が拾って画面に出すので、ここでは何もしない
async function initialSync(store: HistoryStore, data: DashboardData): Promise<void> {
  if (data.syncConfig === null) {
    return;
  }
  try {
    const client = new R2Client(data.syncConfig, fetchFn, () => new Date());
    await syncWithR2(store, client);
  } catch {
    // noop
  }
}

async function main(): Promise<void> {
  const root = document.querySelector<HTMLElement>("#app");
  if (root === null) {
    return;
  }
  const store = createPageStore();
  const data = await loadDashboardData(store);
  applyTheme(document.documentElement, data.theme);
  // ハンドラは再描画を呼び、その再描画はハンドラを渡して作る。輪を切るため、
  // 先に器を作ってから描画関数を入れる(ハンドラが呼ばれるのは描画の後)
  const app: AppContext = { root, store, data, redraw: (): void => undefined };
  app.redraw = renderDashboard(root, data, { handlers: createHandlers(app) });
  watchStorage(app);
  await Promise.all([initialSync(store, data), startCollectOnOpen(app, store)]);
}

void main();
