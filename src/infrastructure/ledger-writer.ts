import { LEDGER_KEY, loadLedger } from "./ledger-storage.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { LedgerWrite } from "../domain/ledger-write.ts";
import type { StorageArea } from "./storage.ts";
import { applyLedgerWrite } from "../domain/ledger-write.ts";

type LedgerPart = keyof LedgerData;

/**
 * 台帳へ書き込み、変わった記録の種類を返す。変わらなければ台帳には書かず、空を返す。
 * requestIdは他の画面からの頼みに付く番号。同じ番号の書き込みは1度しか反映しない
 */
export type LedgerWriter = (write: LedgerWrite, requestId?: string) => Promise<LedgerPart[]>;

const LEDGER_PARTS = Object.keys(LEDGER_KEY) as LedgerPart[];

/** もう反映した頼みと、その答え。台帳ではないので同期しない */
const ANSWERED_KEY = "answeredLedgerWrites";

/** 覚えておく頼みの数。送り直しはすぐに届くので、直近のものだけでよい */
const MAX_ANSWERED = 100;

interface Answered {
  id: string;
  changed: LedgerPart[];
}

async function loadAnswered(storage: StorageArea): Promise<Answered[]> {
  const items = await storage.get(ANSWERED_KEY);
  return (items[ANSWERED_KEY] as Answered[] | undefined) ?? [];
}

async function writeOnce(
  storage: StorageArea,
  apply: (ledger: LedgerData) => LedgerData,
  extra: (changed: LedgerPart[]) => Record<string, unknown>,
): Promise<LedgerPart[]> {
  const before = await loadLedger(storage);
  const after = apply(before);
  // 同じ内容でも書けばstorage.onChangedが鳴り、画面の描き直しと自動同期が空振りする
  const changed = LEDGER_PARTS.filter(
    (part) =>
      before[part] !== after[part] && JSON.stringify(before[part]) !== JSON.stringify(after[part]),
  );
  const parts = Object.fromEntries(changed.map((part) => [LEDGER_KEY[part], after[part]]));
  const items = { ...parts, ...extra(changed) };
  if (Object.keys(items).length > 0) {
    await storage.set(items);
  }
  return changed;
}

/**
 * 他の画面からの頼みを反映する。答える前にbackgroundが止まると、頼んだ側は同じ番号で
 * 送り直してくる。もう反映したかを確実に見分けられるよう、番号は台帳と同時に書く。
 * 内容や時刻では見分けられない(間に別の変更が入ることも、端末の時計がずれていることもある)
 */
async function writeRequested(
  storage: StorageArea,
  apply: (ledger: LedgerData) => LedgerData,
  id: string,
): Promise<LedgerPart[]> {
  const answered = await loadAnswered(storage);
  const earlier = answered.find((each) => each.id === id);
  if (earlier !== undefined) {
    return earlier.changed;
  }
  return writeOnce(storage, apply, (changed) => ({
    [ANSWERED_KEY]: [...answered, { id, changed }].slice(-MAX_ANSWERED),
  }));
}

/**
 * storageへ直接書く。読んでから書くまでに別の書き込みが挟まらないよう、順に1つずつ行う。
 *
 * 順番待ちは作ったものごとに持つ。同じstorageに2つ作ると互いに待たないので、
 * 拡張ではbackgroundだけが作り、他の画面は `createRemoteLedgerWriter` で頼む
 */
export function createLedgerWriter(storage: StorageArea, now: () => number): LedgerWriter {
  let latest: Promise<unknown> = Promise.resolve();
  const writeAfter = async (
    previous: Promise<unknown>,
    write: LedgerWrite,
    requestId?: string,
  ): Promise<LedgerPart[]> => {
    // 前の書き込みが失敗していても、次の書き込みは止めない
    await Promise.allSettled([previous]);
    const apply = (ledger: LedgerData): LedgerData => applyLedgerWrite(ledger, write, now);
    return requestId === undefined
      ? writeOnce(storage, apply, () => ({}))
      : writeRequested(storage, apply, requestId);
  };
  return (write, requestId) => {
    const run = writeAfter(latest, write, requestId);
    latest = run;
    return run;
  };
}

const MESSAGE_TYPE = "writeLedger";

interface LedgerMessage {
  type: typeof MESSAGE_TYPE;
  id: string;
  write: LedgerWrite;
}

function isLedgerMessage(message: unknown): message is LedgerMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === MESSAGE_TYPE
  );
}

/** 書き込みを頼む `browser.runtime.sendMessage` */
type Send = (message: unknown) => Promise<unknown>;

/** backgroundから答えが返らなかったときに、Firefoxが返す文言 */
const NO_ANSWER = "Receiving end does not exist";

/** 答えが返らないときに諦めるまでの試行回数 */
const MAX_SEND_ATTEMPTS = 3;

/**
 * 答えが返るまで送り直す。backgroundは使われないと止まり、止まる瞬間に送ると
 * 答えが返らない。放っておくと、成立した振替の記録を落とす。
 * 書いた後に止まったのかは区別できないため、同じ番号のまま送って受け手に任せる
 */
async function sendUntilAnswered(
  send: Send,
  message: LedgerMessage,
  attempts: number,
): Promise<unknown> {
  try {
    return await send(message);
  } catch (error) {
    const unanswered = String(error).includes(NO_ANSWER);
    if (!unanswered || attempts <= 1) {
      throw error;
    }
    return sendUntilAnswered(send, message, attempts - 1);
  }
}

/** backgroundに書いてもらう */
export function createRemoteLedgerWriter(send: Send): LedgerWriter {
  return async (write) => {
    const message: LedgerMessage = { type: MESSAGE_TYPE, id: crypto.randomUUID(), write };
    const answer = await sendUntilAnswered(send, message, MAX_SEND_ATTEMPTS);
    return answer as LedgerPart[];
  };
}

/** 他の画面から頼まれた書き込みに応える、`browser.runtime.onMessage` のハンドラ */
export function answerLedgerWrites(
  writer: LedgerWriter,
): (message: unknown) => Promise<LedgerPart[]> | undefined {
  return (message) => (isLedgerMessage(message) ? writer(message.write, message.id) : undefined);
}
