interface PgErrorLike {
  errno?: unknown;
  constraint?: unknown;
  cause?: unknown;
}

/** 检测 PostgreSQL 唯一约束冲突（Bun.SQL SQLSTATE errno=23505），可选匹配具体约束名，兼容 Drizzle 将原生错误包裹在 cause 中的场景 */
export function isPgUniqueViolation(error: unknown, constraint?: string): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as PgErrorLike;
  const nested = candidate.cause && typeof candidate.cause === 'object' ? (candidate.cause as PgErrorLike) : undefined;
  const target = candidate.errno === '23505' ? candidate : nested?.errno === '23505' ? nested : undefined;
  if (!target) {
    return false;
  }
  return constraint === undefined || target.constraint === constraint;
}
