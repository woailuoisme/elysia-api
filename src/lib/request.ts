export interface ServerWithRequestIp {
  requestIP?: (req: Request) => { address?: string } | null;
}

/**
 * 统一解析客户端 IP：仅在显式开启 TRUST_PROXY 时才采信 x-forwarded-for 首个地址，
 * 避免伪造请求头绕过限流或污染会话 IP 记录。
 */
export function getClientIp(
  request: Request,
  server: ServerWithRequestIp | null | undefined,
  trustProxy: boolean,
): string | null {
  if (trustProxy) {
    const forwarded = request.headers.get('x-forwarded-for');
    if (forwarded) {
      const firstIp = forwarded.split(',')[0]?.trim();
      if (firstIp) {
        return firstIp;
      }
    }
  }
  return server?.requestIP?.(request)?.address ?? null;
}
