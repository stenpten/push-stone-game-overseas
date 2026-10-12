import type { Server, Socket } from 'socket.io';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { findSessionUser, parseCookies, SESSION_COOKIE } from '../auth.js';
import type { GameDatabase, SessionUser } from '../db.js';
import { GameEngine } from '../game/engine.js';
import { toClientState } from '../game/view.js';

interface Action { type: string; payload?: Record<string, unknown>; requestId?: string }
type Ack = (response: { ok: true; data?: unknown } | { ok: false; message: string }) => void;
const gates = z.enum(['heaven', 'exit', 'end']);
const positions = z.enum(['heaven', 'exit', 'end', 'banker']);
const gateMap = { heaven: 'tian', exit: 'chu', end: 'mo' } as const;
const positionMap = { heaven: 'tian', exit: 'chu', end: 'mo', banker: 'banker' } as const;

export function configureSocket(io: Server, db: GameDatabase, engine: GameEngine): () => void {
  io.use((socket, next) => {
    const authToken = socket.handshake.auth.token;
    const cookieToken = parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE];
    const token = cookieToken ?? (typeof authToken === 'string' && authToken ? authToken : undefined);
    if (!token) return next(new Error('请先登录'));
    const user = findSessionUser(db, token);
    if (!user) return next(new Error('登录已失效'));
    socket.data.user = user;
    next();
  });

  const broadcast = () => {
    for (const socket of io.sockets.sockets.values()) {
      const user = socket.data.user as SessionUser;
      socket.emit('game:state', toClientState(engine.publicState(user.id), user.id, db));
    }
  };

  const execute = async (socket: Socket, user: SessionUser, action: Action, ack?: Ack) => {
    try {
      const payload = action.payload ?? {};
      let result: unknown;
      switch (action.type) {
        case 'START_GAME': result = await engine.startGame(user.id); break;
        case 'SIGN_UP_BANKER': result = await engine.volunteerBanker(user.id); break;
        case 'CHOOSE_BANKER': result = await engine.chooseBanker(); break;
        case 'SET_LIMIT': result = await engine.setLimit(user.id, z.object({ limit: z.number().int().positive() }).parse(payload).limit); break;
        case 'PLACE_BET': {
          const parsed = z.object({ gate: gates, amount: z.number().int().positive() }).parse(payload);
          result = await engine.placeBet(user.id, gateMap[parsed.gate], parsed.amount); break;
        }
        case 'CLOSE_BETTING': result = await engine.closeBetting(user.id); break;
        case 'CLAIM_CUT': result = await engine.claimCut(user.id); break;
        case 'EXECUTE_CUT': {
          const requested = z.object({ cutIndex: z.number().int().min(1).max(31).optional() }).parse(payload).cutIndex;
          result = await engine.cut(user.id, requested ?? (1 + randomInt(31))); break;
        }
        case 'DEAL_ROUND': {
          const parsed = z.object({ count: z.number().int().min(1).max(4) }).parse(payload);
          if (!engine.publicState(user.id).mode) await engine.chooseMode(user.id, 'normal');
          result = await engine.dealRound(user.id, parsed.count); break;
        }
        case 'SELECT_CANNON': result = await engine.chooseMode(user.id, 'cannon'); break;
        case 'CLAIM_GATE_PICK': {
          const gate = gates.parse(payload.gate);
          result = await engine.claimSelector(user.id, gateMap[gate]); break;
        }
        case 'ARRANGE_HAND': {
          const parsed = z.object({
            seat: positions,
            selectedCardIds: z.array(z.string()).length(2).optional(),
            pairA: z.array(z.string()).length(2).optional(),
          }).refine((value) => Boolean(value.selectedCardIds ?? value.pairA), '必须提交两张手选牌').parse(payload);
          result = await engine.submitCombination(user.id, positionMap[parsed.seat], parsed.selectedCardIds ?? parsed.pairA!); break;
        }
        case 'LEAVE_ROOM': result = await engine.leave(user.id); break;
        case 'DISSOLVE_ROOM': result = await engine.dissolve(user.id); break;
        case 'NEXT_ROUND': result = await engine.nextRound(user.id); break;
        default: throw new Error('未知游戏操作');
      }
      ack?.({ ok: true, data: result });
      broadcast();
    } catch (error) {
      const message = error instanceof Error ? error.message : '操作失败';
      ack?.({ ok: false, message });
      socket.emit('game:error', { message, requestId: action.requestId });
    }
  };

  io.on('connection', async (socket) => {
    const user = socket.data.user as SessionUser;
    socket.join('friends-table');
    await engine.reconnect(user.id, user.username);
    broadcast();

    socket.on('game:join', async (_payload, ack?: Ack) => {
      const state = await engine.join(user.id, user.username);
      ack?.({ ok: true, data: toClientState(state, user.id, db) });
      broadcast();
    });
    socket.on('game:action', (action: Action, ack?: Ack) => execute(socket, user, action, ack));

    socket.on('disconnect', async () => {
      const stillConnected = [...io.sockets.sockets.values()].some((candidate) =>
        candidate.id !== socket.id && (candidate.data.user as SessionUser | undefined)?.id === user.id,
      );
      if (!stillConnected) await engine.disconnect(user.id);
      broadcast();
    });
  });

  // 超时只负责文档明确允许自动处理的抢切牌和发牌张数；拆牌永不自动托管。
  const timer = setInterval(async () => {
    try { if (await engine.runDueTimeout()) broadcast(); } catch { /* 下一次时钟继续尝试 */ }
  }, 500);
  timer.unref();
  return () => clearInterval(timer);
}
