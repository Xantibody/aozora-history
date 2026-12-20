import type { LogEntry } from "../domain/log.ts";

/** 外部入出金の行に出す相手。口座別明細から分からなければ「外部」とだけ出す */
export function counterpartyName(entry: Extract<LogEntry, { kind: "external" }>): string {
  return entry.counterparty ?? "外部";
}
