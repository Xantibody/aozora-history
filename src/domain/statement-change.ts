import type { BalanceChange } from "./ledger.ts";
import type { StatementEntry } from "./statement.ts";

/**
 * 代表口座の明細と、つかいわけ口座の残高変動の突き合わせ。
 *
 * 代表口座の残高はつかいわけ口座の合計なので、代表口座の明細1件は、どれかの
 * つかいわけ口座の残高変動にも現れる。ログはこの対応を使って、同じ出入りを
 * 明細と残高変動の2行で出さないようにする
 */

/** その明細を、どのつかいわけ口座の動きとして読むか */
export interface StatementScope {
  accountId: string;
  accountName: string;
}

/** 起算日は日単位なので、区間の始まりもその日の0時まで広げて見る */
function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export interface PlacedStatement {
  statement: StatementEntry;
  at: number;
  account?: StatementScope;
  /** 説明した残高変動。口座が先に分かっていても、残高変動との対応は別に持つ */
  explains?: BalanceChange;
  /** 入出金の設定のとおりなら受けたはずの口座。決め手にだけ使う */
  mapped: string | null;
  /**
   * 取引が済んでいた最初の残高記録の時刻。明細はその記録で終わる区間の動き。
   * 最後の記録までに済んでいなければ Infinity、記録の前か後かを残高から
   * 見分けられなければ null
   */
  closesAt: number | null;
}

/**
 * 明細がその残高変動の区間の動きか。残高から区間が決まっていればそれに従う。
 * 決まらなければ起算日で見て、区間の始まりの日から終わりまでに入れば候補にする
 * (記録と同じ日の明細は、記録の前後どちらの区間にも入りうる)
 */
function withinChange(line: PlacedStatement, change: BalanceChange): boolean {
  if (line.closesAt !== null) {
    return line.closesAt === change.toTakenAt;
  }
  return (
    startOfDay(line.at) >= startOfDay(change.fromTakenAt) && startOfDay(line.at) <= change.toTakenAt
  );
}

const sameSign = (left: number, right: number): boolean => left > 0 === right > 0;

/**
 * その残高変動の区間にあって、まだどの残高変動にも結び付いていない明細。
 * 口座別明細で口座が分かっている明細は、その口座の残高変動にだけ結び付ける。
 *
 * 見るのは置いた時刻ではなく起算日。並びを整えるために日の終わりへ寄せても、
 * どの残高変動を説明する明細かという読みは変わらないため
 */
function freeLines(placed: PlacedStatement[], change: BalanceChange): PlacedStatement[] {
  return placed.filter(
    (line) =>
      line.explains === undefined &&
      (line.account === undefined || line.account.accountId === change.accountId) &&
      withinChange(line, change),
  );
}

function exactLines(placed: PlacedStatement[], change: BalanceChange): PlacedStatement[] {
  return freeLines(placed, change).filter((line) => line.statement.amount === change.externalDelta);
}

/**
 * 1件だけで金額がぴたりと合う明細。同額が2件あれば、入出金の設定がこの口座を
 * 指す明細が1件に絞れるときだけそれを選び、絞れなければどちらとも言えないので選ばない
 */
function singleMatch(placed: PlacedStatement[], change: BalanceChange): PlacedStatement[] {
  const exact = exactLines(placed, change);
  if (exact.length === 1) {
    return exact;
  }
  const mapped = exact.filter((line) => line.mapped === change.accountId);
  return mapped.length === 1 ? mapped : [];
}

/**
 * 区間の明細を合わせてちょうど説明できるなら、その全部。
 *
 * どの明細も残高からこの区間の動きと決まり、口座別明細からこの口座の動きと
 * 分かっていれば、入金も出金も足し合わせる(給与と出金が同じ区間に入ったときなど)。
 * ひとつでも区間か口座が決まっていない明細があれば、同じ向きの明細だけを足す。
 * 向きの違う明細を足すと、別の区間や別の口座の明細を混ぜても合計がたまたま合いうる
 */
function summedMatch(placed: PlacedStatement[], change: BalanceChange): PlacedStatement[] {
  const free = freeLines(placed, change);
  const settled = free.every(
    (line) => line.closesAt === change.toTakenAt && line.account?.accountId === change.accountId,
  );
  const lines = settled
    ? free
    : free.filter((line) => sameSign(line.statement.amount, change.externalDelta));
  const total = lines.reduce((sum, line) => sum + line.statement.amount, 0);
  return lines.length > 0 && total === change.externalDelta ? lines : [];
}

const byValueDate = (left: PlacedStatement, right: PlacedStatement): number =>
  left.statement.valueDate.localeCompare(right.statement.valueDate);

/**
 * 金額がぴたりと合う明細が複数あり、どれも口座別明細からこの口座の動きと分かって
 * いるなら、起算日のいちばん早い1件。同じ口座の同じ額なので、どれを当てても
 * 並ぶ明細の行は変わらない。当てないと、明細の行と残高変動の行の両方が残り、
 * 同じ出入りを二重に数える(同じ日の同じ額の出金2件のあいだに残高を記録し、
 * 残高からもどちらが記録の前か決められないときなど)。
 *
 * 推測を含むので、ほかの組み方で説明の付かなかった変動にだけ使う。古い区間の変動から
 * 順に早い明細を当てるので、後の区間でしか使えない明細を先に取ってしまうことはない
 */
