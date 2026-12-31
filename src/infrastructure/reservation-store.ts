import type { Reservation, ReservationInput, ReservationState } from "../domain/reservation.ts";
import { changeState, createReservation } from "../domain/reservation.ts";
import type { StorageArea } from "./storage.ts";

/** 移動の予約。端末間で同期するためLEDGER_KEYSに含める */
export const RESERVATIONS_KEY = "transferReservations";

/** 移動の予約の読み書き。書き換えた操作は、書き換えた後の一覧を返す */
export class ReservationStore {
  private readonly storage: StorageArea;

  private readonly now: () => number;

  public constructor(storage: StorageArea, now: () => number) {
    this.storage = storage;
    this.now = now;
  }

  public async load(): Promise<Reservation[]> {
    const items = await this.storage.get(RESERVATIONS_KEY);
    return (items[RESERVATIONS_KEY] as Reservation[] | undefined) ?? [];
  }

  public async add(input: ReservationInput): Promise<Reservation[]> {
    const added = createReservation(input, { id: crypto.randomUUID(), at: this.now() });
    return this.save([...(await this.load()), added]);
  }

  public async mark(ids: string[], state: ReservationState): Promise<Reservation[]> {
    return this.save(changeState(await this.load(), ids, { state, at: this.now() }));
  }

  private async save(reservations: Reservation[]): Promise<Reservation[]> {
    await this.storage.set({ [RESERVATIONS_KEY]: reservations });
    return reservations;
  }
}
