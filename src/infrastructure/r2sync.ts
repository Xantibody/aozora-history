import type { R2Client, RemoteLedger, UploadResult } from "./r2client.ts";
import { R2Error, describeCause, r2ConflictError } from "./r2error.ts";
import type { HistoryStore } from "./storage.ts";
import type { LedgerData } from "../domain/merge.ts";
import { describePrecondition } from "./r2client.ts";
import { mergeLedgers } from "../domain/merge.ts";
import { sha256Hex } from "./sigv4.ts";

/**
 * 台帳に載せる記録の種類の世代。種類を足したら上げる。
 *
 * 古い版の拡張は、知らない種類の記録をR2から読んでも捨てて「同期済み」と覚える。
 * その版を条件に書くと、R2にしかない記録(他端末の予約など)を消してしまうため、
 * 世代の違う覚えは使わずに読み直す
 */
const LEDGER_FORMAT = 2;

/** 最後に同期したR2の版と、そのときの台帳の内容 */
export interface SyncedVersion {
  /** 同期先。設定が変わったら別の版として扱う */
  target: string;
  etag: string;
  /** 台帳のJSONのSHA-256 */
  digest: string;
  /** 同期した拡張が知っていた記録の種類。世代を持たない版が覚えたものには無い */
  format?: number;
}

// AIDEV-NOTE: 順序まで含めた文字列比較。マージは並びを揃えるので同じ内容なら一致し、
// 取りこぼしても余計な書き込みが1回増えるだけで記録は壊れない
function sameLedger(left: LedgerData, right: LedgerData): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

interface SyncSides {
  merged: LedgerData;
  latest: LedgerData;
  remote: RemoteLedger | null;
}

/** マージ結果を、それと食い違う側にだけ書き戻す */
async function writeBack(
  store: HistoryStore,
  client: R2Client,
  { merged, latest, remote }: SyncSides,
): Promise<UploadResult> {
  // 書き込みはstorage.onChangedを鳴らし、backgroundの自動同期をもう一度走らせる
  if (!sameLedger(merged, latest)) {
    await store.replaceLedger(merged);
  }
  // 同じ内容の書き直しはClass A操作を消費するだけなので省く
  if (remote === null || !sameLedger(merged, remote.data)) {
    return client.upload(merged, remote);
  }
  return { etag: remote.etag };
}

function digestOf(ledger: LedgerData): Promise<string> {
  return sha256Hex(JSON.stringify(ledger));
}

/** 次の同期で読まずに書けるよう、R2の版とその内容を覚える */
async function finishSync(
  store: HistoryStore,
  client: R2Client,
  { data, etag }: RemoteLedger,
): Promise<void> {
  await store.syncStatus.markSynced(
    etag === null
      ? null
      : { target: client.target, etag, digest: await digestOf(data), format: LEDGER_FORMAT },
  );
}

/** R2が読んだ版から変わり続けたときに諦めるまでの試行回数 */
const MAX_SYNC_ATTEMPTS = 3;

/** R2を読み、ローカルとマージする */
async function readAndMerge(store: HistoryStore, client: R2Client): Promise<SyncSides> {
  const local = await store.loadLedger();
  const remote = await client.download();
  const remoteMerged = remote === null ? local : mergeLedgers(local, remote.data);
  // ダウンロード待ちの間に増えた記録をreplaceLedgerで消さないよう、最新のローカルと再マージする
  const latest = await store.loadLedger();
  return { merged: mergeLedgers(remoteMerged, latest), latest, remote };
}

async function syncAttempt(
  store: HistoryStore,
  client: R2Client,
  preconditions: string[],
): Promise<LedgerData> {
  const sides = await readAndMerge(store, client);
  const result = await writeBack(store, client, sides);
  if (result === "conflict") {
    const tried = [...preconditions, describePrecondition(sides.remote)];
    if (tried.length >= MAX_SYNC_ATTEMPTS) {
      throw r2ConflictError(client.url, tried);
    }
    // R2の今の版を読み直してマージし直す。ローカルへ書いた分は和集合なので次の回でも残る
    return syncAttempt(store, client, tried);
  }
  await finishSync(store, client, { data: sides.merged, etag: result.etag });
  return sides.merged;
}

/** 画面に出す要約と、調べるための詳細。R2の失敗でなければ、どこで起きたかをスタックに頼る */
function failureOf(error: unknown): { summary: string; detail: string } {
  if (error instanceof R2Error) {
    return { summary: error.message, detail: error.detail };
  }
  const stack = error instanceof Error && error.stack !== undefined ? `\n${error.stack}` : "";
  return { summary: "同期に失敗: 予期しないエラー", detail: `${describeCause(error)}${stack}` };
}

/**
 * 失敗を残す。backgroundの自動同期とダッシュボードを開いたときの同期は呼び出し元に
 * 画面がなく、残さなければ失敗に誰も気づけない
 */
async function keepFailure(store: HistoryStore, error: unknown): Promise<void> {
  await store.syncStatus.markSyncFailed(failureOf(error));
}

/** ローカルとR2をマージし、両方へ書き戻す */
export async function syncWithR2(store: HistoryStore, client: R2Client): Promise<LedgerData> {
  try {
    return await syncAttempt(store, client, []);
  } catch (error) {
    await keepFailure(store, error);
    throw error;
  }
}

/** 覚えた版を条件にローカルを書く。その版の後に他端末が書いていたらnull */
async function pushOverVersion(
  store: HistoryStore,
  client: R2Client,
  version: SyncedVersion,
): Promise<LedgerData | null> {
  const local = await store.loadLedger();
  if ((await digestOf(local)) === version.digest) {
    return local;
  }
  const result = await client.upload(local, { etag: version.etag });
  if (result === "conflict") {
    return null;
  }
  await finishSync(store, client, { data: local, etag: result.etag });
  return local;
}

/**
 * 記録をR2へ送る。R2が前回同期した版のままなら、その中身はすべてローカルに
 * 取り込み済みなので、読まずにローカルをそのまま書ける。版がわからないときと、
 * その版の後に他端末が書いていたときだけ、読んでマージする
 */
// AIDEV-NOTE: ローカルは和集合のマージと削除のtombstoneでしか変わらず、同期した内容を
// 失わない。これが崩れる書き換え(マージせずに台帳を差し替える等)を足すと、R2の記録を消す
export async function pushToR2(store: HistoryStore, client: R2Client): Promise<LedgerData> {
  try {
    const version = await store.syncStatus.loadSyncedVersion();
    const known = version?.target === client.target && version.format === LEDGER_FORMAT;
    const pushed = known ? await pushOverVersion(store, client, version) : null;
    return pushed ?? (await syncAttempt(store, client, []));
  } catch (error) {
    await keepFailure(store, error);
    throw error;
  }
}
