import type { BalanceSnapshot, TransferRecord } from "./ledger.ts";
import { sortStatementsDesc, valueDateOf } from "./statement.ts";
import type { StatementEntry } from "./statement.ts";

/**
 * 口座別明細に残った、つかいわけ口座間の振替。
 *
 * 振替ページを通らない振替(スマホアプリ・定額自動振替など)は拡張の記録に
 * 残らないが、銀行は両方の口座の明細に「振替 <相手の口座名>」として載せる。
 * 残高の差額から組み直す方法では、同じ区間に外部への入出金が重なると
 * 振替の分を見分けられず、差額をまるごと外部入出金にしてしまう。
 * 明細にある振替は、差額を見る前に振替として数える
 */

/** 口座別明細の摘要で、つかいわけ口座間の振替に付く接頭辞 */
const TRANSFER_REMARK = "振替 ";

type AccountLine = StatementEntry & { accountId: string };

interface StatementPair {
  from: AccountLine;
  to: AccountLine;
}

function isTransferLine(line: StatementEntry): line is AccountLine {
  return line.accountId !== undefined && line.remark.startsWith(TRANSFER_REMARK);
}

/** 摘要の「振替 」に続く、相手の口座名 */
function counterpartName(line: AccountLine): string {
  return line.remark.slice(TRANSFER_REMARK.length);
}

/** 振替の両側が共有する、起算日と金額(絶対値) */
function pairKey(line: AccountLine): string {
  return `${line.valueDate}:${Math.abs(line.amount)}`;
}

/**
 * 入金側の明細を、組む相手を引ける形にしておく。
 * 出金1件ごとに明細を全部見直すと、記録がたまるほど掛け算で効いてくる
 */
function incomingByKey(lines: AccountLine[]): Map<string, AccountLine[]> {
  const byKey = new Map<string, AccountLine[]>();
  for (const line of lines.filter((candidate) => candidate.amount > 0)) {
    const group = byKey.get(pairKey(line)) ?? [];
    group.push(line);
    byKey.set(pairKey(line), group);
  }
  return byKey;
}

/** 残高記録に出てきた、口座ごとの名前。改名した口座は前の名前も持つ */
type AccountNames = Map<string, Set<string>>;

function namesById(snapshots: BalanceSnapshot[]): AccountNames {
  const names: AccountNames = new Map();
  for (const account of snapshots.flatMap((snapshot) => snapshot.accounts)) {
    names.set(account.id, (names.get(account.id) ?? new Set()).add(account.name));
  }
  return names;
}

/** 出金側と入金側の摘要が、互いの口座の名前を指しているか */
function namesEachOther(from: AccountLine, to: AccountLine, names: AccountNames): boolean {
  return (
    names.get(to.accountId)?.has(counterpartName(from)) === true &&
    names.get(from.accountId)?.has(counterpartName(to)) === true
  );
}

/**
 * 出金側の明細と同じ日・同じ金額で、摘要が互いの口座を指している入金側の明細。
 *
 * 日付と金額だけでは、一部の口座の明細しか取り込めていないときに、別々の振替の
 * 出金側と入金側を組んでしまう。摘要の口座名を残高記録の名前と照らし、
 * 記録に出てこない名前(残高を記録し始める前に改名した口座など)では組まない。
 * 入金側の口座が1つに絞れるときだけ選ぶ。同じ口座への同額の振替が
 * 2件あるのは構わない(どちらと組んでも同じ振替になる)
 */
function counterpartOf(
  from: AccountLine,
  candidates: AccountLine[],
  names: AccountNames,
): AccountLine | null {
  const matched = candidates.filter(
    (line) => line.accountId !== from.accountId && namesEachOther(from, line, names),
  );
  const [to] = matched;
  return to !== undefined && new Set(matched.map((line) => line.accountId)).size === 1 ? to : null;
}

/** 口座別明細から組める、振替の出金側と入金側の組 */
function statementPairs(statements: StatementEntry[], names: AccountNames): StatementPair[] {
  const lines = statements.filter((line) => isTransferLine(line));
  const incoming = incomingByKey(lines);
  const pairs: StatementPair[] = [];
  for (const from of lines.filter((line) => line.amount < 0)) {
    const unpaired = incoming.get(pairKey(from)) ?? [];
    const to = counterpartOf(from, unpaired, names);
    if (to !== null) {
      unpaired.splice(unpaired.indexOf(to), 1);
      pairs.push({ from, to });
    }
  }
  return pairs;
}

/** その時刻を受け持つ区間が終わる残高記録の位置。最後の記録より後なら -1 */
function intervalEnd(snapshots: BalanceSnapshot[], at: number): number {
  return snapshots.findIndex((snapshot) => snapshot.takenAt >= at);
}

/**
 * 振替ページで記録できた振替と同じ組を除く。記録1件が明細の組1つを打ち消す。
 *
 * 突き合わせるのは同じ区間に置いた組とだけ。同じ日・同じ額の振替が残高記録を
 * はさんで2回あると、日付だけではどちらの組の記録か分からない。別の区間の組を
 * 消すと、記録した区間では同じ振替を二重に数え、消した側の区間には差額が残る
 */
