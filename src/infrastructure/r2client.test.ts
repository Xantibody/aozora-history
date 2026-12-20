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
};

const remoteLedger: LedgerData = {
  snapshots: [
    { takenAt: 10, updatedAt: null, accounts: [{ id: "100", name: "お財布", balance: 100 }] },
  ],
  transfers: [],
  statements: [],
  comments: { "transfer:1": { text: "リモート", updatedAt: 0 } },
  deletions: {},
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

  it("R2を読むときはブラウザのキャッシュを使わない", async () => {
    const { fetchFn, requests } = fakeFetch([{ status: 404 }]);

    await client(fetchFn).download();

    expect(requests[0].cache).toBe("no-store");
  });

  it("404はまだ同期データがないものとしてnullを返す", async () => {
    const { fetchFn } = fakeFetch([{ status: 404 }]);

    await expect(client(fetchFn).download()).resolves.toBeNull();
  });

  it("R2に断られたら、R2のエラー名と説明、確かめる設定を出す", async () => {
    const body =
      '<?xml version="1.0" encoding="UTF-8"?><Error><Code>SignatureDoesNotMatch</Code>' +
      "<Message>The request signature does not match.</Message></Error>";
    const { fetchFn } = fakeFetch([{ status: 403, body }]);

    await expect(client(fetchFn).download()).rejects.toThrow(
      [
        "R2からの取得に失敗しました: HTTP 403 SignatureDoesNotMatch",
        "R2の説明: The request signature does not match.",
        "シークレットアクセスキーが正しいか確認してください",
      ].join("\n"),
    );
  });

  it("R2に届かなかったら、接続の失敗として確かめることを出す", async () => {
    await expect(client(unreachable).upload(remoteLedger, null)).rejects.toThrow(
      [
        "R2への保存に失敗しました: R2に接続できませんでした (NetworkError when attempting to fetch resource.)",
        "ネットワークにつながっているか、アカウントIDが正しいか、拡張機能に *.r2.cloudflarestorage.com へのアクセスが許可されているか確認してください",
      ].join("\n"),
    );
  });

  it("その他のエラーは例外にする", async () => {
    const { fetchFn } = fakeFetch([{ status: 403 }]);

    await expect(client(fetchFn).download()).rejects.toThrow("403");
  });

  it("台帳の形式でないデータはローカルを壊さないようエラーにする", async () => {
    const wrongObject = { snapshots: "not an array" };
    const { fetchFn } = fakeFetch([{ status: 200, body: JSON.stringify(wrongObject) }]);

    await expect(client(fetchFn).download()).rejects.toThrow("形式が正しくありません");
  });

  it("台帳として読めないファイルなら、どのキーのファイルかを添えて出す", async () => {
    const { fetchFn } = fakeFetch([{ status: 200, body: "<html>error page</html>" }]);

    await expect(client(fetchFn).download()).rejects.toThrow(
      [
        "R2からの取得に失敗しました: 置かれているファイルを台帳として読めません (JSONとして読み込めませんでした)",
        "オブジェクトキー「aozora-history.json」に、台帳以外のファイルが置かれていないか確認してください",
      ].join("\n"),
    );
  });

  it("JSONでないデータはエラーにする", async () => {
    const { fetchFn } = fakeFetch([{ status: 200, body: "<html>error page</html>" }]);

    await expect(client(fetchFn).download()).rejects.toThrow("JSONとして読み込めませんでした");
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
