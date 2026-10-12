import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createDatabase, getInviteCodeInfo } from '../src/db.js';
import { createSession, findSessionUser, hashPassword, tokenHash, verifyPassword } from '../src/auth.js';

const directories: string[] = [];
afterEach(() => {
  delete process.env.INVITE_CODE;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('本机 SQLite、邀请码和会话安全', () => {
  it('首次生成邀请码并在后续重启保持一致', () => {
    const directory = mkdtempSync(join(tmpdir(), 'push-stone-'));
    directories.push(directory);
    const path = join(directory, 'game.sqlite');
    const first = createDatabase(path);
    const firstInfo = getInviteCodeInfo(first);
    assert.equal(firstInfo.generated, true);
    assert.match(firstInfo.code, /^PS-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    first.close();

    const second = createDatabase(path);
    const secondInfo = getInviteCodeInfo(second);
    assert.equal(secondInfo.generated, false);
    assert.equal(secondInfo.source, 'database');
    assert.equal(secondInfo.code, firstInfo.code);
    second.close();
  });

  it('环境变量邀请码会写入数据库而不是前端资源', () => {
    process.env.INVITE_CODE = 'ONLY-FRIENDS';
    const db = createDatabase(':memory:');
    assert.deepEqual(getInviteCodeInfo(db), { code: 'ONLY-FRIENDS', generated: false, source: 'environment' });
    const source = readFileSync(new URL('../frontend/src/services/api.ts', import.meta.url), 'utf8');
    assert.equal(source.includes('ONLY-FRIENDS'), false);
    db.close();
  });

  it('密码使用带随机盐 scrypt 哈希且不存明文', () => {
    const first = hashPassword('a-safe-password');
    const second = hashPassword('a-safe-password');
    assert.notEqual(first, second);
    assert.equal(first.includes('a-safe-password'), false);
    assert.equal(verifyPassword('a-safe-password', first), true);
    assert.equal(verifyPassword('wrong-password', first), false);
  });

  it('数据库只保存会话令牌摘要', () => {
    const db = createDatabase(':memory:');
    db.prepare('INSERT INTO users(username,password_hash,balance) VALUES (?,?,?)').run('张三', hashPassword('abcdefgh'), 1000);
    const token = createSession(db, 1);
    const stored = db.prepare('SELECT token_hash FROM sessions').get() as { token_hash: string };
    assert.equal(stored.token_hash, tokenHash(token));
    assert.notEqual(stored.token_hash, token);
    assert.equal(findSessionUser(db, token)?.username, '张三');
    db.close();
  });
});
