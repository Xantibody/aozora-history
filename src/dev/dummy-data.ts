import type { AutoTransferSetting, RegularTransferSetting } from "../domain/bank-settings.ts";
import type { BalanceSnapshot, TransferRecord } from "../domain/ledger.ts";
import type { Reservation, ReservationInput } from "../domain/reservation.ts";
import { changeCommentKey, transferCommentKey } from "../domain/comments.ts";
import type { CollectReport } from "../domain/diagnostics.ts";
import type { Comments } from "../domain/comments.ts";
import { DEFAULT_OBJECT_KEY } from "../infrastructure/r2client.ts";
import type { LedgerData } from "../domain/merge.ts";
import { STATEMENT_LIMIT } from "../infrastructure/collector.ts";
import type { StatementEntry } from "../domain/statement.ts";
import type { SyncConfig } from "../infrastructure/r2client.ts";
import { buildStamp } from "../build.ts";
import { createReservation } from "../domain/reservation.ts";
import { statementCommentKey } from "../domain/statement.ts";

/**
 * プレビュー用のダミー台帳。
 *
 * 画面の作りは「振替の記録」「残高の差額」「銀行APIの明細」が噛み合って
 * 初めて意味を持つ(たとえば定額自動振替は記録に残らず、差額から拾い直される)。
 * ばらばらな乱数を並べても画面は埋まるが、確かめたい噛み合わせは見えない。
 * そこで、給与・家賃・積立といった月の流れをそのまま作り、そこから
 * 残高・明細・記録を導く。
 */

export const SCENARIOS = ["rich", "empty", "dense"] as const;

export type Scenario = (typeof SCENARIOS)[number];

export interface DummyData {
  ledger: LedgerData;
  autoTransfers: AutoTransferSetting[];
  regularTransfers: RegularTransferSetting[];
  /** 型は定数から取る(このファイルは依存の数が上限に来ている) */
  tranMapping: typeof TRAN_MAPPING | null;
  syncConfig: SyncConfig | null;
  lastCollect: CollectReport;
  debugMode: boolean;
}

/** 既定は rich。URLの ?data= で切り替える */
export function toScenario(value: string | null): Scenario {
  return SCENARIOS.find((name) => name === value) ?? "rich";
}

/** 振替の出金側・入金側と同じ形。口座の参照だけのためにモジュールを増やさない */
type AccountRef = TransferRecord["from"];

const WALLET: AccountRef = { id: "133331", name: "01: お財布" };
const LIVING: AccountRef = { id: "133332", name: "02: 生活費" };
const SAVINGS: AccountRef = { id: "133333", name: "03: 積立" };
const SPECIAL: AccountRef = { id: "133334", name: "04: 特別費" };
const SPARE: AccountRef = { id: "133335", name: "05: 予備費" };

const ACCOUNTS: { ref: AccountRef; opening: number }[] = [
  { ref: WALLET, opening: 318_450 },
  { ref: LIVING, opening: 146_200 },
  { ref: SAVINGS, opening: 782_000 },
  { ref: SPECIAL, opening: 96_800 },
  { ref: SPARE, opening: 210_000 },
];

/** 銀行サイトで登録した定額自動振替。拡張は実行を検知できず、差額から拾い直す */
const AUTO_TRANSFER: AutoTransferSetting = {
  id: "auto-1",
  from: WALLET,
  to: SAVINGS,
  amount: 30_000,
};

/** 毎月の家賃(下の monthlyEvents が出す「ﾔﾁﾝ ｱｵｿﾞﾗﾌﾄﾞｳｻﾝ」)の契約 */
const REGULAR_TRANSFER: RegularTransferSetting = {
  id: "000003",
  payeeName: "ｱｵｿﾞﾗﾌﾄﾞｳｻﾝ",
  bankName: "みずほ銀行",
  amount: 95_000,
  active: true,
  groupName: "家賃",
};

