import type { BalanceChange, TransferRecord } from "./ledger.ts";
import type { AccountRef } from "./parser.ts";
import type { AutoTransferSetting } from "./auto-transfer.ts";
import { matchesAutoTransfer } from "./auto-transfer.ts";
import { transferKey } from "./ledger.ts";

/**
 * つかいわけ口座の残高は、この拡張が検知していない理由でも動く。
 *
 * - 定額自動振替(毎月◯日に口座間で自動的に移す設定)
 * - つかいわけ口座を引落口座に指定した自動引落
 * - 別端末・スマホアプリからの振替
 *
 * 振替ページのDOMを見ているだけではこれらが記録に残らず、残高の増減と
 * 振替記録の合計が食い違う。この食い違い(差額)をそのまま「外部入出金」に
 * 混ぜると、口座間で動いただけの金額が収支として二重に見えてしまう。
 *
 * ここでは、同じ区間で打ち消し合う増減を口座間の移動として拾い直し、
 * 残った分だけを本当の外部入出金として扱う。
 */

/** 期間ごとの差額の集まり。同じスナップショット区間の増減をまとめて突き合わせる */
interface Interval {
  fromTakenAt: number;
  toTakenAt: number;
  changes: BalanceChange[];
}

function groupByInterval(changes: BalanceChange[]): Interval[] {
  const intervals: Interval[] = [];
  for (const change of changes) {
    const current = intervals.at(-1);
    if (current !== undefined && current.toTakenAt === change.toTakenAt) {
      current.changes.push(change);
    } else {
      intervals.push({
        fromTakenAt: change.fromTakenAt,
        toTakenAt: change.toTakenAt,
        changes: [change],
      });
    }
  }
  return intervals;
}

function accountRef(change: BalanceChange): AccountRef {
  return { id: change.accountId, name: change.accountName };
}

function groupByAmount(changes: BalanceChange[]): Map<number, BalanceChange[]> {
  const byAmount = new Map<number, BalanceChange[]>();
  for (const change of changes) {
    const amount = Math.abs(change.externalDelta);
    byAmount.set(amount, [...(byAmount.get(amount) ?? []), change]);
  }
  return byAmount;
}

/**
 * 同じ金額で減った口座と増えた口座の組。出金側・入金側がそれぞれ1つに
 * 絞れるときだけ返す。同じ金額の候補が複数あるとどれとどれが対になるか
 * 決められないため、推測はしない(誤った振替を作るより、説明できないと示す方がよい)
 */
function pairOf(group: BalanceChange[], amount: number): [BalanceChange, BalanceChange] | null {
  const incoming = group.filter((change) => change.externalDelta > 0);
  const outgoing = group.filter((change) => change.externalDelta < 0);
  if (amount === 0 || incoming.length !== 1 || outgoing.length !== 1) {
    return null;
  }
  return [outgoing[0], incoming[0]];
}

/**
 * 定額自動振替の設定と一致する組。出金側・入金側が絞れずに pairOf が諦めた
 * ときの手掛かりに使う。設定に合う組が1つだけのときは、それが起きたとみてよい
 */
function settingPair(
  group: BalanceChange[],
  amount: number,
  settings: AutoTransferSetting[],
): [BalanceChange, BalanceChange] | null {
  const candidates = group
    .filter((change) => change.externalDelta < 0)
    .flatMap((outgoing) =>
      group
        .filter((change) => change.externalDelta > 0)
        .map((incoming): [BalanceChange, BalanceChange] => [outgoing, incoming]),
    )
    .filter(([outgoing, incoming]) =>
      matchesAutoTransfer(settings, {
        transferredAt: 0,
        from: accountRef(outgoing),
        to: accountRef(incoming),
        amount,
      }),
    );
  return candidates.length === 1 ? candidates[0] : null;
}

/** 同じ区間で打ち消し合う増減を1件の振替に組み直す */
function pairOffsetting(interval: Interval, settings: AutoTransferSetting[]): TransferRecord[] {
  const transfers: TransferRecord[] = [];
  for (const [amount, group] of groupByAmount(interval.changes)) {
    const pair = pairOf(group, amount) ?? settingPair(group, amount, settings);
    if (pair !== null) {
      transfers.push({
        transferredAt: interval.toTakenAt,
        from: accountRef(pair[0]),
        to: accountRef(pair[1]),
        amount,
      });
    }
  }
  return transfers;
}

/** 記録ではなく口座別明細や残高の差額から拾い直した振替か。削除ボタンを出すかの判定に使う */
export function isDetected(
  reading: { detected: TransferRecord[] },
  transfer: TransferRecord,
): boolean {
  const key = transferKey(transfer);
  return reading.detected.some((detected) => transferKey(detected) === key);
}

/**
 * 振替を差し引いても残った増減のうち、同じ区間で打ち消し合うものを口座間の
 * 振替に組み直す。changes は区間の古い順で、同じ区間の変動が続いて並んでいること。
 * 組み直した振替は台帳には保存せず、読み出すたびに導出する
 * (銀行側の記録ではないので、記録が増えれば解釈も変わってよい)
 */
export function pairedTransfers(
  changes: BalanceChange[],
  settings: AutoTransferSetting[],
): TransferRecord[] {
  return groupByInterval(changes).flatMap((interval) => pairOffsetting(interval, settings));
}
