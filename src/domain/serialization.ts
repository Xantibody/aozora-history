import type { AccountRef, SubAccount } from "./parser.ts";
import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import type { CommentEntry, Comments } from "./comments.ts";
import type { Reservation, ReservationState } from "./reservation.ts";
import type { LedgerData } from "./merge.ts";
import type { StatementEntry } from "./statement.ts";
import { moveProblem } from "./reservation-rules.ts";

class FormatError extends Error {
  public constructor(section: string) {
    super(`${section}の形式が正しくありません`);
    this.name = "FormatError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAccount(value: unknown): SubAccount {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.balance !== "number"
  ) {
    throw new FormatError("口座");
  }
  return { id: value.id, name: value.name, balance: value.balance };
}

function parseSnapshot(value: unknown): BalanceSnapshot {
  if (!isRecord(value) || typeof value.takenAt !== "number" || !Array.isArray(value.accounts)) {
    throw new FormatError("スナップショット");
  }
  return {
    takenAt: value.takenAt,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    accounts: value.accounts.map((account) => parseAccount(account)),
  };
}

function parseAccountRef(value: unknown, section: string): AccountRef {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") {
    throw new FormatError(section);
  }
  return { id: value.id, name: value.name };
}

function parseTransfer(value: unknown): TransferRecord {
  if (
    !isRecord(value) ||
    typeof value.transferredAt !== "number" ||
    typeof value.amount !== "number"
  ) {
    throw new FormatError("振替");
  }
  return {
    transferredAt: value.transferredAt,
    from: parseAccountRef(value.from, "振替"),
    to: parseAccountRef(value.to, "振替"),
    amount: value.amount,
  };
}

function parseStatement(value: unknown): StatementEntry {
  if (
    !isRecord(value) ||
    typeof value.entryNumber !== "string" ||
    typeof value.valueDate !== "string" ||
    typeof value.amount !== "number" ||
    typeof value.balance !== "number"
  ) {
    throw new FormatError("入出金明細");
  }
  return {
    entryNumber: value.entryNumber,
    valueDate: value.valueDate,
    amount: value.amount,
    balance: value.balance,
    remark: typeof value.remark === "string" ? value.remark : "",
    // どの口座の明細かを落とすと代表口座の明細として扱われ、つかいわけ口座間の
    // 移動が「普通預金 → 振替 03: 支払い箱」のような経由行に化ける。
    // 口座別明細を取り込む前のファイル・R2オブジェクトには付いていない
    ...(typeof value.accountId === "string" ? { accountId: value.accountId } : {}),
  };
}

const RESERVATION_STATES = new Set<unknown>(["pending", "done", "deleted"]);

function isReservationState(value: unknown): value is ReservationState {
  return RESERVATION_STATES.has(value);
}

function parseReservation(value: unknown): Reservation {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.amount !== "number" ||
    !isReservationState(value.state) ||
    typeof value.createdAt !== "number" ||
    typeof value.updatedAt !== "number"
  ) {
    throw new FormatError("予約");
  }
  const reservation = {
    id: value.id,
    from: parseAccountRef(value.from, "予約"),
    to: parseAccountRef(value.to, "予約"),
    amount: value.amount,
    memo: typeof value.memo === "string" ? value.memo : "",
    state: value.state,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
  // 形は合っていても、決まりを外れた予約は銀行の画面へ入力させない
  if (moveProblem(reservation) !== null) {
    throw new FormatError("予約");
  }
  return reservation;
}

function parseCommentEntry(value: unknown): CommentEntry {
  // tombstone化以前のエクスポート・R2オブジェクトはコメントが文字列
  if (typeof value === "string") {
    return { text: value, updatedAt: 0 };
  }
  if (isRecord(value) && typeof value.text === "string" && typeof value.updatedAt === "number") {
    return { text: value.text, updatedAt: value.updatedAt };
  }
  throw new FormatError("コメント");
}

function parseComments(value: unknown): Comments {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new FormatError("コメント");
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, parseCommentEntry(entry)]),
  );
}

function parseDeletions(value: unknown): Record<string, number> {
  if (value === undefined) {
    return {};
  }
  if (!isRecord(value)) {
    throw new FormatError("削除の記録");
  }
  for (const deletedAt of Object.values(value)) {
    if (typeof deletedAt !== "number") {
      throw new FormatError("削除の記録");
    }
  }
  return value as Record<string, number>;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("JSONとして読み込めませんでした");
  }
}

/** 未定義のセクションは空配列として扱う。古い形式のファイルも読めるようにするため */
function parseSection(value: unknown, section: string): unknown[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new FormatError(section);
  }
  return value;
}

/** R2オブジェクト・エクスポートファイルと同じ形式のJSONを検証しつつ読み込む */
export function parseLedgerJson(text: string): LedgerData {
  const parsed = parseJson(text);
  if (!isRecord(parsed)) {
    throw new FormatError("データ全体");
  }
  const snapshots = parseSection(parsed.snapshots, "スナップショット");
  const transfers = parseSection(parsed.transfers, "振替");
  const statements = parseSection(parsed.statements, "入出金明細");
  const reservations = parseSection(parsed.reservations, "予約");
  return {
    snapshots: snapshots.map((snapshot) => parseSnapshot(snapshot)),
    transfers: transfers.map((transfer) => parseTransfer(transfer)),
    statements: statements.map((statement) => parseStatement(statement)),
    comments: parseComments(parsed.comments),
    deletions: parseDeletions(parsed.deletions),
    reservations: reservations.map((reservation) => parseReservation(reservation)),
  };
}
