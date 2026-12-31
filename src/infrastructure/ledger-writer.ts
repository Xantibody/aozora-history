import { LEDGER_KEY, loadLedger } from "./ledger-storage.ts";
import type { LedgerData } from "../domain/merge.ts";
import type { LedgerWrite } from "../domain/ledger-write.ts";
import type { StorageArea } from "./storage.ts";
import { applyLedgerWrite } from "../domain/ledger-write.ts";

type LedgerPart = keyof LedgerData;

/** 台帳へ書き込み、変わった記録の種類を返す。変わらなければ何も書かず、空を返す */
export type LedgerWriter = (write: LedgerWrite) => Promise<LedgerPart[]>;

const LEDGER_PARTS = Object.keys(LEDGER_KEY) as LedgerPart[];

async function writeAfter(
  previous: Promise<unknown>,
  storage: StorageArea,
  apply: (ledger: LedgerData) => LedgerData,
): Promise<LedgerPart[]> {
  // 前の書き込みが失敗していても、次の書き込みは止めない
  await Promise.allSettled([previous]);
  const before = await loadLedger(storage);
  const after = apply(before);
  // 同じ内容でも書けばstorage.onChangedが鳴り、画面の描き直しと自動同期が空振りする
  const changed = LEDGER_PARTS.filter(
    (part) =>
      before[part] !== after[part] && JSON.stringify(before[part]) !== JSON.stringify(after[part]),
  );
  if (changed.length > 0) {
    await storage.set(Object.fromEntries(changed.map((part) => [LEDGER_KEY[part], after[part]])));
  }
  return changed;
}

/**
 * storageへ直接書く。読んでから書くまでに別の書き込みが挟まらないよう、順に1つずつ行う。
 *
 * 順番待ちは作ったものごとに持つ。同じstorageに2つ作ると互いに待たないので、
 * 拡張ではbackgroundだけが作り、他の画面は `createRemoteLedgerWriter` で頼む
 */
export function createLedgerWriter(storage: StorageArea, now: () => number): LedgerWriter {
  let latest: Promise<unknown> = Promise.resolve();
  return (write) => {
    const run = writeAfter(latest, storage, (ledger) => applyLedgerWrite(ledger, write, now));
    latest = run;
    return run;
  };
}

const MESSAGE_TYPE = "writeLedger";

interface LedgerMessage {
  type: typeof MESSAGE_TYPE;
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
 * 書いた後に止まったのかは区別できないため、送り直したことを添える
 */
async function sendUntilAnswered(
  send: Send,
  write: LedgerWrite,
  attempts: number,
): Promise<unknown> {
  const message: LedgerMessage = { type: MESSAGE_TYPE, write };
  try {
    return await send(message);
  } catch (error) {
    const unanswered = String(error).includes(NO_ANSWER);
    if (!unanswered || attempts <= 1) {
      throw error;
    }
    return sendUntilAnswered(send, { ...write, resent: true }, attempts - 1);
  }
}

/** backgroundに書いてもらう */
export function createRemoteLedgerWriter(send: Send): LedgerWriter {
  return async (write) => {
    const answer = await sendUntilAnswered(send, write, MAX_SEND_ATTEMPTS);
    return answer as LedgerPart[];
  };
}

/** 他の画面から頼まれた書き込みに応える、`browser.runtime.onMessage` のハンドラ */
export function answerLedgerWrites(
  writer: LedgerWriter,
): (message: unknown) => Promise<LedgerPart[]> | undefined {
  return (message) => (isLedgerMessage(message) ? writer(message.write) : undefined);
}
