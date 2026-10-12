import 'dotenv/config';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { Server } from 'socket.io';
import { authMiddleware } from './auth.js';
import { createDatabase, getDatabasePath, getInviteCodeInfo, type GameDatabase } from './db.js';
import { createAuthRouter } from './routes/auth.js';
import { GameEngine } from './game/engine.js';
import { toClientState } from './game/view.js';
import { configureSocket } from './socket/index.js';

export function createApp(options: { db?: GameDatabase } = {}) {
  const app = express();
  const httpServer = createServer(app);
  const db = options.db ?? createDatabase();
  const engine = new GameEngine(db);
  const configuredOrigins = process.env.CORS_ORIGIN?.split(',').map((value) => value.trim()).filter(Boolean);
  const origin = configuredOrigins?.length ? configuredOrigins : true;

  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' }, contentSecurityPolicy: false }));
  app.use(cors({ origin, credentials: true }));
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/auth', rateLimit({ windowMs: 15 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), createAuthRouter(db));
  app.get('/api/health', (_req, res) => res.json({ ok: true, storage: 'local-sqlite' }));
  app.get('/api/game/state', authMiddleware(db), (req, res) => {
    res.json(toClientState(engine.publicState(req.user!.id), req.user!.id, db));
  });

  const publicDir = resolve(process.env.FRONTEND_DIST ?? './frontend/build-landscape-v3');
  app.use(express.static(publicDir, {
    index: false,
    maxAge: '7d',
    immutable: true,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || !existsSync(resolve(publicDir, 'index.html'))) return next();
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(resolve(publicDir, 'index.html'));
  });
  app.use((_req, res) => res.status(404).json({ error: '接口或静态页面不存在' }));

  const io = new Server(httpServer, { cors: { origin, credentials: true }, transports: ['websocket', 'polling'] });
  const stopSocketTimer = configureSocket(io, db, engine);
  return { app, httpServer, io, db, engine, close: () => { stopSocketTimer(); io.close(); db.close(); } };
}

function main(): void {
  const service = createApp();
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '0.0.0.0';
  service.httpServer.listen(port, host, () => {
    console.log(`推大十服务已启动：http://${host}:${port}`);
    console.log(`本地 SQLite 数据库：${getDatabasePath(service.db)}`);
    const invite = getInviteCodeInfo(service.db);
    if (invite.generated) {
      console.log('');
      console.log('============================================================');
      console.log(`首次启动已生成初始邀请码：${invite.code}`);
      console.log('请仅私下发给约定的朋友；邀请码已持久化，重启后不会变化。');
      console.log('============================================================');
      console.log('');
    } else if (invite.source === 'database') {
      console.log('初始邀请码已从本机数据库载入（为安全起见不重复打印）。');
    } else {
      console.log('已使用环境变量 INVITE_CODE 配置的初始邀请码。');
    }
  });
}

const launchedDirectly = Boolean(process.argv[1]) && resolve(process.argv[1]!).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (launchedDirectly) main();
