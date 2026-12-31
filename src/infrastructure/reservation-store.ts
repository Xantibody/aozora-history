import type { Reservation, ReservationInput, ReservationState } from "../domain/reservation.ts";
import type { LedgerWriter } from "./ledger-writer.ts";
import type { StorageArea } from "./storage.ts";
import { createReservation } from "../domain/reservation.ts";
import { ledgerReaders } from "./ledger-storage.ts";
import { moveProblem } from "../domain/reservation-rules.ts";

interface ReservationStoreOptions {
  now: () => number;
  write: LedgerWriter;
}

/**
 * 移動の予約の読み書き。書き換えた操作は、書き換えた後の一覧を返す。
 * 画面で確かめ損ねても、決まりを外れた予約はここで断る
 */
export class ReservationStore {
  private readonly storage: StorageArea;

  private readonly now: () => number;

  private readonly write: LedgerWriter;

  public constructor(storage: StorageArea, { now, write }: ReservationStoreOptions) {
    this.storage = storage;
    this.now = now;
    this.write = write;
  }

  public load(): Promise<Reservation[]> {
    return ledgerReaders.reservations(this.storage);
  }

  public async add(input: ReservationInput): Promise<Reservation[]> {
    const problem = moveProblem(input);
    if (problem !== null) {
      throw new Error(problem);
    }
    const reservation = createReservation(input, { id: crypto.randomUUID(), at: this.now() });
    await this.write({ kind: "addReservation", reservation });
    return this.load();
  }

  public async mark(ids: string[], state: ReservationState): Promise<Reservation[]> {
    await this.write({ kind: "markReservations", ids, state, at: this.now() });
    return this.load();
  }
}