function ownAccountMatch(placed: PlacedStatement[], change: BalanceChange): PlacedStatement[] {
  const exact = exactLines(placed, change);
  const own = exact.every((line) => line.account?.accountId === change.accountId);
  return own ? exact.toSorted(byValueDate).slice(0, 1) : [];
}

type Match = (placed: PlacedStatement[], change: BalanceChange) => PlacedStatement[];

/** 突き合わせの途中経過。畳んだ変動と、明細に書き込んだ口座・対応を持つ */
interface Folding {
  changes: BalanceChange[];
  placed: PlacedStatement[];
  folded: Set<BalanceChange>;
}

/** まだ畳んでいない変動を match で突き合わせ、説明が付いたら畳む。畳んだ数を返す */
function foldWith(folding: Folding, match: Match): number {
  const { changes, placed, folded } = folding;
  const before = folded.size;
  for (const change of changes.filter((candidate) => !folded.has(candidate))) {
    const lines = match(placed, change);
    for (const line of lines) {
      line.account ??= { accountId: change.accountId, accountName: change.accountName };
      line.explains = change;
    }
    if (lines.length > 0) {
      folded.add(change);
    }
  }
  return folded.size - before;
}

/**
 * 説明の付かなかった変動のうち、その区間に済んだと残高から分かる明細で一部を
 * 説明できるもの。口座が分かっている明細はその口座の変動に、分からない明細は
 * 区間に説明の付かない変動が1つしかないときだけその変動に当てる
 */
function partOf(open: BalanceChange[], line: PlacedStatement): BalanceChange | undefined {
  const inInterval = open.filter((change) => change.toTakenAt === line.closesAt);
  if (line.account !== undefined) {
    const { accountId } = line.account;
    return inInterval.find((change) => change.accountId === accountId);
  }
  return inInterval.length === 1 ? inInterval[0] : undefined;
}

/** まだ畳んでいない変動ごとに、その一部を説明する明細。明細には口座を書き込む */
function partsOf(folding: Folding): Map<BalanceChange, PlacedStatement[]> {
  const open = folding.changes.filter((change) => !folding.folded.has(change));
  const parts = new Map<BalanceChange, PlacedStatement[]>();
  for (const line of folding.placed.filter((candidate) => candidate.explains === undefined)) {
    const change = partOf(open, line);
    if (change !== undefined) {
      line.account ??= { accountId: change.accountId, accountName: change.accountName };
      parts.set(change, [...(parts.get(change) ?? []), line]);
    }
  }
  return parts;
}

/**
 * 明細が一部だけを説明する変動から、その明細の分を差し引いた残り。
 * 残りがちょうど 0 になれば、その変動は畳む。
 *
 * 明細を一部しか取り込めていない区間で、明細の行と残高変動の行が同じ出入りを
 * 2回数えないようにする
 */
function subtractParts(folding: Folding): Map<BalanceChange, Rest> {
  const rest = new Map<BalanceChange, Rest>();
  for (const [change, lines] of partsOf(folding)) {
    const left = lines.reduce((sum, line) => sum - line.statement.amount, change.externalDelta);
    if (left === 0) {
      for (const line of lines) {
        line.explains = change;
      }
      folding.folded.add(change);
    } else {
      rest.set(change, { amount: left, taken: lines.map((line) => line.statement) });
    }
  }
  return rest;
}

/** 明細で一部だけ説明が付いた変動の、説明の付かない残り */
interface Rest {
  amount: number;
  /** 差し引いた明細。明細の行として出るので、残りの額の相手探しからは除く */
  taken: StatementEntry[];
}

/** 明細と残高変動の突き合わせの結果 */
export interface Explained {
  /** 明細で説明が付き、行として出さなくなった変動 */
  folded: Set<BalanceChange>;
  /** 明細で一部だけ説明が付いた変動と、その残り */
  rest: Map<BalanceChange, Rest>;
}

/**
 * 代表口座の明細と、つかいわけ口座の残高変動を突き合わせて、説明が付いた
 * 残高変動と、一部だけ説明が付いた変動の残りを返す。突き合わせた明細には
 * 口座を書き込む(引数を書き換える)。
 *
 * 代表口座(円普通預金)の残高はつかいわけ口座の合計なので、代表口座に残高が
 * 動く取引は必ずどれかのつかいわけ口座の残高も同じだけ動かす。突き合わせずに
 * 並べると、ひとつの出来事が明細としても残高変動としても出て二重に見える。
 *
 * 残すのは明細の側。日付・金額・摘要を1件ずつ持っており、スナップショット間隔が
 * 空いて合算された残高変動より情報が多い。代わりに明細が持たない口座を、
 * 突き合わせた相手から補う。
 *
 * 1件で説明が付くものを先に取り、残りを合算で見る。それでも残った変動にだけ、
 * 同じ口座の同じ額の候補から選んで当てる。当てた分で別の変動の合算が合うことも
 * あるので、当てられなくなるまで繰り返す。対応が読み切れないものは畳まない。
 * 取り込めていない入出金や、複数口座の動きが同じ区間に重なった場合を、
 * 隠して無かったことにはしない
 */
export function foldExplained(changes: BalanceChange[], placed: PlacedStatement[]): Explained {
  const folding: Folding = { changes, placed, folded: new Set() };
  let chosen = 1;
  while (chosen > 0) {
    foldWith(folding, singleMatch);
    foldWith(folding, summedMatch);
    chosen = foldWith(folding, ownAccountMatch);
  }
  const rest = subtractParts(folding);
  return { folded: folding.folded, rest };
}
