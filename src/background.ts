import { answerLedgerWrites, createLedgerWriter } from "./infrastructure/ledger-writer.ts";
import { AutoSync } from "./infrastructure/autosync.ts";
import type { FetchLike } from "./infrastructure/r2client.ts";
import { HistoryStore } from "./infrastructure/storage.ts";
import type { LedgerData } from "./domain/merge.ts";
import { R2Client } from "./infrastructure/r2client.ts";
import { pushToR2 } from "./infrastructure/r2sync.ts";

// 記録直後の連続した書き込み(スナップショット+振替など)を1回の同期にまとめる待ち時間
const SYNC_DELAY_MS = 3000;

const fetchFn: FetchLike = (url, init) => fetch(url, init);
// 台帳へ書くのはここだけ。銀行のページとダッシュボードからの書き込みも、同じ順番待ちに並べる
const writeLedger = createLedgerWriter(browser.storage.local, Date.now);
const store = new HistoryStore(browser.storage.local, Date.now, writeLedger);
const autoSync = new AutoSync(store, {
  runSync: (config): Promise<LedgerData> =>
    pushToR2(store, new R2Client(config, fetchFn, () => new Date())),
  delayMs: SYNC_DELAY_MS,
  onError: (_error): void => {
    /* empty */
  },
});

function setupBackground(): void {
  browser.action.onClicked.addListener(() => {
    void browser.tabs.create({ url: browser.runtime.getURL("dashboard.html") });
  });
  browser.runtime.onMessage.addListener(answerLedgerWrites(writeLedger));
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local") {
      autoSync.handleChange(changes);
    }
  });
}

void setupBackground();
