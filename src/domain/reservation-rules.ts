import type { AccountRef, SubAccount, TransferInput } from "./parser.ts";
import type { Reservation } from "./reservation.ts";

/**
 * 予約が守る決まり。
 *
 * 書く画面・保存・読み込み(取り込みと同期)・銀行のフォームへの入力の、どこでも
 * 同じものをかける。入口ごとに決めると、片方だけ緩んだ所から壊れた予約が入り、
 * 銀行の画面へそのまま入力されてしまう
 */

/** 銀行の金額欄が受ける桁数(15桁)まで。越えた額は途中で切れて別の額になる */
const MAX_AMOUNT = 999_999_999_999_999;

/** 書きかけも確かめられるよう、まだ決まっていない所は空けておける */
interface MoveDraft {
  from: AccountRef | undefined;
  to: AccountRef | undefined;
  amount: number | null;
}

/** 書きかけを1件の移動として読む。決まりを守っていなければ、何を直せばよいかを返す */
export function readMove({ from, to, amount }: MoveDraft): TransferInput | string {
  if (from === undefined || to === undefined || from.id === "" || to.id === "") {
    return "出金口座と入金口座を選んでください";
  }
  if (from.id === to.id) {
    return "出金口座と入金口座には別の口座を選んでください";
  }
  if (amount === null || !Number.isInteger(amount) || amount < 1) {
    return "金額は1円以上の整数で入力してください（小数は使えません）";
  }
  return amount > MAX_AMOUNT ? "金額が大きすぎます" : { from, to, amount };
}

/** 移動が決まりを守っていなければ、その理由を返す。守っていればnull */
export function moveProblem(move: TransferInput): string | null {
  const read = readMove(move);
  return typeof read === "string" ? read : null;
}

/** 未実行の予約を全部動かそうとしたときに困ること */
export type PlanIssue =
  | { kind: "missing"; account: AccountRef }
  | { kind: "short"; account: AccountRef; lacking: number };

interface PlannedChange {
  account: AccountRef;
  change: number;
}

/** 未実行の予約を全部動かしたときの、口座ごとの増減 */
function plannedChanges(reservations: Reservation[]): PlannedChange[] {
  const changes = new Map<string, PlannedChange>();
  const add = (account: AccountRef, amount: number): void => {
    const change = (changes.get(account.id)?.change ?? 0) + amount;
    changes.set(account.id, { account, change });
  };
  for (const { state, from, to, amount } of reservations) {
    if (state === "pending") {
      add(from, -amount);
      add(to, amount);
    }
  }
  return [...changes.values()];
}

/**
 * 予約を全体として見たときの問題。1件ずつは正しくても、合わせると残高が足りなかったり、
 * 書いた後に口座がなくなっていたりする。
 *
 * 残高は記録した時点のもので、この後に入金があるかもしれない。予約は止めず、知らせるだけにする
 */
export function planIssues(reservations: Reservation[], accounts: SubAccount[]): PlanIssue[] {
  const balances = new Map(accounts.map(({ id, balance }) => [id, balance]));
  return plannedChanges(reservations).flatMap(({ account, change }): PlanIssue[] => {
    const balance = balances.get(account.id);
    if (balance === undefined) {
      return [{ kind: "missing", account }];
    }
    const left = balance + change;
    // 入ってくる一方の口座は、もともとの残高がマイナスでも予約のせいではない
    return change < 0 && left < 0 ? [{ kind: "short", account, lacking: -left }] : [];
  });
}
