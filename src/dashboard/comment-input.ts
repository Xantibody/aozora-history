import type { Comments } from "../domain/comments.ts";
import type { RenderContext } from "./context.ts";
import { commentSuggestions } from "../domain/comments.ts";
import { el } from "./dom.ts";

export const SUGGESTIONS_ID = "comment-suggestions";

export function suggestionList(comments: Comments): HTMLElement {
  const list = el("datalist");
  list.id = SUGGESTIONS_ID;
  for (const text of commentSuggestions(comments)) {
    const option = document.createElement("option");
    option.value = text;
    list.append(option);
  }
  return list;
}

/** key に書き込むメモの入力欄。value は今出しているメモ */
export function commentInput(ctx: RenderContext, key: string, value: string): HTMLInputElement {
  const input = document.createElement("input");
  input.className =
    "comment w-full min-w-0 rounded-[9px] bg-transparent px-2 py-1 text-[12.5px] ring-1 " +
    "ring-[#dfe4ea] focus:ring-2 focus:ring-sky-500 focus:outline-none dark:ring-[#243040]";
  input.placeholder = "メモ";
  input.setAttribute("list", SUGGESTIONS_ID);
  input.value = value;
  input.addEventListener("change", () => {
    ctx.handlers.onCommentChange(key, input.value);
  });
  return input;
}
