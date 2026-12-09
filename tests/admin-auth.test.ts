import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashPassword } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/auth.js';

process.env.ADMIN_USERNAME ??= 'admin';
process.env.ADMIN_PASSWORD_HASH ??= hashPassword('admin123');
const { adminTokenHash, createAdminToken, publicAdminUsers, validateAdminCredentials } =
  await import('../cloud-deploy-release-v32-admin/cloud-functions/_shared/admin.js');

describe('管理员只读认证辅助函数', () => {
  it('仅接受指定管理员凭据并使用固定时序比较', () => {
    assert.equal(validateAdminCredentials({ username: 'admin', password: 'admin123' }), true);
    assert.equal(validateAdminCredentials({ username: 'admin', password: 'admin124' }), false);
    assert.equal(validateAdminCredentials({ username: '普通用户', password: 'admin123' }), false);
    assert.equal(validateAdminCredentials({ username: 'admin', password: 'admin123', extra: 'ignored' }), true);
  });

  it('生成高熵令牌且哈希稳定', () => {
    const token = createAdminToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(adminTokenHash(token), adminTokenHash(token));
    assert.notEqual(adminTokenHash(token), token);
  });

  it('管理员用户投影只返回白名单字段', () => {
    const users = publicAdminUsers([{ id: 1, username: 'a', created_at: '2025-01-01', password_hash: 'secret', password_plain: 'hunter2', inviteCode: 'nope', balance: 100 }]);
    assert.deepEqual(users, [{ id: '1', username: 'a', password: 'hunter2', createdAt: '2025-01-01' }]);
  });

  it('管理员用户投影在缺少明文密码时返回 null 且不泄漏哈希', () => {
    const [user] = publicAdminUsers([{ id: 2, username: 'b', created_at: '2025-02-02', password_hash: 'secret' }]);
    assert.equal(user.password, null);
    assert.equal(user.id, '2');
    assert.equal('password_hash' in user, false);
    assert.deepEqual(Object.keys(user).sort(), ['createdAt', 'id', 'password', 'username']);
  });
});
