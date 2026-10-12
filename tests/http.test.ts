import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createDatabase } from '../src/db.js';
import { createApp } from '../src/server.js';

const resources: Array<() => void> = [];
afterEach(() => {
  delete process.env.INVITE_CODE;
  delete process.env.MAX_ACCOUNTS;
  for (const close of resources.splice(0)) close();
});

async function start() {
  process.env.INVITE_CODE = 'FRIENDS-ONLY';
  const db = createDatabase(':memory:');
  const service = createApp({ db });
  await new Promise<void>((resolve) => service.httpServer.listen(0, '127.0.0.1', resolve));
  const address = service.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('服务监听失败');
  resources.push(() => { service.close(); service.httpServer.close(); });
  return { base: `http://127.0.0.1:${address.port}`, db };
}

describe('认证 HTTP API', () => {
  it('注册校验初始码、返回 HttpOnly Cookie 且不暴露密码', async () => {
    const { base, db } = await start();
    const denied = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'WRONG' }) });
    assert.equal(denied.status, 403);
    const response = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    assert.equal(response.status, 201);
    assert.match(response.headers.get('set-cookie') ?? '', /push_stone_session=/);
    assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly/);
    const body = await response.json() as { user: { name: string } };
    assert.equal(body.user.name, '张三');
    assert.equal(JSON.stringify(body).includes('abcdefgh'), false);
    const stored = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    assert.equal(stored.password_hash.includes('abcdefgh'), false);
  });

  it('最多账号限制在事务内执行', async () => {
    process.env.MAX_ACCOUNTS = '1';
    const { base } = await start();
    const register = (name: string) => fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    assert.equal((await register('张三')).status, 201);
    const second = await register('李四');
    assert.equal(second.status, 400);
    assert.deepEqual(await second.json(), { error: '账号人数已达上限（1 人）' });
  });

  it('登录用户可修改唯一账号名称', async () => {
    const { base } = await start();
    const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    const cookie = registered.headers.get('set-cookie')!.split(';')[0]!;
    const renamed = await fetch(`${base}/api/auth/profile`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三新名' }) });
    assert.equal(renamed.status, 200);
    assert.deepEqual(await renamed.json(), { user: { id: '1', name: '张三新名', beans: 1000 } });
    assert.deepEqual(await (await fetch(`${base}/api/auth/me`, { headers: { cookie } })).json(), { user: { id: '1', name: '张三新名', beans: 1000 } });
  });

  it('登录、当前用户和注销完整可用', async () => {
    const { base } = await start();
    await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh', inviteCode: 'FRIENDS-ONLY' }) });
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '张三', password: 'abcdefgh' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
    assert.deepEqual(await me.json(), { user: { id: '1', name: '张三', beans: 1000 } });
    const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(logout.status, 204);
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { cookie } })).status, 401);
  });
});
