import { ElysiaStatus } from 'elysia';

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

/**
 * 严格按 RFC 6750 仅从 Authorization: Bearer <token> 请求头提取令牌（大小写不敏感、要求空白分隔），
 * 不接受 URL query (?access_token=) 传递凭证，避免凭证泄露到访问日志。
 */
export function extractBearerToken(headerValue: string | null): string | undefined {
  if (!headerValue) {
    return undefined;
  }
  const match = /^Bearer[ \t]+([A-Za-z0-9\-._~+/]+=*)$/i.exec(headerValue.trim());
  return match?.[1] || undefined;
}

/** 统一从 ElysiaStatus / Response / set.status 解析最终 HTTP 状态码 */
export function resolveResponseStatus(responseValue: unknown, setStatus: unknown): number {
  if (responseValue instanceof ElysiaStatus) {
    return typeof responseValue.status === 'number' ? responseValue.status : 200;
  }
  if (responseValue instanceof Response) {
    return responseValue.status;
  }
  return typeof setStatus === 'number' ? setStatus : 200;
}
