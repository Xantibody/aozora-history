import type { AccountBalance, LogEntry } from "../domain/log.ts";
import type { BalanceChange, BalanceSnapshot, TransferRecord } from "../domain/ledger.ts";
import { describe, expect, it } from "vitest";
import { workspaceSummaries, workspaceTotals } from "../domain/ledger.ts";
import type { DummyData } from "../dev/dummy-data.ts";
import type { LedgerReading } from "../domain/ledger-reading.ts";
import { counterpartyName } from "./counterparty.ts";
import { dummyData } from "../dev/dummy-data.ts";
import { entryMemo } from "./memo-field.ts";
import { isDetected } from "../domain/reconcile.ts";
import { readLedger } from "../domain/ledger-reading.ts";

/**
 * ダッシュボードが台帳から読み取るもの(月ごとの合計と口座ごとの増減、ログの行)を
 * ダミーの台帳で固定する。
 *
 * お金の動きの解釈を1か所にまとめる作り直しの間、読み取りの結果が変わって
 * いないことをこのファイルで確かめる。読み取りはダッシュボードと同じ readLedger を
 * 通す。作り直しで読み取りの形が変わったら行を書き出す関数だけを書き換え、
 * 固定したテキストは変えずに通す。
 * テキストが変わるのは解釈を直したときだけで、その差分がそのまま直した内容になる。
 *
 * ダミーは同じ口座の出入りが同じ日に重ならないように作ってあるため、ここで
 * 固定できるのは普通の月の流れの読み取りまで。込み入った重なりの読み方は
 * reconcile.test.ts や log.test.ts などの個別のテストが持つ
 */

// 生成は now を基準にした相対日付。実行時刻に依らないよう固定する(7/27 12:00 JST)
const NOW = Date.UTC(2026, 6, 27, 3, 0);

interface Reading {
  data: DummyData;
  ledger: LedgerReading;
}

function readDummy(data: DummyData, now: number): Reading {
  const records = {
    ...data.ledger,
    autoTransfers: data.autoTransfers,
    tranMapping: data.tranMapping,
  };
  return { data, ledger: readLedger(records, now) };
}

const pad = (value: number): string => String(value).padStart(2, "0");

function monthOf(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

function stamp(ms: number): string {
  const date = new Date(ms);
  return `${monthOf(ms)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const yen = (amount: number): string => amount.toLocaleString("ja-JP");

const signed = (amount: number): string => (amount > 0 ? `+${yen(amount)}` : yen(amount));

function balanceText(balance: AccountBalance | undefined): string {
  return balance === undefined ? "?" : `${yen(balance.before)}→${yen(balance.after)}`;
}

function transferLine(reading: Reading, entry: Extract<LogEntry, { kind: "transfer" }>): string {
  const { transfer, balances } = entry;
  const kind = isDetected(reading.ledger, transfer) ? "振替(拾い直し)" : "振替";
  const route = `${transfer.from.name} → ${transfer.to.name}`;
  return `${kind} ${route} ${yen(transfer.amount)} 残高 ${balanceText(balances.from)} / ${balanceText(balances.to)}`;
}

/** ログの1行を、画面に出る中身(種類・口座・金額・相手・残高・メモ)だけのテキストにする */
function entryLine(reading: Reading, entry: Exclude<LogEntry, { kind: "snapshot" }>): string {
  const memo = entryMemo(reading.data.ledger.comments, entry);
  const memoText = memo === "" ? "" : ` メモ「${memo}」`;
  if (entry.kind === "transfer") {
    return `${stamp(entry.at)} ${transferLine(reading, entry)}${memoText}`;
  }
  if (entry.kind === "external") {
    const { change } = entry;
    const other = counterpartyName(entry);
    return `${stamp(entry.at)} 外部 ${change.accountName} ${signed(entry.amount)} 相手 ${other}${memoText}`;
  }
  const { statement, account, balance } = entry;
  const owner = account?.accountName ?? "?";
  return `${stamp(entry.at)} 明細 ${statement.remark} ${signed(statement.amount)} 口座 ${owner} 残高 ${balanceText(balance)}${memoText}`;
}

/** 見出しの合計と、口座の帯・口座ページに出る口座ごとの増減 */
function summaryLines(reading: Reading, month: string): string[] {
  const inMonth = (ms: number): boolean => monthOf(ms) === month;
  const summaries = workspaceSummaries(
    reading.data.ledger.snapshots,
    reading.ledger.changes,
    inMonth,
  );
  const totals = workspaceTotals(summaries);
  return [
    `合計 ${yen(totals.balance)} 増減 ${signed(totals.delta)}`,
    ...summaries.map(
      (summary) =>
        `${summary.name} 残高 ${yen(summary.balance)} 増減 ${signed(summary.delta)} 振替 ${signed(summary.transferNet)} 外部 ${signed(summary.externalNet)}`,
    ),
  ];
}

/**
 * 月ごとに、見出しと口座の集計、続けてその月のログを新しい順に並べる。
 * 残高記録の行は記録をそのまま出すだけで解釈を含まないため入れない
 */
function readingOf(reading: Reading): string {
  const rows = reading.ledger.log.filter((entry) => entry.kind !== "snapshot");
  const months = [
    ...new Set([
      ...reading.data.ledger.snapshots.map((snapshot) => monthOf(snapshot.takenAt)),
      ...rows.map((entry) => monthOf(entry.at)),
    ]),
  ].toSorted();
  const sections = months.map((month) => {
    const lines = rows
      .filter((entry) => monthOf(entry.at) === month)
      .map((entry) => entryLine(reading, entry));
    const log = lines.length === 0 ? [] : ["", ...lines];
    return [`## ${month}`, ...summaryLines(reading, month), ...log].join("\n");
  });
  return `${sections.join("\n\n")}\n`;
}

