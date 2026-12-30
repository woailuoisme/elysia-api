/** 检测 PostgreSQL 唯一约束冲突（23505），可选匹配具体约束名，兼容 Drizzle 将原生错误包裹在 cause 中的场景 */
export function isPgUniqueViolation(error: unknown, constraint?: string): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as { code?: unknown; constraint?: unknown; cause?: unknown };
  const nested =
    candidate.cause && typeof candidate.cause === 'object'
      ? (candidate.cause as { code?: unknown; constraint?: unknown })
      : undefined;
  const target = candidate.code === '23505' ? candidate : nested?.code === '23505' ? nested : undefined;
  if (!target) {
    return false;
  }
  return constraint === undefined || target.constraint === constraint;
}
