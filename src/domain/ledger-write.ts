import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { Reservation, ReservationState } from "./reservation.ts";
import { appendSnapshot, transferKey } from "./ledger.ts";
import { commentText, transferCommentKey } from "./comments.ts";
import type { Comments } from "./comments.ts";
import type { LedgerData } from "./merge.ts";
import type { StatementEntry } from "./statement.ts";
import { changeState } from "./reservation.ts";
import { mergeLedgers } from "./merge.ts";
import { mergeStatements } from "./statement.ts";

/**
 * 台帳への書き込み。
 *
 * 「いまの台帳を読み、書き足し、書き戻す」を別々の画面が同時にすると、先に書いた方が
 * 消える。書き戻す内容ではなく何をしたいかを値で表し、いまの台帳へ当てはめるのは
 * 1か所(background)に集める。画面からbackgroundへ送れるよう、関数は持たせない
 */
export type LedgerWrite = LedgerChange & {
  /** 答えが返らず送り直したもの。もう台帳に入っているかもしれない */
  resent?: boolean;
};

/** atは頼んだ時刻。書いた時刻にすると、送り直した編集が、間に書かれた新しい編集に勝つ */
type LedgerChange =
  | { kind: "addSnapshot"; snapshot: BalanceSnapshot }
  | { kind: "addTransfer"; transfer: TransferRecord }
  | { kind: "deleteTransfer"; transfer: TransferRecord; at: number }
  | { kind: "mergeStatements"; statements: StatementEntry[] }
  | { kind: "setComment"; key: string; text: string; at: number }
  | { kind: "addReservation"; reservation: Reservation }
  | { kind: "markReservations"; ids: string[]; state: ReservationState; at: number }
  | { kind: "mergeLedger"; ledger: LedgerData };

/** 空のコメントは削除。キーごと消さず削除の記録(tombstone)を残し、同期で復活しないようにする */
function commentEntry(key: string, text: string, at: number): Comments {
  return { [key]: { text: text.trim(), updatedAt: at } };
}

/** 振替を削除する。同期で復活しないよう削除の記録を残し、コメントも削除する */
function deleteTransfer(ledger: LedgerData, transfer: TransferRecord, at: number): LedgerData {
  const key = transferKey(transfer);
  const commentKey = transferCommentKey(transfer);
  const commented = commentText(ledger.comments, commentKey) !== "";
  return {
    ...ledger,
    transfers: ledger.transfers.filter((record) => transferKey(record) !== key),
    deletions: { ...ledger.deletions, [key]: at },
    comments: { ...ledger.comments, ...(commented ? commentEntry(commentKey, "", at) : {}) },
  };
}

function applyChange(ledger: LedgerData, write: LedgerChange): LedgerData {
  switch (write.kind) {
    case "addSnapshot": {
      return { ...ledger, snapshots: appendSnapshot(ledger.snapshots, write.snapshot) };
    }
    case "addTransfer": {
      return { ...ledger, transfers: [...ledger.transfers, write.transfer] };
    }
    case "deleteTransfer": {
      return deleteTransfer(ledger, write.transfer, write.at);
    }
    case "mergeStatements": {
      return { ...ledger, statements: mergeStatements(ledger.statements, write.statements) };
    }
    case "setComment": {
      const entry = commentEntry(write.key, write.text, write.at);
      return { ...ledger, comments: { ...ledger.comments, ...entry } };
    }
    case "addReservation": {
      return { ...ledger, reservations: [...ledger.reservations, write.reservation] };
    }
    case "markReservations": {
      return { ...ledger, reservations: changeState(ledger.reservations, write.ids, write) };
    }
    default: {
      return mergeLedgers(ledger, write.ledger);
    }
  }
}

const EMPTY: LedgerData = {
  snapshots: [],
  transfers: [],
  statements: [],
  comments: {},
  deletions: {},
  reservations: [],
};

/** 頼んだ後に変わっていない予約だけを対象にする */
function withoutNewer(
  ledger: LedgerData,
  write: Extract<LedgerChange, { kind: "markReservations" }>,
): LedgerChange {
  const older = ledger.reservations.filter(({ updatedAt }) => updatedAt < write.at);
  const olderIds = new Set(older.map(({ id }) => id));
  return { ...write, ids: write.ids.filter((id) => olderIds.has(id)) };
}

/**
 * 送り直された書き込みを、今度は何度届いても同じ結果になる形に直す。
 *
 * もう書かれていたり、間に新しい変更が書かれていたりする。そのまま当てはめると、
 * 重複や古い残高が最新として残り、新しい編集が前の内容に戻る。記録は同期と同じ決まりで
 * 取り込み、状態の変更は新しいものに譲る。残りの書き込みは、もともと繰り返しても変わらない
 */
function asRepeatable(ledger: LedgerData, write: LedgerChange): LedgerChange {
  const merging = (part: Partial<LedgerData>): LedgerChange => ({
    kind: "mergeLedger",
    ledger: { ...EMPTY, ...part },
  });
  switch (write.kind) {
    case "addSnapshot": {
      return merging({ snapshots: [write.snapshot] });
    }
    case "addTransfer": {
      return merging({ transfers: [write.transfer] });
    }
    case "addReservation": {
      return merging({ reservations: [write.reservation] });
    }
    case "setComment": {
      return merging({ comments: commentEntry(write.key, write.text, write.at) });
    }
    case "markReservations": {
      return withoutNewer(ledger, write);
    }
    default: {
      return write;
    }
  }
}

/** いまの台帳に書き込みを当てはめる */
export function applyLedgerWrite(ledger: LedgerData, write: LedgerWrite): LedgerData {
  return applyChange(ledger, write.resent === true ? asRepeatable(ledger, write) : write);
}