describe("ダミーの台帳の読み取り", () => {
  it.each(["rich", "dense"] as const)("%s の読み取りは固定したものと同じ", async (scenario) => {
    const text = readingOf(readDummy(dummyData(scenario, NOW), NOW));

    await expect(text).toMatchFileSnapshot(`./__snapshots__/ledger-reading.${scenario}.txt`);
  });
});

/** 残高記録2つにはさまれた区間 (from, to] */
interface Span {
  from: number;
  to: number;
}

/** 区間に起きた振替の、口座から見た増減 */
function transferNet(transfers: TransferRecord[], accountId: string, span: Span): number {
  const net = (transfer: TransferRecord): number =>
    (transfer.to.id === accountId ? transfer.amount : 0) -
    (transfer.from.id === accountId ? transfer.amount : 0);
  return transfers
    .filter((transfer) => transfer.transferredAt > span.from && transfer.transferredAt <= span.to)
    .reduce((sum, transfer) => sum + net(transfer), 0);
}

/** 区間の口座ごとに、残高の差額が振替と説明できない増減の和からずれた分 */
function unexplainedGaps(reading: Reading): string[] {
  const { snapshots } = reading.data.ledger;
  return snapshots.slice(1).flatMap((curr: BalanceSnapshot, index) => {
    const prev = snapshots[index];
    return curr.accounts.flatMap((account) => {
      const opening = prev.accounts.find((candidate) => candidate.id === account.id)?.balance ?? 0;
      const external = reading.ledger.changes
        .filter((change) => change.toTakenAt === curr.takenAt && change.accountId === account.id)
        .reduce((sum, change) => sum + change.externalDelta, 0);
      const moved =
        transferNet(reading.ledger.transfers, account.id, {
          from: prev.takenAt,
          to: curr.takenAt,
        }) + external;
      const gap = account.balance - opening - moved;
      return gap === 0 ? [] : [`${stamp(curr.takenAt)} ${account.name} ${signed(gap)}`];
    });
  });
}

/** 口座の外との出入りとしてログに出る額。日の見出しの合計と同じ数え方(log-tab.ts) */
function flowOf(entry: LogEntry): number {
  if (entry.kind === "external") {
    return entry.amount;
  }
  return entry.kind === "statement" ? entry.statement.amount : 0;
}

