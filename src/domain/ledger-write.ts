import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { Reservation, ReservationState } from "./reservation.ts";
import { appendSnapshot, transferKey } from "./ledger.ts";
import { commentText, transferCommentKey } from "./comments.ts";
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

type LedgerChange =
  | { kind: "addSnapshot"; snapshot: BalanceSnapshot }
  | { kind: "addTransfer"; transfer: TransferRecord }
  | { kind: "deleteTransfer"; transfer: TransferRecord }
  | { kind: "mergeStatements"; statements: StatementEntry[] }
  | { kind: "setComment"; key: string; text: string }
  | { kind: "addReservation"; reservation: Reservation }
  | { kind: "markReservations"; ids: string[]; state: ReservationState }
  | { kind: "mergeLedger"; ledger: LedgerData };

type Clock = () => number;

/** 空のコメントは削除。キーごと消さず削除の記録(tombstone)を残し、同期で復活しないようにする */
function setComment(
  ledger: LedgerData,
  { key, text }: { key: string; text: string },
  now: Clock,
): LedgerData {
  const entry = { text: text.trim(), updatedAt: now() };
  return { ...ledger, comments: { ...ledger.comments, [key]: entry } };
}

/** 振替を削除する。同期で復活しないよう削除の記録を残し、コメントも削除する */
function deleteTransfer(ledger: LedgerData, transfer: TransferRecord, now: Clock): LedgerData {
  const key = transferKey(transfer);
  const rest = {
    ...ledger,
    transfers: ledger.transfers.filter((record) => transferKey(record) !== key),
    deletions: { ...ledger.deletions, [key]: now() },
  };
  const commentKey = transferCommentKey(transfer);
  return commentText(ledger.comments, commentKey) === ""
    ? rest
    : setComment(rest, { key: commentKey, text: "" }, now);
}

/** 足すはずの記録が、もう台帳にあるか。他の書き込みは繰り返しても増えないので問わない */
function isAlreadyAdded(ledger: LedgerData, write: LedgerWrite): boolean {
  if (write.kind === "addTransfer") {
    const key = transferKey(write.transfer);
    return ledger.transfers.some((record) => transferKey(record) === key);
  }
  if (write.kind === "addReservation") {
    return ledger.reservations.some(({ id }) => id === write.reservation.id);
  }
  return false;
}

function applyChange(ledger: LedgerData, write: LedgerChange, now: Clock): LedgerData {
  switch (write.kind) {
    case "addSnapshot": {
      return { ...ledger, snapshots: appendSnapshot(ledger.snapshots, write.snapshot) };
    }
    case "addTransfer": {
      return { ...ledger, transfers: [...ledger.transfers, write.transfer] };
    }
    case "deleteTransfer": {
      return deleteTransfer(ledger, write.transfer, now);
    }
    case "mergeStatements": {
      return { ...ledger, statements: mergeStatements(ledger.statements, write.statements) };
    }
    case "setComment": {
      return setComment(ledger, write, now);
    }
    case "addReservation": {
      return { ...ledger, reservations: [...ledger.reservations, write.reservation] };
    }
    case "markReservations": {
      const change = { state: write.state, at: now() };
      return { ...ledger, reservations: changeState(ledger.reservations, write.ids, change) };
    }
    default: {
      return mergeLedgers(ledger, write.ledger);
    }
  }
}

/** いまの台帳に書き込みを当てはめる */
export function applyLedgerWrite(ledger: LedgerData, write: LedgerWrite, now: Clock): LedgerData {
  return write.resent === true && isAlreadyAdded(ledger, write)
    ? ledger
    : applyChange(ledger, write, now);
}
