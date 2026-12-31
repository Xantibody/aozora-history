import { BTN_SECONDARY, INK_SOFT, el } from "./dom.ts";
import type { AccountPair } from "../domain/reservation.ts";
import type { RenderContext } from "./context.ts";
import { moveTitle } from "./move-title.ts";
import { usedPairs } from "../domain/reservation.ts";

const LABEL = "前に使った口座";

function pairButton(ctx: RenderContext, pair: AccountPair): HTMLElement {
  const button = el("button", `pick-pair ${BTN_SECONDARY} min-h-11 max-w-full`);
  // 書く欄の中に置くので、既定のままだと押しただけで予約してしまう
  button.setAttribute("type", "button");
  button.append(moveTitle(ctx, pair));
  button.addEventListener("click", () => {
    Object.assign(ctx.state.reservationDraft, { fromId: pair.from.id, toId: pair.to.id });
    ctx.draw();
  });
  return button;
}

/** 前に予約した口座の組。動かす口座はだいたい決まっているので、1回押せば両方が決まるようにする */
export function reservationPairs(
  ctx: RenderContext,
  accounts: AccountPair["from"][],
): HTMLElement[] {
  const pairs = usedPairs(ctx.data.reservations, accounts);
  if (pairs.length === 0) {
    return [];
  }
  const buttons = el("div", "flex flex-wrap gap-2");
  buttons.append(...pairs.map((pair) => pairButton(ctx, pair)));
  const group = el("div", `reservation-pairs mb-3 flex flex-col gap-1 text-[12.5px] ${INK_SOFT}`);
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", LABEL);
  group.append(el("span", undefined, LABEL), buttons);
  return [group];
}
