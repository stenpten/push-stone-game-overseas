import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { audit, type GameDatabase, type UserRow } from '../db.js';
import { authMiddleware, createSession, hashPassword, publicUser, revokeSession, sessionCookieOptions, SESSION_COOKIE, verifyPassword } from '../auth.js';

const MAX_USERS = 30;

const name = z.string().trim().min(2, '账号名称至少 2 个字符').max(20, '账号名称最多 20 个字符')
  .regex(/^[\p{Script=Han}A-Za-z0-9_-]+$/u, '账号名称只能包含中文、字母、数字、下划线或短横线');
const credentials = z.object({
  name: name.optional(),
  username: name.optional(),
  password: z.string().min(8, '密码至少 8 个字符').max(128, '密码最长 128 个字符'),
}).superRefine((value, context) => {
  if (!value.name && !value.username) context.addIssue({ code: z.ZodIssueCode.custom, message: '请输入账号名称', path: ['name'] });
});

function getUsername(value: { name?: string; username?: string }): string {
  return (value.name ?? value.username)!.trim();
}

export function createAuthRouter(db: GameDatabase): Router {
  const router = Router();

  router.post('/register', (req, res) => {
    const parsed = credentials.and(z.object({ inviteCode: z.string().trim().min(1, '请输入初始码') })).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    if (req.body.confirmPassword !== undefined && req.body.confirmPassword !== parsed.data.password) {
      return res.status(400).json({ error: '两次输入的密码不一致' });
    }
    const username = getUsername(parsed.data);
    const { password, inviteCode } = parsed.data;
    const configured = (db.prepare("SELECT value FROM app_config WHERE key='invite_code'").get() as { value: string }).value;
    const supplied = Buffer.from(inviteCode);
    const expected = Buffer.from(configured);
    if (supplied.length !== expected.length || !cryptoSafeEqual(supplied, expected)) return res.status(403).json({ error: '初始码无效' });

    const maxAccounts = Math.min(MAX_USERS, positiveIntegerEnv('MAX_ACCOUNTS', MAX_USERS));
    const initialBalance = positiveIntegerEnv('INITIAL_BALANCE', 1000);
    try {
      const user = db.transaction(() => {
        const count = (db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count;
        if (count >= maxAccounts) throw new Error(`账号人数已达上限（${maxAccounts} 人）`);
        const result = db.prepare('INSERT INTO users(username,password_hash,balance) VALUES (?,?,?)')
          .run(username, hashPassword(password), initialBalance);
        return db.prepare('SELECT * FROM users WHERE id=?').get(result.lastInsertRowid) as UserRow;
      })();
      const token = createSession(db, user.id);
      res.cookie(SESSION_COOKIE, token, sessionCookieOptions(req));
      audit(db, 'auth.register', { username }, undefined, user.id);
      return res.status(201).json({ user: publicUser(user), message: '注册成功。账号名称建议使用自己的中文名字，好友更容易辨认。' });
    } catch (error) {
      const message = error instanceof Error ? error.message : '注册失败';
      if (message.includes('UNIQUE')) return res.status(409).json({ error: '账号名称已存在' });
      return res.status(400).json({ error: message });
    }
  });

  router.post('/login', (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    const username = getUsername(parsed.data);
    const user = db.prepare('SELECT * FROM users WHERE username=?').get(username) as UserRow | undefined;
    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) return res.status(401).json({ error: '账号名称或密码错误' });
    const token = createSession(db, user.id);
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(req));
    audit(db, 'auth.login', {}, undefined, user.id);
    return res.json({ user: publicUser(user) });
  });

  router.get('/me', authMiddleware(db), (req, res) => res.json({ user: publicUser(req.user!) }));
  router.patch('/profile', authMiddleware(db), (req, res) => {
    const parsed = z.object({ name }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    try {
      db.prepare('UPDATE users SET username=? WHERE id=?').run(parsed.data.name, req.user!.id);
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user!.id) as UserRow;
      audit(db, 'auth.profile_renamed', { username: user.username }, undefined, user.id);
      return res.json({ user: publicUser(user) });
    } catch (error) {
      const message = error instanceof Error ? error.message : '修改名称失败';
      if (message.includes('UNIQUE')) return res.status(409).json({ error: '账号名称已存在' });
      return res.status(400).json({ error: message });
    }
  });
  router.post('/logout', authMiddleware(db), (req, res) => {
    revokeSession(db, req.sessionToken!);
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, secure: sessionCookieOptions(req).secure, sameSite: 'lax', path: '/' });
    audit(db, 'auth.logout', {}, undefined, req.user!.id);
    return res.status(204).end();
  });
  return router;
}

function positiveIntegerEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function cryptoSafeEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}
