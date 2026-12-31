import type { FetchLike, FetchResponse, SyncConfig } from "./r2client.ts";
import { HistoryStore, LEDGER_KEYS } from "./storage.ts";
import { describe, expect, it } from "vitest";
import { pushToR2, syncWithR2 } from "./r2sync.ts";
import type { LedgerData } from "../domain/merge.ts";
import { R2Client } from "./r2client.ts";
import type { StorageArea } from "./storage.ts";
import { createReservation } from "../domain/reservation.ts";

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

function headersOf(etag?: string): FetchResponse["headers"] {
  return { get: (name) => (name.toLowerCase() === "etag" ? (etag ?? null) : null) };
}

function toResponse(res: FakeResponse): FetchResponse {
  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300,
    headers: headersOf(res.etag),
    text: () => Promise.resolve(res.body ?? ""),
  };
}

function fakeFetch(responses: FakeResponse[]): {
  fetchFn: FetchLike;
  requests: Request[];
} {
  const requests: Request[] = [];
  const fetchFn: FetchLike = (url, init) => {
    const { method, headers, body, cache } = init;
    requests.push({ url, method, headers, body, cache });
    return Promise.resolve(toResponse(responses[requests.length - 1] ?? { status: 200 }));
  };
  return { fetchFn, requests };
}

interface StoredObject {
  body: string;
  etag: string;
}

/**
 * ブラウザのHTTPキャッシュ越しのR2。キャッシュを断らないGETには、キャッシュに残った古い版を返す。
 * PUTのIf-MatchはR2の今の版と比べる
 */
function cachedR2(cached: StoredObject, current: StoredObject): FetchLike {
  let latest = current;
  return (_url, init) => {
    if (init.method === "GET") {
      const served = init.cache === "no-store" ? latest : cached;
      return Promise.resolve(toResponse({ status: 200, ...served }));
    }
    if (init.headers["if-match"] !== latest.etag) {
      return Promise.resolve(toResponse({ status: 412 }));
    }
    latest = { body: init.body ?? "", etag: `${latest.etag}+` };
    return Promise.resolve(toResponse({ status: 200, etag: latest.etag }));
  };
}

/**
 * 実際のR2のS3 API。GETはJSONを圧縮して返し、ETagを弱める(W/)。
 * PUTのIf-Matchは強い比較なので、弱いETagは一致しない
 */
function compressingR2(current: StoredObject): { fetchFn: FetchLike; stored: () => string } {
  let latest = current;
  const fetchFn: FetchLike = (_url, init) => {
    if (init.method === "GET") {
      return Promise.resolve(toResponse({ status: 200, ...latest, etag: `W/${latest.etag}` }));
    }
    if (init.headers["if-match"] !== latest.etag) {
      return Promise.resolve(toResponse({ status: 412 }));
    }
    latest = { body: init.body ?? "", etag: `"${latest.body.length}"` };
    return Promise.resolve(toResponse({ status: 200, etag: latest.etag }));
  };
  return { fetchFn, stored: () => latest.body };
}

function noop(): void {
  /* empty */
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release: () => void = noop;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** GETは gate の解放まで待たせて404、PUTは即時200を返す */
function gatedFetch(gate: Promise<void>): { fetchFn: FetchLike; requests: Request[] } {
  const requests: Request[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    requests.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (init.method === "GET") {
      await gate;
    }
    const status = init.method === "GET" ? 404 : 200;
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: headersOf(),
      text: () => Promise.resolve(""),
    };
  };
  return { fetchFn, requests };
}

function fakeStorage(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    get: (key) => Promise.resolve(data.has(key) ? { [key]: data.get(key) } : {}),
    set: (items) => {
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
      return Promise.resolve();
    },
  };
}

const OBJECT_URL = "https://abc123.r2.cloudflarestorage.com/aozora/aozora-history.json";

function headersGone(): string | null {
  throw new TypeError("headers are gone");
}

/** R2は未作成で、書き込みの応答を読むと壊れているfetch。R2のエラーでない失敗を起こす */
const headersGoneOnWrite: FetchLike = (_url, init) => {
  if (init.method === "GET") {
    return Promise.resolve(toResponse({ status: 404 }));
  }
  return Promise.resolve({ ...toResponse({ status: 200 }), headers: { get: headersGone } });
};

