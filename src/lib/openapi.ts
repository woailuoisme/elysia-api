export const OPENAPI_TAG_GROUPS = [
  { name: '客户端', tags: ['认证', '用户'] },
  { name: '管理端', tags: ['管理认证', '用户管理'] },
] as const;

export const OPENAPI_TAGS = [
  { name: '认证', description: '客户端注册、登录、令牌轮换、多设备会话与账号安全。' },
  { name: '用户', description: '当前登录用户的个人资料查询与局部更新。' },
  { name: '管理认证', description: '管理端登录、令牌轮换、当前管理员信息、改密与登出。' },
  { name: '用户管理', description: '管理员对用户账号的分页检索、Excel 导出、维护与密码重置。' },
] as const;

export const DEFAULT_RESPONSE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  '200': '请求成功',
  '201': '创建成功',
  '204': '操作成功，无返回内容',
};

export interface OpenApiParameterDoc {
  name: string;
  in: 'query' | 'path' | 'header' | 'cookie';
  required?: boolean;
  description: string;
  schema?: Record<string, unknown>;
}
