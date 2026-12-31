import type { FetchLike, FetchResponse, SyncConfig } from "./r2client.ts";
import { R2Client, parseSyncConfigJson } from "./r2client.ts";
import { describe, expect, it } from "vitest";
import type { LedgerData } from "../domain/merge.ts";

const config: SyncConfig = {
  accountId: "abc123",
  bucket: "aozora",
  objectKey: "aozora-history.json",
  accessKeyId: "key",
  secretAccessKey: "secret",
};

const emptyLedger: LedgerData = {
  snapshots: [],
  transfers: [],
  statements: [],
  comments: {},
  deletions: {},
  reservations: [],
};

const remoteLedger: LedgerData = {
  snapshots: [
    { takenAt: 10, updatedAt: null, accounts: [{ id: "100", name: "お財布", balance: 100 }] },
  ],
  transfers: [],
  statements: [],
  comments: { "transfer:1": { text: "リモート", updatedAt: 0 } },
  deletions: {},
  reservations: [],
};

interface Request {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  cache?: RequestCache;
}

interface FakeResponse {
  status: number;
  body?: string;
  etag?: string;
}

function fakeFetch(responses: FakeResponse[]): {
  fetchFn: FetchLike;
  requests: Request[];
} {
  const requests: Request[] = [];
  const fetchFn: FetchLike = (url, init) => {
    const { method, headers, body, cache } = init;
    requests.push({ url, method, headers, body, cache });
    const res = responses[requests.length - 1] ?? { status: 200 };
    const response: FetchResponse = {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: { get: (name) => (name.toLowerCase() === "etag" ? (res.etag ?? null) : null) },
      text: () => Promise.resolve(res.body ?? ""),
    };
    return Promise.resolve(response);
  };
  return { fetchFn, requests };
}

/** 応答を返さずに失敗するfetch。オフラインやホストの許可がないときのFirefoxと同じ */
const unreachable: FetchLike = () =>
  Promise.reject(new TypeError("NetworkError when attempting to fetch resource."));

const OBJECT_URL = "https://abc123.r2.cloudflarestorage.com/aozora/aozora-history.json";

function client(fetchFn: FetchLike): R2Client {
  return new R2Client(config, fetchFn, () => new Date(Date.UTC(2026, 6, 10)));
}

