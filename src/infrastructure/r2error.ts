/**
 * R2(S3互換API)との同期の失敗。画面に出す要約と、原因を調べるための詳細に分ける。
 * 要約は「どこで失敗し、なぜできなかったか」だけ。詳細はリクエストとR2の答えを
 * そのまま並べた英語の1行で、読めばどこを直すかがわかるようにする
 */
export class R2Error extends Error {
  public readonly detail: string;

  public constructor(summary: string, detail: string, options?: ErrorOptions) {
    super(summary, options);
    this.name = "R2Error";
    this.detail = detail;
  }
}

const OPERATIONS = { GET: "R2からの取得", PUT: "R2への保存" } as const;

/** R2へのリクエストの種類 */
export type R2Method = keyof typeof OPERATIONS;

/** R2のエラー名ごとの、利用者向けの理由 */
const REASONS: Record<string, string> = {
  Unauthorized: "アクセスキーが無効",
  InvalidAccessKeyId: "アクセスキーIDが無効",
  SignatureDoesNotMatch: "シークレットアクセスキーが違う",
  AccessDenied: "APIトークンに権限がない",
  ExpiredRequest: "端末の時計がずれている",
  NoSuchBucket: "バケットが見つからない",
  TooManyRequests: "リクエストが多すぎる",
};

const SERVER_ERROR = 500;
/** エラー名のない応答の本文を詳細に残す長さ。HTMLのエラーページで詳細を埋めない */
const BODY_EXCERPT = 200;
const CODE_PATTERN = /<Code>(?<code>[^<]*)<\/Code>/u;
const MESSAGE_PATTERN = /<Message>(?<message>[^<]*)<\/Message>/u;

function failed(method: R2Method, reason: string): string {
  return `${OPERATIONS[method]}に失敗: ${reason}`;
}

/** 詳細に残す例外。Firefoxのfetchは理由を名前と文言にしか残さない */
export function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
}

function reasonOf(code: string | undefined, status: number): string {
  if (code !== undefined && Object.hasOwn(REASONS, code)) {
    return REASONS[code];
  }
  return status >= SERVER_ERROR ? "R2側の障害" : `HTTP ${status}`;
}

/** R2に届かなかった。fetchが応答を返さずに失敗した */
export function r2ConnectionError(method: R2Method, url: string, cause: unknown): R2Error {
  return new R2Error(
    failed(method, "R2に接続できない"),
    `${method} ${url} -> no response (${describeCause(cause)})`,
    { cause },
  );
}

/** R2から読めたが、置かれているファイルが台帳の形をしていない */
export function r2LedgerError(url: string, cause: unknown): R2Error {
  return new R2Error(
    failed("GET", "台帳として読めない"),
    `GET ${url} -> HTTP 200, not a ledger (${describeCause(cause)})`,
    { cause },
  );
}

/**
 * 書き込みが412で断られ続けた。preconditions は毎回の書き込みの条件。
 * 同じ版を読み続けたなら読み込みが古く、版が変わり続けたなら本当に他の端末が書いている
 */
export function r2ConflictError(url: string, preconditions: string[]): R2Error {
  const sameEveryTime = new Set(preconditions).size === 1;
  const attempts = `PUT ${url} -> HTTP 412 on ${preconditions.length} attempts (${preconditions.join(", ")})`;
  return sameEveryTime
    ? new R2Error(
        failed("PUT", "読み込みが古い版のまま"),
        `${attempts}; the same ETag every attempt: GET is returning a stale version`,
      )
    : new R2Error(
        failed("PUT", "他端末の書き込みと重なり続けた"),
        `${attempts}; the ETag changed between attempts: another writer is updating the object`,
      );
}

/** R2が失敗を返した。body はR2のエラー応答(XML)。XMLでなければ本文の頭を詳細に残す */
export function r2ResponseError(
  method: R2Method,
  url: string,
  response: { status: number; body: string },
): R2Error {
  const { status, body } = response;
  const code = CODE_PATTERN.exec(body)?.groups?.code;
  const message = MESSAGE_PATTERN.exec(body)?.groups?.message;
  const answer = [`HTTP ${status}`, code].filter(Boolean).join(" ");
  let detail = `${method} ${url} -> ${answer}`;
  if (message !== undefined) {
    detail += `: ${message}`;
  } else if (code === undefined && body !== "") {
    detail += `; body: ${body.slice(0, BODY_EXCERPT)}`;
  }
  return new R2Error(failed(method, reasonOf(code, status)), detail);
}
