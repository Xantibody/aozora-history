import type { AccountRef, TransferInput } from "./parser.ts";

/**
 * これから動かすつもりの、つかいわけ口座間の移動。
 *
 * 思いついたときに書き溜めておき、銀行サイトを開いたときにまとめて片づける。
 * 片づける間隔(週に一度など)は人によるため予約には持たせず、済んだかどうか
 * だけを状態として持つ
 */

/**
 * deleted は削除の記録(tombstone)。消してしまうと、同期で他端末に残る
 * 予約が復活し、済んだはずの移動をもう一度勧めてしまう
 */
export type ReservationState = "pending" | "done" | "deleted";

export interface Reservation {
  id: string;
  from: AccountRef;
  to: AccountRef;
  amount: number;
  memo: string;
  state: ReservationState;
  createdAt: number;
  /** 状態を最後に変えた時刻。端末間では新しい方を採る */
  updatedAt: number;
}

export interface ReservationInput extends TransferInput {
  memo: string;
}

/** 出金口座と入金口座の組。向きが逆なら別の組 */
export type AccountPair = Pick<TransferInput, "from" | "to">;

/** 出金口座と入金口座が同じ予約をまとめたもの。1回の振替で片づけられる */
export interface ReservationGroup extends TransferInput {
  reservations: Reservation[];
}

export function createReservation(
  input: ReservationInput,
  { id, at }: { id: string; at: number },
): Reservation {
  // 同期は内容をJSONの文字列で比べるため、並びは読み込み(serialization)と揃える
  return {
    id,
    from: { id: input.from.id, name: input.from.name },
    to: { id: input.to.id, name: input.to.name },
    amount: input.amount,
    memo: input.memo.trim(),
    state: "pending",
    createdAt: at,
    updatedAt: at,
  };
}

export function sameMove(left: TransferInput, right: TransferInput): boolean {
  return (
    left.from.id === right.from.id && left.to.id === right.to.id && left.amount === right.amount
  );
}

function pairKey({ from, to }: AccountPair): string {
  return `${from.id}:${to.id}`;
}

/** 一度きりの組がいつまでも残らないよう、最近使ったものに絞る */
const USED_PAIR_LIMIT = 6;

function accountPairs(accounts: AccountRef[]): AccountPair[] {
  return accounts.flatMap((from) => accounts.map((to) => ({ from, to })));
}

/** 予約に使ったことのある口座の組を、最近使った順に。いまの一覧にない口座の組は除く */
function pairsByLastUse(reservations: Reservation[], accounts: AccountRef[]): AccountPair[] {
  const usedAt = new Map<string, number>();
  for (const reservation of reservations) {
    if (reservation.state !== "deleted") {
      const key = pairKey(reservation);
      usedAt.set(key, Math.max(usedAt.get(key) ?? 0, reservation.createdAt));
    }
  }
  const lastUse = (pair: AccountPair): number => usedAt.get(pairKey(pair)) ?? 0;
  return accountPairs(accounts)
    .filter((pair) => usedAt.has(pairKey(pair)))
    .toSorted((left, right) => lastUse(right) - lastUse(left));
}

/** 最後に予約した口座の組。まだ予約したことがなければundefined */
export function lastUsedPair(
  reservations: Reservation[],
  accounts: AccountRef[],
): AccountPair | undefined {
  return pairsByLastUse(reservations, accounts).at(0);
}

/**
 * 予約に使ったことのある口座の組。口座の選び直しを省くために使う。
 * 使った順に並べると予約のたびに位置が入れ替わるため、口座の並びで返す
 */
export function usedPairs(reservations: Reservation[], accounts: AccountRef[]): AccountPair[] {
  const recent = pairsByLastUse(reservations, accounts).slice(0, USED_PAIR_LIMIT);
  const keys = new Set(recent.map((pair) => pairKey(pair)));
  return accountPairs(accounts).filter((pair) => keys.has(pairKey(pair)));
}

/** 未実行の予約を、口座の組ごとに合算する。並びは最初に書いた順 */
export function pendingGroups(reservations: Reservation[]): ReservationGroup[] {
  const groups = new Map<string, ReservationGroup>();
  for (const reservation of reservations) {
    if (reservation.state === "pending") {
      const key = pairKey(reservation);
      const group = groups.get(key);
      groups.set(key, {
        from: reservation.from,
        to: reservation.to,
        amount: (group?.amount ?? 0) + reservation.amount,
        reservations: [...(group?.reservations ?? []), reservation],
      });
    }
  }
  return [...groups.values()];
}

function matchReservations(reservations: Reservation[], transfer: TransferInput): Reservation[] {
  const groups = pendingGroups(reservations);
  const whole = groups.find((group) => sameMove(group, transfer));
  if (whole !== undefined) {
    return whole.reservations;
  }
  const single = groups
    .flatMap((group) => group.reservations)
    .find((reservation) => sameMove(reservation, transfer));
  return single === undefined ? [] : [single];
}

/** 成立した振替と予約の対応 */
export interface Settlement {
  /** この振替で片づいた予約 */
  settled: Reservation[];
  /** 口座は同じで金額だけ違う、未実行の予約。どれが片づいたのかは人に選んでもらう */
  candidates: Reservation[];
}

/**
 * 成立した振替が片づけた予約を探す。口座の組の合計と同じ額ならその組のすべて、
 * そうでなければ同じ内容の予約1件(いちばん古いもの)とみなす。
 * 額が合わなければ推測せず、同じ口座の予約を候補として返す
 */
export function findSettlement(reservations: Reservation[], transfer: TransferInput): Settlement {
  const settled = matchReservations(reservations, transfer);
  if (settled.length > 0) {
    return { settled, candidates: [] };
  }
  const sameAccounts = pendingGroups(reservations).find(
    ({ from, to }) => from.id === transfer.from.id && to.id === transfer.to.id,
  );
  return { settled, candidates: sameAccounts?.reservations ?? [] };
}

/** 片づけた予約のメモを、1件の振替に付けるメモにまとめる */
export function combinedMemo(reservations: Reservation[]): string {
  const memos = reservations.map(({ memo }) => memo).filter((memo) => memo !== "");
  return [...new Set(memos)].join("、");
}

/**
 * 予約の状態を変える。削除した予約は動かさない。
 *
 * 時刻は必ず前より進める。端末の時計が遅れていると、済みにした記録が
 * 他端末の古い「未実行」に負け、済んだ移動をもう一度勧めてしまう
 */
export function changeState(
  reservations: Reservation[],
  ids: string[],
  { state, at }: { state: ReservationState; at: number },
): Reservation[] {
  const targets = new Set(ids);
  return reservations.map((reservation) =>
    targets.has(reservation.id) && reservation.state !== "deleted"
      ? { ...reservation, state, updatedAt: Math.max(at, reservation.updatedAt + 1) }
      : reservation,
  );
}

function compareCreated(left: Reservation, right: Reservation): number {
  // 同じ時刻の予約も端末によらず同じ並びにする(並びが違うと同期が書き合いになる)
  return left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1);
}

/** 端末間のマージ。予約は和集合、状態は変えた時刻の新しい方(同時刻はローカル優先) */
export function mergeReservations(local: Reservation[], remote: Reservation[]): Reservation[] {
  const byId = new Map(remote.map((reservation) => [reservation.id, reservation]));
  for (const reservation of local) {
    const other = byId.get(reservation.id);
    if (other === undefined || other.updatedAt <= reservation.updatedAt) {
      byId.set(reservation.id, reservation);
    }
  }
  return [...byId.values()].toSorted(compareCreated);
}
