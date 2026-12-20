/**
 * 入出金明細1件。振込・給与・自動引落など、残高スナップショットの差分では
 * 「いつ何がいくら動いたか」まで分からない入出金を銀行のAPIからそのまま持ってくる
 */
export interface StatementEntry {
  /** 銀行が採番する明細番号 */
  entryNumber: string;
  /** 起算日 (yyyy-MM-dd) */
  valueDate: string;
  /** 入金は正、出金は負 */
  amount: number;
  /** 取引後の残高 */
  balance: number;
  /** 摘要(振込元名・給与など) */
  remark: string;
  /**
   * つかいわけ口座の明細ならその口座ID。代表口座(普通預金)の明細には付かない。
   * 省略可なのは、口座別明細を取り込む前に保存した記録をそのまま読めるようにするため
   */
  accountId?: string;
}

/** 起算日の月・日の桁数 */
const DATE_PART_WIDTH = 2;

const HOURS_PER_DAY = 24;
const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
export const DAY_MS = HOURS_PER_DAY * MINUTES_PER_HOUR * SECONDS_PER_MINUTE * MS_PER_SECOND;

const pad = (value: number): string => String(value).padStart(DATE_PART_WIDTH, "0");

/** 端末の時刻での起算日 (yyyy-MM-dd)。振替の記録時刻を明細の日付に揃える */
export function valueDateOf(ms: number): string {
  const date = new Date(ms);
  return [String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
}

/** "YYYY-MM-DD" をローカル時刻の日付境界(エポックミリ秒)に変換する */
export function dayStart(value: string): number | null {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) {
    return null;
  }
  return new Date(year, month - 1, day).getTime();
}

/**
 * 銀行APIから取り込んだ明細を、ログのどの時刻に置くか。
 *
 * 明細は起算日(日単位)しか持たない。0時に置くと、その日に記録した振替より
 * 必ず古い扱いになり、後から取り込んだ入出金が朝いちばんの出来事として
 * 一日の末尾に並ぶ。起きた順とは読めないため、日の終わりへ寄せる。
 *
 * 当日だけは「今」に置く。日の終わりに置くと、これから記録する振替が
 * すでに取り込んである明細より前に来てしまう
 */
export function statementAt(valueDate: string, now: number): number | null {
  const start = dayStart(valueDate);
  if (start === null) {
    return null;
  }
  return start === dayStart(valueDateOf(now)) ? now : start + DAY_MS - 1;
}

/** 口座別明細のキーに付ける接頭辞。代表口座の明細のキーは変えない(既存のコメントの紐付けを保つ) */
function scopeOf(statement: StatementEntry): string {
  return statement.accountId === undefined ? "" : `sp:${statement.accountId}:`;
}

/** 明細の同一性を表すキー。明細番号は口座ごと・日付ごとの採番のため両方と組にする */
export function statementKey(statement: StatementEntry): string {
  return `${scopeOf(statement)}${statement.valueDate}:${statement.entryNumber}`;
}

/** 代表口座(普通預金)の明細だけを取り出す */
export function primaryStatements(statements: StatementEntry[]): StatementEntry[] {
  return statements.filter((statement) => statement.accountId === undefined);
}

/** 指定したつかいわけ口座の明細だけを取り出す */
export function accountStatements(
  statements: StatementEntry[],
  accountId: string,
): StatementEntry[] {
  return statements.filter((statement) => statement.accountId === accountId);
}

/** コメント紐付け用の安定キー */
export function statementCommentKey(statement: StatementEntry): string {
  return `statement:${statementKey(statement)}`;
}

/**
 * 明細番号の大小。代表口座は "0001" のようにゼロ埋めされるが、つかいわけ口座は
 * 埋められていない。文字列のまま比べると "9" が "10" より後になり、
 * 最新の明細を取り違えるため、数値として読めるときは数値で比べる
 */
function compareEntryNumber(left: string, right: string): number {
  const [leftValue, rightValue] = [Number(left), Number(right)];
  const numeric =
    left !== "" && right !== "" && Number.isFinite(leftValue) && Number.isFinite(rightValue);
  return numeric ? leftValue - rightValue : left.localeCompare(right);
}

function compareAsc(left: StatementEntry, right: StatementEntry): number {
  return (
    left.valueDate.localeCompare(right.valueDate) ||
    compareEntryNumber(left.entryNumber, right.entryNumber) ||
    scopeOf(left).localeCompare(scopeOf(right))
  );
}

/** 新しい順(同日は明細番号の大きい順)に並べる */
export function sortStatementsDesc(statements: StatementEntry[]): StatementEntry[] {
  return statements.toSorted((left, right) => compareAsc(right, left));
}

/**
 * 明細の最新の残高が、その口座の残高と一致するか。
 *
 * つかいわけ口座の明細を取る画面は銀行サイトのメニューからの動線が公開されて
 * おらず、いつ仕様が変わっても不思議はない。口座の指定が効かなくなって別口座や
 * 全口座の明細が返るようになっても気づけるよう、取り込む前にこの検算を通し、
 * 合わない明細は捨てて台帳を汚さないようにする
 */
export function statementsExplainBalance(statements: StatementEntry[], balance: number): boolean {
  const [latest] = sortStatementsDesc(statements);
  return latest !== undefined && latest.balance === balance;
}

/** 口座IDを除いた中身。同じ明細の写しかどうかを見分けるために使う */
function contentKey(statement: StatementEntry): string {
  const { valueDate, entryNumber, amount, balance, remark } = statement;
  return `${valueDate}:${entryNumber}:${amount}:${balance}:${remark}`;
}

/**
 * 口座IDを落として保存された、つかいわけ口座の明細の写しを取り除く。
 *
 * R2から読み戻すときに口座IDが落ちていた頃(v0.10.1以前)の記録が台帳に
 * 残っており、そのままでは代表口座の明細として並ぶ。銀行の採番は口座ごとに
 * 独立しているため、写しかどうかは中身が同じ口座別明細があるかどうかでしか
 * 見分けられない。無いものは代表口座の明細として残す(消して失う方が痛い)
 */
function dropStrippedCopies(statements: StatementEntry[]): StatementEntry[] {
  const scoped = new Set(
    statements.filter((line) => line.accountId !== undefined).map((line) => contentKey(line)),
  );
  return statements.filter((line) => line.accountId !== undefined || !scoped.has(contentKey(line)));
}

/** 同じ明細は1件にまとめる。後から渡した方(取得が新しい方)を採用する */
export function mergeStatements(
  existing: StatementEntry[],
  incoming: StatementEntry[],
): StatementEntry[] {
  const byKey = new Map<string, StatementEntry>();
  for (const statement of [...existing, ...incoming]) {
    byKey.set(statementKey(statement), statement);
  }
  return dropStrippedCopies([...byKey.values()]).toSorted((left, right) => compareAsc(left, right));
}
