import type { ActionContext } from './types.ts'

/** A single native effect and its dependent rows must share the approval guard. */
export function commitEffect(ctx: ActionContext, statements: D1PreparedStatement[]) {
  if (!statements.length) throw new Error('Missing native effect')
  return ctx.approvalBatch
    ? ctx.approvalBatch(statements[0]!, statements.slice(1))
    : ctx.db.batch(statements)
}

/** Keep the person path and bind the original ToolContext for MCP writes. */
export function guardedWrite(ctx: ActionContext, sql: string, ...values: unknown[]) {
  return ctx.bearerWrite ? ctx.bearerWrite(sql + ' AND', ...values) : ctx.db.prepare(sql).bind(...values)
}
