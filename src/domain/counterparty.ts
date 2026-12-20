import { accountStatements, dayStart, valueDateOf } from "./statement.ts";
import type { BalanceChange } from "./ledger.ts";
import type { StatementEntry } from "./statement.ts";

/**
 * 明細がその増減の区間に入るか。明細は起算日(日単位)しか持たないため、
 * 区間の始まりはその日の0時まで広げて見る。スナップショットを取った時刻と
 * 銀行が起算する日は必ずしも同じ日にならない(深夜の入金など)
 */
function withinChange(statement: StatementEntry, change: BalanceChange): boolean {
  const at = dayStart(statement.valueDate);
  const from = dayStart(valueDateOf(change.fromTakenAt));
  return at !== null && from !== null && at >= from && at <= change.toTakenAt;
}

/**
 * 口座の外との入出金の相手。つかいわけ口座ごとの明細を取り込めていれば、
 * 自動引落の引落先などが摘要で分かる。金額と期間で1件に絞れたときだけ摘要を返し、
 * 絞れなければ返さない
 */
export function counterparty(
  statements: StatementEntry[],
  change: BalanceChange,
): string | undefined {
  const matched = accountStatements(statements, change.accountId).filter(
    (statement) => statement.amount === change.externalDelta && withinChange(statement, change),
  );
  return matched.length === 1 && matched[0].remark !== "" ? matched[0].remark : undefined;
}
