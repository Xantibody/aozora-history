import { MUTED, el } from "./dom.ts";
import type { RenderContext, ViewTab } from "./context.ts";
import { balancePage } from "./balance-page.ts";
import { hasNoRecord } from "./empty-state.ts";
import { logSection } from "./log-tab.ts";
import { reservationPage } from "./reservation-page.ts";

const PAGES: Record<ViewTab, (ctx: RenderContext) => HTMLElement> = {
  log: logSection,
  balance: balancePage,
  reserve: reservationPage,
};

/** 選択中のページを描く。記録がまだ無ければ、どのページでも空の言葉だけを出す */
export function activeSection(ctx: RenderContext): HTMLElement {
  if (hasNoRecord(ctx)) {
    return el("p", `empty pt-4 ${MUTED}`, "まだ記録がありません");
  }
  return PAGES[ctx.state.activeTab](ctx);
}