/** 入出金の設定。口座振替(下の電気料金など)だけ生活費で受け、他はお財布 */
const TRAN_MAPPING = {
  atmWithdrawal: WALLET.id,
  atmDeposit: WALLET.id,
  debitWithdrawal: WALLET.id,
  directDebit: LIVING.id,
  sweepDebit: WALLET.id,
  fee: WALLET.id,
  interest: WALLET.id,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** 残高を見に行く時刻。実際も一覧ページを開いた夜に記録されることが多い */
const SNAPSHOT_HOUR = 22;
const SNAPSHOT_MINUTE = 30;
/** 最新の記録を「たった今」にはしない。銀行から取り込むまでの間が空くのが普通 */
const LATEST_GAP_MS = 20 * MINUTE_MS;

const SCENARIO_DAYS: Record<Scenario, number> = { rich: 120, empty: 0, dense: 420 };

const PAYDAY = 25;
const ALLOCATION_DAY = 26;
const RENT_DAY = 27;
const UTILITY_DAY = 5;
const CARD_DAY = 10;
const AUTO_TRANSFER_DAY = 1;
const MONDAY = 1;
const THURSDAY = 4;
/** デビット決済を入れる間隔(日) */
const DEBIT_EVERY = 6;

interface World {
  balances: Map<string, number>;
  snapshots: BalanceSnapshot[];
  transfers: TransferRecord[];
  statements: StatementEntry[];
  comments: Comments;
  /** 起算日ごとの明細番号。銀行は口座ごと・日ごとに採番する */
  serials: Map<string, number>;
  /** 次のスナップショットで確定する外部入出金に付けるメモ */
  pendingMemos: { accountId: string; text: string }[];
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function valueDateOf(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** 銀行サイトの「最終更新日時」表記 */
function updatedAtOf(at: Date): string {
  return `${at.getFullYear()}/${pad(at.getMonth() + 1)}/${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function nextEntryNumber(world: World, scope: string, valueDate: string): string {
  const key = `${scope}:${valueDate}`;
  const next = (world.serials.get(key) ?? 0) + 1;
  world.serials.set(key, next);
  return scope === "" ? pad(next).padStart(4, "0") : String(next);
}

interface Move {
  at: Date;
  accountId: string;
  amount: number;
  remark: string;
}

/** 代表口座(円普通預金)の残高。つかいわけ口座の合計と必ず一致する */
function primaryTotal(world: World): number {
  return [...world.balances.values()].reduce((sum, balance) => sum + balance, 0);
}

/** つかいわけ口座のお金を動かし、その口座の明細を1件残す */
function moveAccount(world: World, entry: Move): StatementEntry {
  const { at, accountId, amount, remark } = entry;
  const balance = (world.balances.get(accountId) ?? 0) + amount;
  world.balances.set(accountId, balance);
  const statement: StatementEntry = {
    entryNumber: nextEntryNumber(world, accountId, valueDateOf(at)),
    valueDate: valueDateOf(at),
    amount,
    balance,
    remark,
    accountId,
  };
  world.statements.push(statement);
  return statement;
}

/**
 * 銀行の外との出入り。給与・引落・デビットなど。
 *
 * 代表口座の残高はつかいわけ口座の合計なので、外から入った金は必ずどれかの
 * つかいわけ口座に入り、出る金もどれかから出る。同じ1件が代表口座の明細としても
 * つかいわけ口座の明細としても記録される(残高スナップショットの差分にも現れる)。
 * 戻すのは代表口座側の明細。コメントを紐付けるのはそちらのキーだった
 */
function external(world: World, entry: Move): StatementEntry {
  moveAccount(world, entry);
  const { at, amount, remark } = entry;
  const statement: StatementEntry = {
    entryNumber: nextEntryNumber(world, "", valueDateOf(at)),
    valueDate: valueDateOf(at),
    amount,
    balance: primaryTotal(world),
    remark,
  };
  world.statements.push(statement);
  return statement;
}

interface Transfer {
  at: Date;
  from: AccountRef;
  to: AccountRef;
  amount: number;
  /** 拡張が振替ページで拾えたか。定額自動振替のように記録に残らないものはfalse */
  recorded: boolean;
  memo?: string;
}

function transfer(world: World, plan: Transfer): void {
  const { at, from, to, amount } = plan;
  // つかいわけ口座間の移動は合計を変えないので、代表口座の明細には載らない
  moveAccount(world, { at, accountId: from.id, amount: -amount, remark: `振替 ${to.name}` });
  moveAccount(world, { at, accountId: to.id, amount, remark: `振替 ${from.name}` });
  if (!plan.recorded) {
    return;
  }
  const record: TransferRecord = { transferredAt: at.getTime(), from, to, amount };
  world.transfers.push(record);
  if (plan.memo !== undefined) {
    world.comments[transferCommentKey(record)] = { text: plan.memo, updatedAt: at.getTime() };
  }
}

function timeOf(day: Date, hour: number, minute: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
}

interface Event {
  at: Date;
  apply: () => void;
}

/** 給与が入り、つかいわけ口座へ移す日 */
function paydayEvents(world: World, day: Date): Event[] {
  const at = timeOf(day, 9, 0);
  return [
    {
      at,
      apply: (): void => {
        external(world, { at, accountId: WALLET.id, amount: 425_000, remark: "ｷﾕｳﾖ ｱｵｿﾞﾗｼﾖｳｼﾞ" });
        world.pendingMemos.push({ accountId: WALLET.id, text: "給料" });
      },
    },
  ];
}

/**
 * 生活費へ月にまとめて送るぶん。家賃とカードの引落は週ごとの振替では賄えず、
 * これが無いと生活費だけが月7万円ずつ減り続ける。残高がマイナスのつかいわけ口座は
 * 銀行では起こらないうえ、構成比がマイナスになるなど実物と違う画面しか見られない
 */
const LIVING_ALLOWANCE = 80_000;

/**
 * 給与の翌日にまとめて配分する。コメントは記録の時刻をキーにするため、
 * 続けて操作した3件でも同じ時刻にはしない(同じメモが全部に出てしまう)
 */
function allocationEvents(world: World, day: Date): Event[] {
  const toSavings = timeOf(day, 21, 15);
  const toSpecial = timeOf(day, 21, 18);
  const toLiving = timeOf(day, 21, 21);
  return [
    {
      at: toSavings,
      apply: (): void => {
        transfer(world, {
          at: toSavings,
          from: WALLET,
          to: SAVINGS,
          amount: 50_000,
          recorded: true,
          memo: "つみたて",
        });
      },
    },
    {
      at: toSpecial,
      apply: (): void => {
        transfer(world, {
          at: toSpecial,
          from: WALLET,
          to: SPECIAL,
          amount: 15_000,
          recorded: true,
          memo: "特別費の積み増し",
        });
      },
    },
    {
      at: toLiving,
      apply: (): void => {
        transfer(world, {
          at: toLiving,
          from: WALLET,
          to: LIVING,
          amount: LIVING_ALLOWANCE,
          recorded: true,
          memo: "家賃・カードぶん",
        });
      },
    },
  ];
}

function monthlyEvents(world: World, day: Date): Event[] {
  const dayOfMonth = day.getDate();
  if (dayOfMonth === AUTO_TRANSFER_DAY) {
    const at = timeOf(day, 3, 0);
    return [
      {
        at,
        // 銀行が夜間に実行する。拡張は振替ページを見ていないので記録に残らない
        apply: (): void => {
          transfer(world, {
            at,
            from: AUTO_TRANSFER.from,
            to: AUTO_TRANSFER.to,
            amount: AUTO_TRANSFER.amount,
            recorded: false,
          });
        },
      },
    ];
  }
  if (dayOfMonth === UTILITY_DAY) {
    const at = timeOf(day, 4, 30);
    return [
      {
        at,
        apply: (): void => {
          external(world, { at, accountId: SPECIAL.id, amount: -12_400, remark: "ﾃﾞﾝｷﾘﾖｳｷﾝ" });
        },
      },
    ];
  }
  if (dayOfMonth === CARD_DAY) {
    const at = timeOf(day, 5, 0);
    return [
      {
        at,
        apply: (): void => {
          const statement = external(world, {
            at,
            accountId: LIVING.id,
            amount: -87_543,
            remark: "ｸﾚｼﾞﾂﾄｶ-ﾄﾞ",
          });
          world.comments[statementCommentKey(statement)] = {
            text: "カード引落",
            updatedAt: at.getTime(),
          };
        },
      },
    ];
  }
  if (dayOfMonth === PAYDAY) {
    return paydayEvents(world, day);
  }
  if (dayOfMonth === ALLOCATION_DAY) {
    return allocationEvents(world, day);
  }
  if (dayOfMonth === RENT_DAY) {
    const at = timeOf(day, 4, 30);
    return [
      {
        at,
        apply: (): void => {
          external(world, { at, accountId: LIVING.id, amount: -95_000, remark: "ﾔﾁﾝ ｱｵｿﾞﾗﾌﾄﾞｳｻﾝ" });
          world.pendingMemos.push({ accountId: LIVING.id, text: "家賃" });
        },
      },
    ];
  }
  return [];
}

function weeklyEvents(world: World, day: Date): Event[] {
  const dayOfWeek = day.getDay();
  if (dayOfWeek === MONDAY) {
    const at = timeOf(day, 20, 10);
    return [
      {
        at,
        apply: (): void => {
          transfer(world, {
            at,
            from: WALLET,
            to: LIVING,
            amount: 30_000,
            recorded: true,
            memo: "今週の生活費",
          });
        },
      },
    ];
  }
  if (dayOfWeek === THURSDAY) {
    const at = timeOf(day, 12, 40);
    return [
      {
        at,
        apply: (): void => {
          transfer(world, { at, from: WALLET, to: SPARE, amount: 5000, recorded: true });
        },
      },
    ];
  }
  return [];
}

const DEBIT_SHOPS = ["ｽ-ﾊﾟ- ｱｵｿﾞﾗ", "ﾄﾞﾗﾂｸﾞｽﾄｱ", "ｶﾌｴ ﾐﾄﾞﾘ", "ﾎﾞﾝ ﾌﾞ-ﾗﾝｼﾞｴ"];

/**
 * デビット決済。外部出金の摘要を1件に絞れるよう、同じ口座で他の出入りがある日は入れない
 * (同じ日に複数あると差額が合算され、どの明細のことか言い切れなくなる)
 */
function debitEvents(world: World, day: Date, index: number): Event[] {
  const dayOfMonth = day.getDate();
  const busy = dayOfMonth === RENT_DAY || day.getDay() === MONDAY;
  if (busy || index % DEBIT_EVERY !== 0) {
    return [];
  }
  const at = timeOf(day, 18, 45);
  return [
    {
      at,
      apply: (): void => {
        external(world, {
          at,
          accountId: LIVING.id,
          amount: -(2400 + (index % 7) * 640),
          remark: DEBIT_SHOPS[index % DEBIT_SHOPS.length],
        });
      },
    },
  ];
}

function takeSnapshot(world: World, at: Date): void {
  world.snapshots.push({
    takenAt: at.getTime(),
    updatedAt: updatedAtOf(at),
    accounts: ACCOUNTS.map((account) => ({
      id: account.ref.id,
      name: account.ref.name,
      balance: world.balances.get(account.ref.id) ?? 0,
    })),
  });
  for (const memo of world.pendingMemos) {
    // 外部入出金は「区間の終わり」に立つため、キーはこのスナップショットの時刻になる
    const key = changeCommentKey({
      accountId: memo.accountId,
      accountName: "",
      fromTakenAt: 0,
      toTakenAt: at.getTime(),
      delta: 0,
      transferDelta: 0,
      externalDelta: 0,
    });
    world.comments[key] = { text: memo.text, updatedAt: at.getTime() };
  }
  world.pendingMemos = [];
}

/** daysBack 日前の、出来事を起こす日 */
function dayOf(now: number, daysBack: number): Date {
  return new Date(now - daysBack * DAY_MS);
}

/**
 * その日のスナップショット時刻。最終日は now を追い越さないようにする。
 * 0時20分までに作ると最終日の記録は前日の夜になるが、出来事は dayOf の日のまま拾う
 * (記録の日付で拾うと、前日の出来事がもう一度起きる)
 */
function snapshotTimeOf(now: number, daysBack: number): number {
  const evening = timeOf(dayOf(now, daysBack), SNAPSHOT_HOUR, SNAPSHOT_MINUTE).getTime();
  return Math.min(evening, now - LATEST_GAP_MS);
}

/** 口座ごとに直近ぶんだけ残す。銀行APIも最新100件までしか返さない */
function limitStatements(statements: StatementEntry[]): StatementEntry[] {
  const byScope = new Map<string, StatementEntry[]>();
  for (const statement of statements) {
    const scope = statement.accountId ?? "";
    byScope.set(scope, [...(byScope.get(scope) ?? []), statement]);
  }
  return [...byScope.values()].flatMap((lines) => lines.slice(-STATEMENT_LIMIT));
}

function simulate(days: number, now: number): World {
  const world: World = {
    balances: new Map(ACCOUNTS.map((account) => [account.ref.id, account.opening])),
    snapshots: [],
    transfers: [],
    statements: [],
    comments: {},
    serials: new Map(),
    pendingMemos: [],
  };
  for (let index = 0; index < days; index += 1) {
    const takenAt = snapshotTimeOf(now, days - 1 - index);
    const day = dayOf(now, days - 1 - index);
    const events = [
      ...monthlyEvents(world, day),
      ...weeklyEvents(world, day),
      ...debitEvents(world, day, index),
    ];
    for (const event of events.toSorted((left, right) => left.at.getTime() - right.at.getTime())) {
      // 最終日は途中まで。まだ起きていないことを記録に混ぜない
      if (event.at.getTime() <= takenAt && index > 0) {
        event.apply();
      }
    }
    takeSnapshot(world, new Date(takenAt));
  }
  return world;
}

function collectReport(now: number, statements: number): CollectReport {
  return {
    at: now - LATEST_GAP_MS,
    build: buildStamp,
    skipped: false,
    balances: { count: ACCOUNTS.length, saved: false },
    statements: { count: STATEMENT_LIMIT, saved: false },
    accountStatements: { count: statements, saved: true },
    autoTransfers: { count: 1, saved: false },
    regularTransfers: { count: 1, saved: false },
    errors: [],
  };
}

const SYNC_CONFIG: SyncConfig = {
  accountId: "dev0000000000000000000000000000",
  bucket: "aozora-history-dev",
  objectKey: DEFAULT_OBJECT_KEY,
  accessKeyId: "DEVACCESSKEYID",
  secretAccessKey: "dev-secret-access-key",
};

/** 書き溜めた予約。同じ口座の組を2件入れて合算を、済んだものを1件入れて履歴を見せる */
function dummyReservations(now: number): Reservation[] {
  const [wallet, living, savings] = ACCOUNTS.map((account) => account.ref);
  const reserve = (id: string, daysAgo: number, input: ReservationInput): Reservation =>
    createReservation(input, { id, at: now - daysAgo * DAY_MS });
  return [
    {
      ...reserve("dev-1", 9, { from: wallet, to: living, amount: 12_000, memo: "食費" }),
      state: "done",
      updatedAt: now - 7 * DAY_MS,
    },
    reserve("dev-2", 4, { from: wallet, to: savings, amount: 5000, memo: "旅行" }),
    reserve("dev-3", 2, { from: wallet, to: living, amount: 3200, memo: "日用品" }),
    reserve("dev-4", 1, { from: wallet, to: savings, amount: 3000, memo: "" }),
  ];
}

/**
 * シナリオぶんのダミー台帳。now を基準に組み立てるため、いつ開いても
 * 「当月」に記録が入っている
 */
export function dummyData(scenario: Scenario, now: number): DummyData {
  const world = simulate(SCENARIO_DAYS[scenario], now);
  const statements = limitStatements(world.statements);
  const empty = world.snapshots.length === 0;
  return {
    ledger: {
      snapshots: world.snapshots,
      transfers: world.transfers,
      statements,
      comments: world.comments,
      deletions: {},
      reservations: empty ? [] : dummyReservations(now),
    },
    autoTransfers: empty ? [] : [AUTO_TRANSFER],
    regularTransfers: empty ? [] : [REGULAR_TRANSFER],
    tranMapping: empty ? null : TRAN_MAPPING,
    syncConfig: empty ? null : SYNC_CONFIG,
    lastCollect: collectReport(now, statements.length),
    debugMode: true,
  };
}