function client(fetchFn: FetchLike): R2Client {
  return new R2Client(config, fetchFn, () => new Date(Date.UTC(2026, 6, 10)));
}

describe("syncWithR2", () => {
  it("リモートとマージした結果をローカルとR2の両方に書き戻す", async () => {
    const store = new HistoryStore(fakeStorage());
    const localTransfer = {
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    };
    await store.recordTransfer(localTransfer);
    const { fetchFn, requests } = fakeFetch([
      { status: 200, body: JSON.stringify(remoteLedger) },
      { status: 200 },
    ]);

    const merged = await syncWithR2(store, client(fetchFn));

    expect(merged).toStrictEqual({
      snapshots: remoteLedger.snapshots,
      transfers: [localTransfer],
      statements: [],
      comments: remoteLedger.comments,
      deletions: {},
      reservations: [],
    });
    // ローカルへ反映
    await expect(store.loadLedger()).resolves.toStrictEqual(merged);
    // R2へ反映
    expect(requests[1].method).toBe("PUT");
    expect(JSON.parse(requests[1].body!)).toStrictEqual(merged);
  });

  it("読んでから書くまでに他端末が書いていたら、取り直してマージし直す", async () => {
    const store = new HistoryStore(fakeStorage());
    const localTransfer = {
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    };
    const otherTransfer = { ...localTransfer, transferredAt: 6, amount: 2000 };
    await store.recordTransfer(localTransfer);
    const { fetchFn, requests } = fakeFetch([
      { status: 200, body: JSON.stringify(emptyLedger), etag: '"v1"' },
      { status: 412 },
      {
        status: 200,
        body: JSON.stringify({ ...emptyLedger, transfers: [otherTransfer] }),
        etag: '"v2"',
      },
      { status: 200 },
    ]);

    const merged = await syncWithR2(store, client(fetchFn));

    expect(merged.transfers).toStrictEqual([localTransfer, otherTransfer]);
    expect(requests.map((request) => request.method)).toStrictEqual(["GET", "PUT", "GET", "PUT"]);
    expect(requests[3].headers["if-match"]).toBe('"v2"');
    expect(JSON.parse(requests[3].body!)).toStrictEqual(merged);
  });

  it("ブラウザのキャッシュに古い版が残っていても、R2の今の版を読んで書く", async () => {
    const store = new HistoryStore(fakeStorage());
    const localTransfer = {
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    };
    const otherTransfer = { ...localTransfer, transferredAt: 6, amount: 2000 };
    await store.recordTransfer(localTransfer);
    const fetchFn = cachedR2(
      { body: JSON.stringify(emptyLedger), etag: '"v1"' },
      { body: JSON.stringify({ ...emptyLedger, transfers: [otherTransfer] }), etag: '"v2"' },
    );

    const merged = await syncWithR2(store, client(fetchFn));

    expect(merged.transfers).toStrictEqual([localTransfer, otherTransfer]);
  });

  it("R2がETagを弱めて返しても、読んだ版を条件に書ける", async () => {
    const store = new HistoryStore(fakeStorage());
    const localTransfer = {
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    };
    await store.recordTransfer(localTransfer);
    const r2 = compressingR2({ body: JSON.stringify(emptyLedger), etag: '"v1"' });

    await syncWithR2(store, client(r2.fetchFn));

    expect(JSON.parse(r2.stored())).toMatchObject({ transfers: [localTransfer] });
  });

  it("同じ版を読んでは断られることが続いたら、諦めて、読み込みが古いことを出す", async () => {
    const store = new HistoryStore(fakeStorage(), () => 777);
    await store.recordTransfer({
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    });
    const conflicted: FakeResponse[] = [
      { status: 200, body: JSON.stringify(emptyLedger), etag: '"v1"' },
      { status: 412 },
    ];
    const { fetchFn, requests } = fakeFetch([...conflicted, ...conflicted, ...conflicted]);

    await expect(syncWithR2(store, client(fetchFn))).rejects.toMatchObject({
      message: "R2への保存に失敗: 読み込みが古い版のまま",
      detail:
        `PUT ${OBJECT_URL} -> HTTP 412 on 3 attempts ` +
        '(If-Match: "v1", If-Match: "v1", If-Match: "v1"); ' +
        "the same ETag every attempt: GET is returning a stale version",
    });
    expect(requests).toHaveLength(6);
    await expect(store.syncStatus.loadLastSyncedAt()).resolves.toBeNull();
  });

  it("読むたびに版が変わっては断られることが続いたら、他の端末が書き込み続けていると出す", async () => {
    const store = new HistoryStore(fakeStorage());
    await store.recordTransfer({
      transferredAt: 5,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 1000,
    });
    const readThenRefused = (etag: string): FakeResponse[] => [
      { status: 200, body: JSON.stringify(emptyLedger), etag },
      { status: 412 },
    ];
    const { fetchFn } = fakeFetch([
      ...readThenRefused('"v1"'),
      ...readThenRefused('"v2"'),
      ...readThenRefused('"v3"'),
    ]);

    await expect(syncWithR2(store, client(fetchFn))).rejects.toMatchObject({
      message: "R2への保存に失敗: 他端末の書き込みと重なり続けた",
      detail:
        `PUT ${OBJECT_URL} -> HTTP 412 on 3 attempts ` +
        '(If-Match: "v1", If-Match: "v2", If-Match: "v3"); ' +
        "the ETag changed between attempts: another writer is updating the object",
    });
  });

  it("R2が未作成のまま断られ続けたら、詳細には未作成を条件に書いたと残す", async () => {
    const store = new HistoryStore(fakeStorage());
    const absentThenRefused: FakeResponse[] = [{ status: 404 }, { status: 412 }];
    const { fetchFn } = fakeFetch([
      ...absentThenRefused,
      ...absentThenRefused,
      ...absentThenRefused,
    ]);

    await expect(syncWithR2(store, client(fetchFn))).rejects.toMatchObject({
      detail: expect.stringContaining(
        "(If-None-Match: *, If-None-Match: *, If-None-Match: *)",
      ) as string,
    });
  });

  it("同期に失敗したら、画面に出せるよう失敗の時刻と要約、詳細を残す", async () => {
    const store = new HistoryStore(fakeStorage(), () => 777);
    const { fetchFn } = fakeFetch([
      { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" },
    ]);

    await expect(syncWithR2(store, client(fetchFn))).rejects.toThrow("APIトークンに権限がない");
    await expect(store.syncStatus.loadSyncFailure()).resolves.toStrictEqual({
      at: 777,
      summary: "R2からの取得に失敗: APIトークンに権限がない",
      detail: `GET ${OBJECT_URL} -> HTTP 403 AccessDenied`,
    });
  });

  it("R2のエラーでない失敗も、予期しないエラーとして詳細に名前と内容を残す", async () => {
    const store = new HistoryStore(fakeStorage(), () => 777);

    await expect(syncWithR2(store, client(headersGoneOnWrite))).rejects.toThrow("headers are gone");
    const failure = await store.syncStatus.loadSyncFailure();
    expect(failure?.summary).toBe("同期に失敗: 予期しないエラー");
    expect(failure?.detail).toMatch(/^TypeError: headers are gone/u);
  });

  it("同期が完了したら最終同期時刻を記録する", async () => {
    const store = new HistoryStore(fakeStorage(), () => 777);
    const { fetchFn } = fakeFetch([{ status: 404 }, { status: 200 }]);

    await syncWithR2(store, client(fetchFn));

    await expect(store.syncStatus.loadLastSyncedAt()).resolves.toBe(777);
  });

  it("アップロードに失敗したら最終同期時刻は記録しない", async () => {
    const store = new HistoryStore(fakeStorage(), () => 777);
    const { fetchFn } = fakeFetch([{ status: 404 }, { status: 500 }]);

    await expect(syncWithR2(store, client(fetchFn))).rejects.toThrow("R2への保存に失敗");
    await expect(store.syncStatus.loadLastSyncedAt()).resolves.toBeNull();
  });

  it("リモートが未作成ならローカルの内容をそのままアップロードする", async () => {
    const store = new HistoryStore(fakeStorage());
    const { fetchFn, requests } = fakeFetch([{ status: 404 }, { status: 200 }]);

    const merged = await syncWithR2(store, client(fetchFn));

    expect(merged).toStrictEqual(emptyLedger);
    expect(JSON.parse(requests[1].body!)).toStrictEqual(emptyLedger);
  });

  it("R2がすでにマージ結果と同じならPUTしない", async () => {
    const store = new HistoryStore(fakeStorage());
    await store.replaceLedger(remoteLedger);
    const { fetchFn, requests } = fakeFetch([{ status: 200, body: JSON.stringify(remoteLedger) }]);

    await syncWithR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["GET"]);
  });

  it("ローカルがすでにマージ結果と同じなら台帳を書き直さない", async () => {
    const storage = fakeStorage();
    const store = new HistoryStore(storage);
    await store.replaceLedger(remoteLedger);
    const writtenKeys: string[] = [];
    const { set } = storage;
    storage.set = (items): Promise<void> => {
      writtenKeys.push(...Object.keys(items));
      return set(items);
    };
    const { fetchFn } = fakeFetch([{ status: 200, body: JSON.stringify(remoteLedger) }]);

    await syncWithR2(store, client(fetchFn));

    // 台帳の書き込みはstorage.onChangedを鳴らし、backgroundの自動同期をもう一度走らせる
    expect(
      writtenKeys.filter((key) => (LEDGER_KEYS as readonly string[]).includes(key)),
    ).toStrictEqual([]);
  });

  it("ダウンロード待ちの間に記録された振替を消さずに同期する", async () => {
    const store = new HistoryStore(fakeStorage());
    const { promise: gate, release: releaseDownload } = deferred();
    const { fetchFn, requests } = gatedFetch(gate);

    const syncing = syncWithR2(store, client(fetchFn));
    // R2からの応答を待っている間に新しい振替が記録される
    await store.recordTransfer({
      transferredAt: 7,
      from: { id: "100", name: "お財布" },
      to: { id: "101", name: "積立" },
      amount: 500,
    });
    releaseDownload();
    const merged = await syncing;

    expect(merged.transfers).toHaveLength(1);
    await expect(store.loadTransfers()).resolves.toHaveLength(1);
    const putRequest = requests.find((request) => request.method === "PUT");
    expect(JSON.parse(putRequest!.body!).transfers).toHaveLength(1);
  });
});

