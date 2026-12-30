import { afterEach, describe, expect, it } from 'bun:test';
import { createApp } from '@/app';
import { generateUuidV7 } from '@/lib/crypto';
import { hashPassword } from '@/lib/password';
import { configureServices, resetServices } from '@/services';
import {
  createMemoryAuthStore,
  createMemoryMailer,
  createMemoryMediaRepo,
  createMemoryStorage,
} from './helpers/memory-repos';

// 1x1 合法 PNG 字节，通过 file-type 魔数校验
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function setupSeededApp() {
  const authStore = createMemoryAuthStore();
  const mediaRepo = createMemoryMediaRepo();
  const storage = createMemoryStorage();
  const mailer = createMemoryMailer();

  const now = new Date();
  const superAdmin = await authStore.repo.createUser({
    id: generateUuidV7(),
    email: 'super@example.com',
    passwordHash: await hashPassword('SuperPass123!'),
    name: 'Super',
    role: 'superadmin',
    status: 'active',
    emailVerifiedAt: now,
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
  });
  const admin = await authStore.repo.createUser({
    id: generateUuidV7(),
    email: 'admin@example.com',
    passwordHash: await hashPassword('AdminPass123!'),
    name: 'Admin',
    role: 'admin',
    status: 'active',
    emailVerifiedAt: now,
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
  });
  const regular = await authStore.repo.createUser({
    id: generateUuidV7(),
    email: 'user@example.com',
    passwordHash: await hashPassword('UserPass123!'),
    name: 'User',
    bio: 'initial bio',
    role: 'user',
    status: 'active',
    emailVerifiedAt: now,
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now,
  });

  configureServices({
    authRepo: authStore.repo,
    adminUsersLister: authStore.lister,
    mediaRepo,
    mailer,
    storage,
  });
  const app = createApp({
    rateLimitEnabled: false,
  });
  await app.modules;

  const login = async (email: string, password: string, adminPortal = false): Promise<string> => {
    const path = adminPortal ? '/v1/admin/auth/sign-in/email' : '/v1/auth/sign-in/email';
    const res = await app.handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { accessToken: string }).accessToken;
  };

  return { app, authStore, mediaRepo, storage, superAdmin, admin, regular, login };
}

