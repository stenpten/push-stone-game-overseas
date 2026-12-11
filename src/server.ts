import 'dotenv/config';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type RequestHandler, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { Server } from 'socket.io';
import { authMiddleware } from './auth.js';
import { createDatabase, getDatabasePath, getInviteCodeInfo, type GameDatabase } from './db.js';
import { createAuthRouter } from './routes/auth.js';
import { ZodError } from 'zod';
import { RoomManager } from './game/roomManager.js';
import { joinRole, readAction, requestRoomId, RoomError } from './game/roomTypes.js';
import { configureSocket } from './socket/index.js';
import { issueRoomVoiceToken } from '../cloudflare-deploy/src/_shared/agoraToken.js';

export function createApp(options: { db?: GameDatabase } = {}) {
  const app = express();
  const httpServer = createServer(app);
  const db = options.db ?? createDatabase();
  const rooms = new RoomManager(db);
  const configuredOrigins = process.env.CORS_ORIGIN?.split(',').map((value) => value.trim()).filter(Boolean);
  const origin = configuredOrigins?.length ? configuredOrigins : true;

  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' }, contentSecurityPolicy: false }));
  app.use(cors({ origin, credentials: true }));
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/auth', rateLimit({ windowMs: 15 * 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }), createAuthRouter(db));
  app.get('/api/health', (_req, res) => res.json({ ok: true, storage: 'local-sqlite' }));
  const io = new Server(httpServer, { cors: { origin, credentials: true }, transports: ['websocket', 'polling'] });
  const realtime = configureSocket(io, db, rooms);
  const auth = authMiddleware(db);
  app.post('/api/voice/token', auth, roomRoute(async (req, res) => {
    const appId = process.env.AGORA_APP_ID;
    const appCertificate = process.env.AGORA_APP_CERTIFICATE;
    if (!appId || !appCertificate) throw new RoomError(503, '房内语音服务尚未配置');
    const roomId = requestRoomId(req.body?.roomId ?? null);
    const userId = req.user!.id;
    const memberRole = rooms.voiceMemberRole(roomId, userId);
    res.json(await issueRoomVoiceToken({ appId, appCertificate, roomId, userId, memberRole }));
  }));
  app.get('/api/rooms', auth, roomRoute((req, res) => res.json({ rooms: rooms.list(req.user!.id) })));
  app.post('/api/rooms', auth, roomRoute(async (req, res) => {
    res.status(201).json(await rooms.create(req.user!, req.body ?? {}));
  }));
  app.post('/api/game/join', auth, roomRoute(async (req, res) => {
    const id = requestRoomId(req.body?.roomId ?? req.query.roomId);
    const result = await rooms.join(id, req.user!, joinRole(req.body?.role));
    realtime.broadcast(id);
    res.json(result);
  }));
  app.get('/api/game/state', auth, roomRoute(async (req, res) => {
    const id = requestRoomId(req.query.roomId);
    if (await rooms.refresh(id, req.user!.id)) realtime.broadcast(id);
    const state = rooms.view(id, req.user!.id);
    res.json(req.query.roomId === undefined ? state : { state });
  }));
  app.post('/api/game/action', auth, roomRoute(async (req, res) => {
    const id = requestRoomId(req.body?.roomId ?? req.query.roomId);
    const result = await rooms.action(id, req.user!, readAction(req.body, true), realtime.broadcast);
    realtime.broadcast(id);
    res.json(result);
  }));

  const publicDir = resolve(process.env.FRONTEND_DIST ?? (existsSync('./frontend/dist/index.html') ? './frontend/dist' : './frontend/build-landscape-v3'));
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

  return { app, httpServer, io, db, rooms, engine: rooms.legacyEngine, close: () => { realtime.stop(); io.close(); db.close(); } };
}

function roomRoute(handler: (req: Request, res: Response) => unknown | Promise<unknown>): RequestHandler {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await handler(req, res);
    } catch (error) {
      const status = error instanceof RoomError ? error.status : 400;
      const message = error instanceof ZodError ? '游戏操作参数无效' : error instanceof Error ? error.message : '游戏操作失败';
      res.status(status).json({ error: message });
    }
  };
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
