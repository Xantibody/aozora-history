import { r2ConnectionError, r2LedgerError, r2ResponseError } from "./r2error.ts";
import { sha256Hex, signRequest } from "./sigv4.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { R2Method } from "./r2error.ts";
import { parseLedgerJson } from "../domain/serialization.ts";

export interface SyncConfig {
  accountId: string;
  bucket: string;
  objectKey: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export const DEFAULT_OBJECT_KEY = "aozora-history.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function parseJsonOrThrow(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("JSONとして読み込めませんでした");
  }
}

/** エクスポートした同期設定JSONを検証しつつ読み込む */
export function parseSyncConfigJson(text: string): SyncConfig {
  const parsed = parseJsonOrThrow(text);
  if (!isRecord(parsed)) {
    throw new Error("同期設定の形式が正しくありません");
  }
  const { accountId, bucket, objectKey, accessKeyId, secretAccessKey } = parsed;
  if (
    !isNonEmptyString(accountId) ||
    !isNonEmptyString(bucket) ||
    !isNonEmptyString(accessKeyId) ||
    !isNonEmptyString(secretAccessKey)
  ) {
    throw new Error("同期設定の形式が正しくありません");
  }
  return {
    accountId,
    bucket,
    objectKey: isNonEmptyString(objectKey) ? objectKey : DEFAULT_OBJECT_KEY,
    accessKeyId,
    secretAccessKey,
  };
}

export interface FetchResponse {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
}

/** R2上の台帳と、それを読んだときの版(ETag) */
export interface RemoteLedger {
  data: LedgerData;
  etag: string | null;
}

const HTTP_NOT_FOUND = 404;
const HTTP_PRECONDITION_FAILED = 412;
const WEAK_PREFIX = "W/";

/**
 * R2専用。読んだ版のETagを、書き込みの条件に使える強い形にする。
 * R2のS3 APIはJSONのGETを圧縮して返し、そのときETagに W/ を付けて弱める。
 * 弱めても値は置かれているオブジェクトのMD5のままなので、W/ を外せば同じ版を指す
 */
// AIDEV-NOTE: R2のIf-Matchは強い比較で、弱いETagは一致せず書き込みが毎回412になる。
// 圧縮を断る Accept-Encoding: identity はブラウザのfetchでは送れない(禁止ヘッダー)。
// 他のS3互換サービスの W/ は本当に弱い版のことがあるので、同期先を広げるとき(#76)は流用しない
function r2StrongEtag(etag: string | null): string | null {
  return etag?.startsWith(WEAK_PREFIX) === true ? etag.slice(WEAK_PREFIX.length) : etag;
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; cache?: RequestCache },
) => Promise<FetchResponse>;

/**
 * 読んだ版から変わっていないときだけ書く条件。他端末の書き込みを上書きで消さないため。
 * ETagが取れなかったときは条件を付けられないので、従来どおり上書きする
 */
function preconditionOf(base: BaseVersion | null): Record<string, string> {
  if (base === null) {
    return { "if-none-match": "*" };
  }
  return base.etag === null ? {} : { "if-match": base.etag };
}

/** 書き込みの元にしたR2の版 */
export type BaseVersion = Pick<RemoteLedger, "etag">;

/** 失敗の詳細に残す、書き込みの条件。preconditionOf が付けるヘッダーと同じもの */
export function describePrecondition(base: BaseVersion | null): string {
  if (base === null) {
    return "If-None-Match: *";
  }
  return base.etag === null ? "no precondition" : `If-Match: ${base.etag}`;
}

/**
 * etag: 書けた。書いた版(応答から取れなければnull)
 * conflict: R2が読んだ版から変わっていたため、書かなかった
 */
export type UploadResult = { etag: string | null } | "conflict";

interface RequestOptions {
  body?: string;
  headers?: Record<string, string>;
}

export class R2Client {
  private readonly config: SyncConfig;

  private readonly fetchFn: FetchLike;

  private readonly now: () => Date;

  public constructor(config: SyncConfig, fetchFn: FetchLike, now: () => Date) {
    this.config = config;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  /** 同期先。覚えた版が同じ同期先のものか確かめるのに使う */
  public get target(): string {
    const { accountId, bucket, objectKey } = this.config;
    return `${accountId}/${bucket}/${objectKey}`;
  }

  /** 台帳のオブジェクトのURL */
  public get url(): string {
    const { accountId, bucket, objectKey } = this.config;
    return `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${objectKey}`;
  }

  private async request(method: R2Method, options: RequestOptions = {}): Promise<FetchResponse> {
    const { body, headers: extraHeaders } = options;
    const url = new URL(this.url);
    const payloadHash = await sha256Hex(body ?? "");
    const headers = await signRequest({
      method,
      url,
      headers: {
        "x-amz-content-sha256": payloadHash,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...extraHeaders,
      },
      payloadHash,
      accessKeyId: this.config.accessKeyId,
      secretAccessKey: this.config.secretAccessKey,
      region: "auto",
      service: "s3",
      date: this.now(),
    });
    try {
      // AIDEV-NOTE: FirefoxはCache-Controlのない応答を推測で使い回す。その古い版をIf-Matchに
      // すると、R2が先へ進んでいる限りPUTが412で断られ続ける。台帳に付ける印(upload)だけでは、
      // 印の付く前にキャッシュされた応答が残る
      return await this.fetchFn(url.toString(), { method, headers, body, cache: "no-store" });
    } catch (error) {
      throw r2ConnectionError(method, this.url, error);
    }
  }

  /** 同期データが未作成(404)ならnullを返す */
  public async download(): Promise<RemoteLedger | null> {
    const res = await this.request("GET");
    if (res.status === HTTP_NOT_FOUND) {
      return null;
    }
    if (!res.ok) {
      throw r2ResponseError("GET", this.url, { status: res.status, body: await res.text() });
    }
    const text = await res.text();
    try {
      // オブジェクトキーの指定ミスなどで別のデータが置かれていても、
      // マージ経由でローカルの記録を壊さないよう検証してから取り込む
      return { data: parseLedgerJson(text), etag: r2StrongEtag(res.headers.get("etag")) };
    } catch (error) {
      throw r2LedgerError(this.url, error);
    }
  }

  /** base は書き戻しの元にした版。R2がその版のままのときだけ書く */
  public async upload(data: LedgerData, base: BaseVersion | null): Promise<UploadResult> {
    const res = await this.request("PUT", {
      body: JSON.stringify(data),
      // R2はこれを覚えてGETの応答に付けるので、この修正の入っていない端末もキャッシュを使い回さない
      headers: { "cache-control": "no-store", ...preconditionOf(base) },
    });
    if (res.status === HTTP_PRECONDITION_FAILED) {
      return "conflict";
    }
    if (!res.ok) {
      throw r2ResponseError("PUT", this.url, { status: res.status, body: await res.text() });
    }
    return { etag: res.headers.get("etag") };
  }
}