describe('users, admin, and media features', () => {
  afterEach(() => {
    resetServices();
  });

  it('supports 3-state PATCH semantics on /v1/users/me', async () => {
    const { app, authStore, login } = await setupSeededApp();
    const token = await login('user@example.com', 'UserPass123!');

    // 仅更新 name，缺省 bio 保持原值
    const p1 = await app.handle(
      new Request('http://localhost/v1/users/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: 'Ada' }),
      }),
    );
    expect(p1.status).toBe(200);
    expect(await p1.json()).toMatchObject({ name: 'Ada', bio: 'initial bio' });

    // 显式传 bio: null 置空
    const p2 = await app.handle(
      new Request('http://localhost/v1/users/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ bio: null }),
      }),
    );
    expect(p2.status).toBe(200);
    expect(await p2.json()).toMatchObject({ name: 'Ada', bio: null });

    // 多余未知字段与纯空白姓名均被严格模式拒绝 422
    const p3 = await app.handle(
      new Request('http://localhost/v1/users/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ role: 'superadmin' }),
      }),
    );
    expect(p3.status).toBe(422);

    const blankNameRes = await app.handle(
      new Request('http://localhost/v1/users/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: '   ' }),
      }),
    );
    expect(blankNameRes.status).toBe(422);

    // 禁用用户执行 PATCH /v1/users/me 返回 404（原子 requireActive 条件）
    const meUser = await authStore.repo.findUserByEmail('user@example.com');
    if (meUser) {
      await authStore.repo.updateUser(meUser.id, { status: 'disabled' });
    }
    const disabledPatch = await app.handle(
      new Request('http://localhost/v1/users/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: 'Ghost' }),
      }),
    );
    expect(disabledPatch.status).toBe(404);
  });

  it('handles admin listing, query-builder, excel export, permission checks, and live revocation', async () => {
    const { app, admin, regular, login } = await setupSeededApp();
    const adminToken = await login('admin@example.com', 'AdminPass123!', true);
    const superToken = await login('super@example.com', 'SuperPass123!', true);

    // admin 创建用户 + 重置用户密码
    const createRes = await app.handle(
      new Request('http://localhost/v1/admin/users', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ email: 'newuser@example.com', password: 'InitPassword123!', name: 'New User' }),
      }),
    );
    expect(createRes.status).toBe(201);
    const createdUser = (await createRes.json()) as { id: string };

    const resetPwRes = await app.handle(
      new Request(`http://localhost/v1/admin/users/${createdUser.id}/password`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ newPassword: 'ResetPassword456!' }),
      }),
    );
    expect(resetPwRes.status).toBe(204);

    // admin 自身 /me 与 /refresh-token
    const adminMeRes = await app.handle(
      new Request('http://localhost/v1/admin/auth/me', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(adminMeRes.status).toBe(200);

    // 列表 + filter + sparse fields
    const listRes = await app.handle(
      new Request('http://localhost/v1/admin/users?filter[role]=user&fields[users]=id,email&page=1&pageSize=10', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<Record<string, unknown>>; meta: { total: number } };
    expect(listBody.meta.total).toBe(2);
    expect(Object.keys(listBody.items[0]!).toSorted()).toEqual(['email', 'id']);

    // include 参数必须返回 400
    const incRes = await app.handle(
      new Request('http://localhost/v1/admin/users?include=roles', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(incRes.status).toBe(400);

    // Excel 导出
    const exportRes = await app.handle(
      new Request('http://localhost/v1/admin/users/export', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect((await exportRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    // 普通 admin 无 users:delete 权限 → 403
    const forbiddenDel = await app.handle(
      new Request(`http://localhost/v1/admin/users/${regular.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(forbiddenDel.status).toBe(403);

    // 非法 UUID :id 与邮箱唯一冲突
    const badIdRes = await app.handle(
      new Request('http://localhost/v1/admin/users/not-a-uuid', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(badIdRes.status).toBe(422);

    const conflictEmailRes = await app.handle(
      new Request(`http://localhost/v1/admin/users/${regular.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ email: admin.email }),
      }),
    );
    expect(conflictEmailRes.status).toBe(409);

    // superadmin 降级 admin → 原 admin accessToken 立即失效（实时查库）
    const demoteRes = await app.handle(
      new Request(`http://localhost/v1/admin/users/${admin.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${superToken}` },
        body: JSON.stringify({ role: 'user' }),
      }),
    );
    expect(demoteRes.status).toBe(200);

    const revokedRes = await app.handle(
      new Request('http://localhost/v1/admin/users', {
        headers: { authorization: `Bearer ${adminToken}` },
      }),
    );
    expect(revokedRes.status).toBe(401);

    // superadmin 删除普通用户 → 204
    const delRes = await app.handle(
      new Request(`http://localhost/v1/admin/users/${regular.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${superToken}` },
      }),
    );
    expect(delRes.status).toBe(204);
  });

  it('validates real file MIME type with file-type and supports upload/list/delete', async () => {
    const { app, mediaRepo, storage, login } = await setupSeededApp();
    const token = await login('user@example.com', 'UserPass123!');

    // 伪装成 PNG 的文本应被 file-type 检测拒绝（422）
    const fakeForm = new FormData();
    fakeForm.append('file', new File(['not a real png'], 'fake.png', { type: 'image/png' }));
    const fakeRes = await app.handle(
      new Request('http://localhost/v1/media', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: fakeForm,
      }),
    );
    expect(fakeRes.status).toBe(422);

    // 真实 PNG 上传成功
    const okForm = new FormData();
    okForm.append('file', new File([PNG_1X1], 'pixel.png', { type: 'image/png' }));
    const uploadRes = await app.handle(
      new Request('http://localhost/v1/media', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: okForm,
      }),
    );
    expect(uploadRes.status).toBe(201);
    const created = (await uploadRes.json()) as { id: string; key: string; url: string };
    expect(storage.objects.has(created.key)).toBe(true);
    expect(created.url).toContain('signed=1');

    // 列表与详情
    const listRes = await app.handle(
      new Request('http://localhost/v1/media', {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(listRes.status).toBe(200);
    expect(((await listRes.json()) as { meta: { total: number } }).meta.total).toBe(1);

    const detailRes = await app.handle(
      new Request(`http://localhost/v1/media/${created.id}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(detailRes.status).toBe(200);

    // 删除：验证先删数据库再删对象存储，且数据库返回 false 时跳过对象删除
    const callOrder: string[] = [];
    const origDeleteDb = mediaRepo.delete.bind(mediaRepo);
    const origDeleteObj = storage.deleteObject.bind(storage);
    mediaRepo.delete = async (id) => {
      callOrder.push('db');
      return origDeleteDb(id);
    };
    storage.deleteObject = async (key) => {
      callOrder.push('storage');
      return origDeleteObj(key);
    };

    const delRes = await app.handle(
      new Request(`http://localhost/v1/media/${created.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(delRes.status).toBe(204);
    expect(callOrder).toEqual(['db', 'storage']);
    expect(storage.objects.has(created.key)).toBe(false);

    callOrder.length = 0;
    const missingDel = await app.handle(
      new Request(`http://localhost/v1/media/${created.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(missingDel.status).toBe(404);
    expect(callOrder).toEqual([]);

    // 预签名 PUT 直传（合法匹配 vs 扩展名/MIME 不匹配 vs 非法目录）
    const badMimePresign = await app.handle(
      new Request('http://localhost/v1/media/presigned-urls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ filename: 'avatar.png', contentType: 'image/jpeg' }),
      }),
    );
    expect(badMimePresign.status).toBe(422);

    const badFolderPresign = await app.handle(
      new Request('http://localhost/v1/media/presigned-urls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ filename: 'avatar.png', contentType: 'image/png', folder: '../etc' }),
      }),
    );
    expect(badFolderPresign.status).toBe(422);

    const okPresign = await app.handle(
      new Request('http://localhost/v1/media/presigned-urls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ filename: 'avatar.avif', contentType: 'image/avif', folder: 'avatars' }),
      }),
    );
    expect(okPresign.status).toBe(200);
    expect(await okPresign.json()).toMatchObject({
      method: 'PUT',
      headers: { 'content-type': 'image/avif' },
    });
  });
});
