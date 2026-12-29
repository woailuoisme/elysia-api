/** 检测 PostgreSQL 唯一约束冲突（23505），兼容 Drizzle 将原生错误包裹在 cause 中的场景 */
export function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const candidate = error as { code?: unknown; cause?: unknown };
  if (candidate.code === '23505') {
    return true;
  }
  if (candidate.cause && typeof candidate.cause === 'object') {
    return (candidate.cause as { code?: unknown }).code === '23505';
  }
  return false;
}