describe("pushToR2", () => {
  const localTransfer = {
    transferredAt: 5,
    from: { id: "100", name: "お財布" },
    to: { id: "101", name: "積立" },
    amount: 1000,
  };

  /** 一度同期を済ませ、R2 の版 "v1" を覚えた状態の store */
  async function syncedStore(): Promise<HistoryStore> {
    const store = new HistoryStore(fakeStorage());
    const { fetchFn } = fakeFetch([{ status: 404 }, { status: 200, etag: '"v1"' }]);
    await pushToR2(store, client(fetchFn));
    return store;
  }

  it("自動同期で失敗しても、画面に出せるよう失敗を残す", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    const { fetchFn } = fakeFetch([{ status: 500 }]);

    await expect(pushToR2(store, client(fetchFn))).rejects.toThrow("R2側の障害");
    await expect(store.syncStatus.loadSyncFailure()).resolves.toMatchObject({
      summary: "R2への保存に失敗: R2側の障害",
      detail: `PUT ${OBJECT_URL} -> HTTP 500`,
    });
  });

  it("前回同期した版を知らなければ、読んでマージしてから書く", async () => {
    const store = new HistoryStore(fakeStorage());
    const { fetchFn, requests } = fakeFetch([{ status: 404 }, { status: 200, etag: '"v1"' }]);

    await pushToR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["GET", "PUT"]);
  });

  it("前回同期した版を知っていれば、読まずにその版を条件に書く", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    const { fetchFn, requests } = fakeFetch([{ status: 200, etag: '"v2"' }]);

    await pushToR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["PUT"]);
    expect(requests[0].headers["if-match"]).toBe('"v1"');
    expect(JSON.parse(requests[0].body!).transfers).toStrictEqual([localTransfer]);
  });

  it("書いた版を覚え、次はその版を条件に書く", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    await pushToR2(store, client(fakeFetch([{ status: 200, etag: '"v2"' }]).fetchFn));
    await store.recordTransfer({ ...localTransfer, transferredAt: 6 });
    const { fetchFn, requests } = fakeFetch([{ status: 200, etag: '"v3"' }]);

    await pushToR2(store, client(fetchFn));

    expect(requests[0].headers["if-match"]).toBe('"v2"');
  });

  it("前回同期したときから記録が変わっていなければ、何も送らない", async () => {
    const store = await syncedStore();
    const { fetchFn, requests } = fakeFetch([]);

    await pushToR2(store, client(fetchFn));

    expect(requests).toHaveLength(0);
  });

  it("その版の後に他端末が書いていたら、読んでマージし直す", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    const otherTransfer = { ...localTransfer, transferredAt: 6, amount: 2000 };
    const { fetchFn, requests } = fakeFetch([
      { status: 412 },
      {
        status: 200,
        body: JSON.stringify({ ...emptyLedger, transfers: [otherTransfer] }),
        etag: '"v2"',
      },
      { status: 200, etag: '"v3"' },
    ]);

    const merged = await pushToR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["PUT", "GET", "PUT"]);
    expect(merged.transfers).toStrictEqual([localTransfer, otherTransfer]);
  });

  it("予約を知らない版の拡張が覚えた版は使わず、R2にしかない予約を消さない", async () => {
    const storage = fakeStorage();
    const store = new HistoryStore(storage);
    const { target } = client(fakeFetch([]).fetchFn);
    await storage.set({ syncedVersion: { target, etag: '"v1"', digest: "古い内容" } });
    const reservation = createReservation({ ...localTransfer, memo: "" }, { id: "a", at: 1 });
    const { fetchFn, requests } = fakeFetch([
      {
        status: 200,
        body: JSON.stringify({ ...emptyLedger, reservations: [reservation] }),
        etag: '"v1"',
      },
    ]);

    await pushToR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["GET"]);
    await expect(store.reservations.load()).resolves.toStrictEqual([reservation]);
  });

  it("同期先の設定が変わったら、覚えた版を使わない", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    const { fetchFn, requests } = fakeFetch([{ status: 404 }, { status: 200 }]);

    await pushToR2(
      store,
      new R2Client({ ...config, bucket: "other" }, fetchFn, () => new Date(Date.UTC(2026, 6, 10))),
    );

    expect(requests.map((request) => request.method)).toStrictEqual(["GET", "PUT"]);
  });

  it("書いた版がわからなかったら、次は読んでから書く", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);
    await pushToR2(store, client(fakeFetch([{ status: 200 }]).fetchFn));
    await store.recordTransfer({ ...localTransfer, transferredAt: 6 });
    const { fetchFn, requests } = fakeFetch([{ status: 404 }, { status: 200 }]);

    await pushToR2(store, client(fetchFn));

    expect(requests.map((request) => request.method)).toStrictEqual(["GET", "PUT"]);
  });

  it("R2へ書かずに済んだ同期でも、読んだ版を覚える", async () => {
    const store = new HistoryStore(fakeStorage());
    await store.replaceLedger(remoteLedger);
    const unchanged = fakeFetch([
      { status: 200, body: JSON.stringify(remoteLedger), etag: '"v1"' },
    ]);
    await syncWithR2(store, client(unchanged.fetchFn));
    await store.recordTransfer(localTransfer);
    const { fetchFn, requests } = fakeFetch([{ status: 200, etag: '"v2"' }]);

    await pushToR2(store, client(fetchFn));

    expect(requests[0].headers["if-match"]).toBe('"v1"');
  });

  it("書き込みが済んだら最終同期時刻を記録する", async () => {
    const store = await syncedStore();
    await store.recordTransfer(localTransfer);

    await pushToR2(store, client(fakeFetch([{ status: 200, etag: '"v2"' }]).fetchFn));

    await expect(store.syncStatus.loadLastSyncedAt()).resolves.not.toBeNull();
  });
});