function withoutRecorded(
  found: TransferRecord[],
  transfers: TransferRecord[],
  snapshots: BalanceSnapshot[],
): TransferRecord[] {
  const left = new Set(transfers);
  return found.filter((candidate) => {
    const recorded = [...left].find(
      (transfer) =>
        transfer.from.id === candidate.from.id &&
        transfer.to.id === candidate.to.id &&
        transfer.amount === candidate.amount &&
        valueDateOf(transfer.transferredAt) === valueDateOf(candidate.transferredAt) &&
        intervalEnd(snapshots, transfer.transferredAt) ===
          intervalEnd(snapshots, candidate.transferredAt),
    );
    if (recorded === undefined) {
      return true;
    }
    left.delete(recorded);
    return false;
  });
}

function endOfDay(valueDate: string): number {
  const [year, month, day] = valueDate.split("-").map(Number);
  return new Date(year, month - 1, day + 1).getTime() - 1;
}

/** つかいわけ口座ごとの明細を、起きた順に */
function linesByAccount(statements: StatementEntry[]): Map<string, StatementEntry[]> {
  const byAccount = new Map<string, StatementEntry[]>();
  for (const line of sortStatementsDesc(statements).toReversed()) {
    if (line.accountId !== undefined) {
      const lines = byAccount.get(line.accountId) ?? [];
      lines.push(line);
      byAccount.set(line.accountId, lines);
    }
  }
  return byAccount;
}

/** 口座の明細が count 件済んだ時点の残高 */
function balanceAfter(lines: StatementEntry[], count: number): number {
  const [first] = lines;
  return count === 0 ? first.balance - first.amount : lines[count - 1].balance;
}

/**
 * 残高記録の時点で、口座の明細が何件まで済んでいたか。
 *
 * 明細は起算日しか持たず、記録と同じ日の明細が記録の前か後かは日付では
 * 分からない。明細は1件ごとに取引後の残高を持つので、記録の残高と合う位置を
 * その日の明細の前後から探す。合う位置が1つに決まらなければ
 * (取り込めていない明細がある、同じ残高を行き来した)言い切らない
 */
function settledCount(lines: StatementEntry[], day: string, balance: number): number | null {
  const before = lines.filter((line) => line.valueDate < day).length;
  const through = lines.filter((line) => line.valueDate <= day).length;
  const counts = Array.from({ length: through - before + 1 }, (_slot, offset) => before + offset);
  const matched = counts.filter((count) => balanceAfter(lines, count) === balance);
  return matched.length === 1 ? matched[0] : null;
}

/** その残高記録の時点で、明細の取引が済んでいたか。見分けられなければ null */
function settledBy(
  snapshot: BalanceSnapshot,
  lines: StatementEntry[],
  line: AccountLine,
): boolean | null {
  const day = valueDateOf(snapshot.takenAt);
  if (day !== line.valueDate) {
    return day > line.valueDate;
  }
  const account = snapshot.accounts.find((candidate) => candidate.id === line.accountId);
  const settled = account === undefined ? null : settledCount(lines, day, account.balance);
  return settled === null ? null : lines.indexOf(line) < settled;
}

/**
 * 振替を置く時刻。取引が済んでいた最初の残高記録までの区間に入れ、その日の
 * 終わり(区間がその日のうちに閉じるなら記録の時刻)に置く。
 *
 * 最初の記録より前の振替は、どの区間の増減も説明しないので置かない。
 * 記録の前か後か見分けられないときも置かない。違う区間に置くと、その区間には
 * 逆向きの差額が残り、差額からの拾い直しが架空の振替を組んでしまう
 */
function placedAt(
  snapshots: BalanceSnapshot[],
  lines: StatementEntry[],
  line: AccountLine,
): number | null {
  const index = snapshots.findIndex((snapshot) => settledBy(snapshot, lines, line) !== false);
  return index > 0 && settledBy(snapshots[index], lines, line) === true
    ? Math.min(snapshots[index].takenAt, endOfDay(line.valueDate))
    : null;
}

/** 口座別明細にあって、振替ページでは記録できていない振替 */
export function unrecordedTransfers(
  snapshots: BalanceSnapshot[],
  transfers: TransferRecord[],
  statements: StatementEntry[],
): TransferRecord[] {
  const byAccount = linesByAccount(statements);
  const lineAt = (line: AccountLine): number | null =>
    placedAt(snapshots, byAccount.get(line.accountId) ?? [], line);
  const found = statementPairs(statements, namesById(snapshots)).flatMap((pair) => {
    // 取り消してやり直した振替では、片方の口座の残高が同じ値を行き来して
    // その口座の明細からは決まらない。同じ取引なので、もう片方で決まればよい
    const transferredAt = lineAt(pair.from) ?? lineAt(pair.to);
    return transferredAt === null
      ? []
      : [
          {
            transferredAt,
            from: { id: pair.from.accountId, name: counterpartName(pair.to) },
            to: { id: pair.to.accountId, name: counterpartName(pair.from) },
            amount: pair.to.amount,
          },
        ];
  });
  return withoutRecorded(found, transfers, snapshots);
}
