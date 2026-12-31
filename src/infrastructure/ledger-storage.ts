import type { LedgerData } from "../domain/merge.ts";
import type { StorageArea } from "./storage.ts";
import { migrateComment } from "../domain/comments.ts";

/** 台帳のそれぞれの記録を置くstorageキー */
export const LEDGER_KEY = {
  snapshots: "balanceSnapshots",
  transfers: "transferRecords",
  statements: "statementEntries",
  comments: "comments",
  deletions: "transferDeletions",
  /** 端末間で同期するため、予約も台帳に含める */
  reservations: "transferReservations",
} as const satisfies Record<keyof LedgerData, string>;

/** 台帳本体を構成するstorageキー。同期のトリガー判定に使う */
export const LEDGER_KEYS = Object.values(LEDGER_KEY);

async function read<Part>(storage: StorageArea, key: string, empty: Part): Promise<Part> {
  const items = await storage.get(key);
  return (items[key] as Part | undefined) ?? empty;
}

async function loadComments(storage: StorageArea): Promise<LedgerData["comments"]> {
  const stored = await read<Record<string, unknown>>(storage, LEDGER_KEY.comments, {});
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => [key, migrateComment(value)]),
  );
}

/** 台帳の記録を1種類ずつ読む。まだ何もなければ空を返す */
export const ledgerReaders: {
  [Part in keyof LedgerData]: (storage: StorageArea) => Promise<LedgerData[Part]>;
} = {
  snapshots: (storage) => read(storage, LEDGER_KEY.snapshots, []),
  transfers: (storage) => read(storage, LEDGER_KEY.transfers, []),
  statements: (storage) => read(storage, LEDGER_KEY.statements, []),
  comments: loadComments,
  deletions: (storage) => read(storage, LEDGER_KEY.deletions, {}),
  reservations: (storage) => read(storage, LEDGER_KEY.reservations, []),
};

export async function loadLedger(storage: StorageArea): Promise<LedgerData> {
  const [snapshots, transfers, statements, comments, deletions, reservations] = await Promise.all([
    ledgerReaders.snapshots(storage),
    ledgerReaders.transfers(storage),
    ledgerReaders.statements(storage),
    ledgerReaders.comments(storage),
    ledgerReaders.deletions(storage),
    ledgerReaders.reservations(storage),
  ]);
  return { snapshots, transfers, statements, comments, deletions, reservations };
}
