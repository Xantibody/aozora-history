/**
 * R2(S3互換API)が返す失敗の読み方。HTTPの番号だけでは何を直せばよいかわからないので、
 * R2のエラー名と説明を添え、エラー名ごとに確かめる設定を示す
 */

const OPERATIONS = { GET: "R2からの取得", PUT: "R2への保存" } as const;

/** R2へのリクエストの種類 */
export type R2Method = keyof typeof OPERATIONS;

/** エラー名ごとに、利用者が確かめる設定 */
const HINTS: Record<string, string> = {
  Unauthorized: "アクセスキーIDとシークレットアクセスキーが正しいか確認してください",
  InvalidAccessKeyId: "アクセスキーIDが正しいか確認してください",
  SignatureDoesNotMatch: "シークレットアクセスキーが正しいか確認してください",
  AccessDenied:
    "APIトークンに、このバケットの「オブジェクトの読み取りと書き込み」権限があるか確認してください",
  ExpiredRequest: "端末の時計が合っているか確認してください",
  NoSuchBucket: "バケット名とアカウントIDが正しいか確認してください",
  TooManyRequests: "書き込みが短い間に重なりました。少し待ってから同期してください",
};

const SERVER_ERROR = 500;
const CODE_PATTERN = /<Code>(?<code>[^<]*)<\/Code>/u;
const MESSAGE_PATTERN = /<Message>(?<message>[^<]*)<\/Message>/u;

function hintOf(code: string | undefined, status: number): string | undefined {
  if (code !== undefined && Object.hasOwn(HINTS, code)) {
    return HINTS[code];
  }
  return status >= SERVER_ERROR ? "R2側の障害です。少し待ってから同期してください" : undefined;
}

/** R2に届かなかった。fetchは応答を返さずに失敗し、原因は理由の文字列にしか残らない */
export function r2ConnectionError(method: R2Method, cause: unknown): Error {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const lines = [
    `${OPERATIONS[method]}に失敗しました: R2に接続できませんでした (${reason})`,
    "ネットワークにつながっているか、アカウントIDが正しいか、拡張機能に *.r2.cloudflarestorage.com へのアクセスが許可されているか確認してください",
  ];
  return new Error(lines.join("\n"), { cause });
}

/** R2から読めたが、置かれているファイルが台帳の形をしていない */
export function r2LedgerError(objectKey: string, cause: unknown): Error {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const lines = [
    `${OPERATIONS.GET}に失敗しました: 置かれているファイルを台帳として読めません (${reason})`,
    `オブジェクトキー「${objectKey}」に、台帳以外のファイルが置かれていないか確認してください`,
  ];
  return new Error(lines.join("\n"), { cause });
}

/**
 * 書き込みが412で断られ続けた。bases は毎回のもとにした版。
 * 同じ版を読み続けたなら読み込みが古く、版が変わり続けたなら本当に他の端末が書いている
 */
export function r2ConflictError(bases: string[]): Error {
  const sameEveryTime = new Set(bases).size === 1;
  const lines = [
    `${OPERATIONS.PUT}に失敗しました: もとにした版がR2の今の版と違い、${bases.length}回とも断られました (HTTP 412)`,
    `もとにした版: ${bases.join(" → ")}`,
    sameEveryTime
      ? "毎回同じ版を読んでいるのに断られているので、読み込みがR2の今の版を返していません。ブラウザのキャッシュを消してから同期してください"
      : "読むたびに版が変わっているので、他の端末が書き込み続けています。少し待ってから同期してください",
  ];
  return new Error(lines.join("\n"));
}

/** R2が失敗を返した。body はR2のエラー応答(XML)。XMLでなければHTTPの番号だけを出す */
export function r2ResponseError(method: R2Method, status: number, body: string): Error {
  const code = CODE_PATTERN.exec(body)?.groups?.code;
  const message = MESSAGE_PATTERN.exec(body)?.groups?.message;
  const hint = hintOf(code, status);
  const lines = [
    `${OPERATIONS[method]}に失敗しました: HTTP ${[status, code].filter(Boolean).join(" ")}`,
    message === undefined ? undefined : `R2の説明: ${message}`,
    hint,
  ];
  return new Error(lines.filter((line) => line !== undefined).join("\n"));
}
