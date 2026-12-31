import { HistoryStore } from "./storage.ts";
import { createRemoteLedgerWriter } from "./ledger-writer.ts";

/**
 * 銀行のページとダッシュボードで使うHistoryStore。
 *
 * 読むのは直接、台帳への書き込みはbackgroundに頼む。画面ごとに書くと、
 * 重なったときに片方の記録が消える
 */
export function createPageStore(): HistoryStore {
  const write = createRemoteLedgerWriter((message) => browser.runtime.sendMessage(message));
  return new HistoryStore(browser.storage.local, Date.now, write);
}