/** 月ごとに、ログの外との出入りの合計が見出しの増減からずれた分 */
function monthGaps(reading: Reading): string[] {
  const months = [...new Set(reading.data.ledger.snapshots.map((sn) => monthOf(sn.takenAt)))];
  return months.flatMap((month) => {
    const inMonth = (ms: number): boolean => monthOf(ms) === month;
    const { delta } = workspaceTotals(
      workspaceSummaries(reading.data.ledger.snapshots, reading.ledger.changes, inMonth),
    );
    const logged = reading.ledger.log
      .filter((entry) => inMonth(entry.at))
      .reduce((sum, entry) => sum + flowOf(entry), 0);
    return logged === delta ? [] : [`${month} ログ ${signed(logged)} 見出し ${signed(delta)}`];
  });
}

type StatementRow = Extract<LogEntry, { kind: "statement" }>;
type ExternalRow = Extract<LogEntry, { kind: "external" }>;

/** その残高変動に数えられた明細の行と外部入出金の行の合計 */
function externalRowsOf(rows: LogEntry[], change: BalanceChange): number {
  const statements = rows
    .filter((entry): entry is StatementRow => entry.kind === "statement")
    .filter((entry) => entry.explains === change || entry.partOf === change)
    .reduce((sum, entry) => sum + entry.statement.amount, 0);
  const externals = rows
    .filter((entry): entry is ExternalRow => entry.kind === "external" && entry.change === change)
    .reduce((sum, entry) => sum + entry.amount, 0);
  return statements + externals;
}

/** 区間の口座ごとに、ログの行(振替・明細・外部入出金)の合計が残高の差からずれた分 */
function changeGaps(reading: Reading): string[] {
  const rows = reading.ledger.log;
  const transfers = rows.flatMap((entry) => (entry.kind === "transfer" ? [entry.transfer] : []));
  return reading.ledger.changes.flatMap((change) => {
    const span = { from: change.fromTakenAt, to: change.toTakenAt };
    const logged = transferNet(transfers, change.accountId, span) + externalRowsOf(rows, change);
    return logged === change.delta
      ? []
      : [
          `${stamp(change.toTakenAt)} ${change.accountName} ログ ${signed(logged)} 残高 ${signed(change.delta)}`,
        ];
  });
}

/** 残高記録のあいだに置かれたのに、どの残高変動にも数えられていない明細の行 */
function uncountedStatements(reading: Reading): string[] {
  const takenAt = reading.data.ledger.snapshots.map((snapshot) => snapshot.takenAt);
  const [first, last] = [Math.min(...takenAt), Math.max(...takenAt)];
  return reading.ledger.log
    .filter((entry): entry is StatementRow => entry.kind === "statement")
    .filter((entry) => entry.at > first && entry.at <= last)
    .filter((entry) => entry.explains === undefined && entry.partOf === undefined)
    .map(
      (entry) => `${stamp(entry.at)} ${entry.statement.remark} ${signed(entry.statement.amount)}`,
    );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * 曜日と月日の巡り合わせ、最終日の記録の時刻を変えるために、基準の now を
 * 少しずつずらす。ダミーは同じ月の流れを作るが、どの日に何が重なるかが変わる
 */
const NOWS = Array.from({ length: 8 }, (_slot, index) => NOW + index * (41 * DAY_MS + 7 * HOUR_MS));

describe.each(["rich", "dense"] as const)("%s の読み取りの釣り合い", (scenario) => {
  it.each(NOWS.map((now) => [stamp(now), now]))(
    "%s 時点の台帳でも、どの区間の口座も残高の差額を振替と外部の増減で説明できる",
    (_label, now) => {
      const reading = readDummy(dummyData(scenario, now), now);

      expect(unexplainedGaps(reading)).toStrictEqual([]);
    },
  );

  it.each(NOWS.map((now) => [stamp(now), now]))(
    "%s 時点の台帳でも、どの区間の口座もログの行の合計が残高の差と合う",
    (_label, now) => {
      const reading = readDummy(dummyData(scenario, now), now);

      expect(changeGaps(reading)).toStrictEqual([]);
      expect(uncountedStatements(reading)).toStrictEqual([]);
    },
  );

  it.each(NOWS.map((now) => [stamp(now), now]))(
    "%s 時点の台帳でも、どの月もログの外との出入りの合計が見出しの増減と合う",
    (_label, now) => {
      const reading = readDummy(dummyData(scenario, now), now);

      expect(monthGaps(reading)).toStrictEqual([]);
    },
  );
});
