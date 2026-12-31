import type { Reservation, ReservationInput, ReservationState } from "../domain/reservation.ts";
import { changeState, createReservation, mergeReservations } from "../domain/reservation.ts";
import type { StorageArea } from "./storage.ts";
import { moveProblem } from "../domain/reservation-rules.ts";

/** 移動の予約。端末間で同期するためLEDGER_KEYSに含める */
export const RESERVATIONS_KEY = "transferReservations";

type Change = (reservations: Reservation[]) => Reservation[];

/**
 * 移動の予約の読み書き。書き換えた操作は、書き換えた後の一覧を返す。
 * 画面で確かめ損ねても、決まりを外れた予約はここで断る
 */
export class ReservationStore {
  private readonly storage: StorageArea;

  private readonly now: () => number;

  /** 最後に始めた書き換え。次の書き換えはこれが終わるのを待つ */
  private latest: Promise<unknown> = Promise.resolve();

  public constructor(storage: StorageArea, now: () => number) {
    this.storage = storage;
    this.now = now;
  }

  public async load(): Promise<Reservation[]> {
    const items = await this.storage.get(RESERVATIONS_KEY);
    return (items[RESERVATIONS_KEY] as Reservation[] | undefined) ?? [];
  }

  public add(input: ReservationInput): Promise<Reservation[]> {
    const problem = moveProblem(input);
    if (problem !== null) {
      return Promise.reject(new Error(problem));
    }
    const added = createReservation(input, { id: crypto.randomUUID(), at: this.now() });
    return this.update((reservations) => [...reservations, added]);
  }

  public mark(ids: string[], state: ReservationState): Promise<Reservation[]> {
    return this.update((reservations) => changeState(reservations, ids, { state, at: this.now() }));
  }

  /**
   * 書き戻す台帳に載ってきた予約を、いまある予約と合わせて書く。
   * 台帳を読んでから書き戻すまでに済みにした予約を、未実行に戻さない
   */
  public merge(incoming: Reservation[]): Promise<Reservation[]> {
    return this.update((reservations) => mergeReservations(reservations, incoming));
  }

  /** 読んで書くまでの間に別の操作が挟まると、先に書いた方が消える。順に1つずつ行う */
  private update(change: Change): Promise<Reservation[]> {
    const run = this.updateAfter(this.latest, change);
    this.latest = run;
    return run;
  }

  private async updateAfter(previous: Promise<unknown>, change: Change): Promise<Reservation[]> {
    // 前の書き換えが失敗していても、次の書き換えは止めない
    await Promise.allSettled([previous]);
    const reservations = change(await this.load());
    await this.storage.set({ [RESERVATIONS_KEY]: reservations });
    return reservations;
  }
}