describe("R2Client", () => {
  it("バケットとキーからURLを組み立てて署名付きGETする", async () => {
    const { fetchFn, requests } = fakeFetch([
      { status: 200, body: JSON.stringify(remoteLedger), etag: '"v1"' },
    ]);

    const remote = await client(fetchFn).download();

    // ETagは書き戻すときに、読んだ版から変わっていないことの条件に使う
    expect(remote).toStrictEqual({ data: remoteLedger, etag: '"v1"' });
    expect(requests[0].url).toBe(
      "https://abc123.r2.cloudflarestorage.com/aozora/aozora-history.json",
    );
    expect(requests[0].headers.authorization).toContain("AWS4-HMAC-SHA256 Credential=key/");
    expect(requests[0].headers["x-amz-content-sha256"]).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  // R2のS3 APIはJSONを圧縮して返し、そのときETagを弱める。If-Matchは強い比較なので、
  // 弱いままでは書き込みが毎回412で断られる
  it("R2が圧縮して弱めたETagは、書き込みの条件に使える強い形で返す", async () => {
    const { fetchFn } = fakeFetch([
      { status: 200, body: JSON.stringify(remoteLedger), etag: 'W/"v1"' },
    ]);

    const remote = await client(fetchFn).download();

    expect(remote?.etag).toBe('"v1"');
  });

  it("R2を読むときはブラウザのキャッシュを使わない", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 404 }]);

    await client(fetchFn).download();

    expect(requests[0].cache).toBe("no-store");
  });

  it("404はまだ同期データがないものとしてnullを返す", async () => {
    const { fetchFn } = fakeFetch([{ status: 404 }]);

    await expect(client(fetchFn).download()).resolves.toBeNull();
  });

  it("R2に断られたら、失敗した操作と理由を短く言い、詳細にリクエストとR2の答えを残す", async () => {
    const body =
      '<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code>' +
      "<Message>The request signature does not match.</Message></Error>";
    const { fetchFn } = fakeFetch([{ status: 403, body }]);

    await expect(client(fetchFn).download()).rejects.toMatchObject({
      message: "R2からの取得に失敗: シークレットアクセスキーが違う",
      detail: `GET ${OBJECT_URL} -> HTTP 403 SignatureDoesNotMatch: The request signature does not match.`,
    });
  });

  it("R2側の障害なら、その旨を短く言う", async () => {
    const { fetchFn } = fakeFetch([{ status: 503 }]);

    await expect(client(fetchFn).upload(remoteLedger, null)).rejects.toMatchObject({
      message: "R2への保存に失敗: R2側の障害",
      detail: `PUT ${OBJECT_URL} -> HTTP 503`,
    });
  });

  it("エラー名のない応答なら、HTTPの番号を言い、詳細に応答の本文を残す", async () => {
    const { fetchFn } = fakeFetch([{ status: 400, body: "Bad Request" }]);

    await expect(client(fetchFn).download()).rejects.toMatchObject({
      message: "R2からの取得に失敗: HTTP 400",
      detail: `GET ${OBJECT_URL} -> HTTP 400; body: Bad Request`,
    });
  });

  it("R2に届かなかったら、接続できないと言い、詳細にfetchの失敗を残す", async () => {
    await expect(client(unreachable).upload(remoteLedger, null)).rejects.toMatchObject({
      message: "R2への保存に失敗: R2に接続できない",
      detail: `PUT ${OBJECT_URL} -> no response (TypeError: NetworkError when attempting to fetch resource.)`,
    });
  });

  it("台帳の形式でないデータはローカルを壊さないようエラーにする", async () => {
    const wrongObject = { snapshots: "not an array" };
    const { fetchFn } = fakeFetch([{ status: 200, body: JSON.stringify(wrongObject) }]);

    await expect(client(fetchFn).download()).rejects.toMatchObject({
      message: "R2からの取得に失敗: 台帳として読めない",
      detail: expect.stringContaining("形式が正しくありません") as string,
    });
  });

  it("JSONでないファイルなら、台帳として読めないと言い、詳細に読めなかった理由を残す", async () => {
    const { fetchFn } = fakeFetch([{ status: 200, body: "<html>error page</html>" }]);

    await expect(client(fetchFn).download()).rejects.toMatchObject({
      message: "R2からの取得に失敗: 台帳として読めない",
      detail: `GET ${OBJECT_URL} -> HTTP 200, not a ledger (Error: JSONとして読み込めませんでした)`,
    });
  });

  it("アップロードはJSONボディをPUTする", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 200 }]);

    await client(fetchFn).upload(remoteLedger, null);

    expect(requests[0].method).toBe("PUT");
    expect(JSON.parse(requests[0].body!)).toStrictEqual(remoteLedger);
    expect(requests[0].headers["content-type"]).toBe("application/json");
  });

  it("台帳には、どの端末も読み込みでキャッシュを使い回さないよう印を付けて置く", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 200 }]);

    await client(fetchFn).upload(remoteLedger, null);

    // R2はPUTのCache-Controlを覚え、以後のGETの応答に付ける
    expect(requests[0].headers["cache-control"]).toBe("no-store");
  });

  it("読んだ版があれば、その版から変わっていないときだけ書くようIf-Matchを付ける", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 200 }]);

    await client(fetchFn).upload(remoteLedger, { etag: '"v1"' });

    expect(requests[0].headers["if-match"]).toBe('"v1"');
  });

  it("R2に未作成だったなら、その間に他端末が作っていたら書かないようIf-None-Matchを付ける", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 200 }]);

    await client(fetchFn).upload(remoteLedger, null);

    expect(requests[0].headers["if-none-match"]).toBe("*");
  });
});

describe("parseSyncConfigJson", () => {
  it("エクスポートした同期設定を読み込める", () => {
    expect(parseSyncConfigJson(JSON.stringify(config))).toStrictEqual(config);
  });

  it("objectKeyが無ければデフォルトを補う", () => {
    const { objectKey: _removed, ...withoutKey } = config;

    expect(parseSyncConfigJson(JSON.stringify(withoutKey))).toStrictEqual({
      ...config,
      objectKey: "aozora-history.json",
    });
  });

  it("JSONでなければエラーにする", () => {
    expect(() => parseSyncConfigJson("not json")).toThrow("JSONとして読み込めませんでした");
  });

  it.each(["accountId", "bucket", "accessKeyId", "secretAccessKey"])(
    "%s が欠けていたらエラーにする",
    (field) => {
      const broken = { ...config, [field]: undefined };

      expect(() => parseSyncConfigJson(JSON.stringify(broken))).toThrow(
        "同期設定の形式が正しくありません",
      );
    },
  );

  it("空文字のフィールドはエラーにする", () => {
    const broken = { ...config, accountId: "" };

    expect(() => parseSyncConfigJson(JSON.stringify(broken))).toThrow(
      "同期設定の形式が正しくありません",
    );
  });

  it("台帳のJSONを渡してもエラーにする", () => {
    expect(() => parseSyncConfigJson(JSON.stringify(emptyLedger))).toThrow(
      "同期設定の形式が正しくありません",
    );
  });
});
