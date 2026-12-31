import { INK, INK_DECOR, accountDot, el } from "./dom.ts";
import type { AccountPair } from "../domain/reservation.ts";
import type { RenderContext } from "./context.ts";
import { icon } from "./icons.ts";

const ARROW_ICON_SIZE = 13;

function accountName(ctx: RenderContext, account: AccountPair["from"]): HTMLElement {
  const name = el("span", "inline-flex min-w-0 items-center gap-1.5");
  name.append(accountDot(ctx.colorOf(account.id)), el("span", "truncate", account.name));
  return name;
}

/** 「出金口座 → 入金口座」。矢印は読み上げられないので、言葉でも向きを伝える */
export function moveTitle(ctx: RenderContext, move: AccountPair): HTMLElement {
  const title = el("div", `flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-sm ${INK}`);
  const arrow = el("span", INK_DECOR);
  arrow.append(icon("arrow-right", ARROW_ICON_SIZE));
  title.append(
    accountName(ctx, move.from),
    arrow,
    el("span", "sr-only", "から"),
    accountName(ctx, move.to),
  );
  return title;
}
