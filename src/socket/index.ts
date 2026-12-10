import type { Server, Socket } from 'socket.io';
import { findSessionUser, getRequestToken } from '../auth.js';
import type { GameDatabase, SessionUser } from '../db.js';
import type { RoomManager } from '../game/roomManager.js';
import { joinRole, readAction, requestRoomId, RoomError } from '../game/roomTypes.js';

type Ack = (response: { ok: true; data?: unknown } | { ok: false; message: string }) => void;
const channel = (id: string) => `game:${id}`;

export function configureSocket(io: Server, db: GameDatabase, rooms: RoomManager) {
  io.use((socket, next) => {
    const authToken = socket.handshake.auth.token;
    const token = getRequestToken(socket.handshake) ?? (typeof authToken === 'string' ? authToken : undefined);
    if (!token) return next(new Error('请先登录'));
    const user = findSessionUser(db, token);
    if (!user) return next(new Error('登录已失效'));
    socket.data.user = user;
    next();
  });

  const broadcast = (id: string) => {
    for (const socketId of io.sockets.adapter.rooms.get(channel(id)) ?? []) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket) continue;
      try {
        socket.emit('game:state', rooms.view(id, (socket.data.user as SessionUser).id));
      } catch (error) {
        if (!(error instanceof RoomError) || error.status !== 403) throw error;
      }
    }
  };

  async function markDisconnected(id: string, userId: number) {
    const connected = [...(io.sockets.adapter.rooms.get(channel(id)) ?? [])].some(socketId =>
      (io.sockets.sockets.get(socketId)?.data.user as SessionUser | undefined)?.id === userId,
    );
    if (!connected) await rooms.engine(id).disconnect(userId);
    broadcast(id);
  }

  io.on('connection', (socket: Socket) => {
    const user = socket.data.user as SessionUser;
    let roomId: string | undefined;
    let pending = Promise.resolve();
    const enqueue = (run: () => Promise<unknown>, ack?: Ack, requestId?: string) => {
      pending = pending.then(async () => {
        try {
          const data = await run();
          ack?.({ ok: true, data });
        } catch (error) {
          const message = error instanceof Error ? error.message : '操作失败';
          ack?.({ ok: false, message });
          socket.emit('game:error', { message, requestId });
        }
      });
    };

    async function subscribe(id: string) {
      if (!socket.connected) return;
      const previous = roomId;
      if (previous && previous !== id) {
        await socket.leave(channel(previous));
        await markDisconnected(previous, user.id);
      }
      roomId = id;
      await socket.join(channel(id));
      if (!socket.connected) {
        await markDisconnected(id, user.id);
        return;
      }
      broadcast(id);
    }

    const requested = socket.handshake.auth.roomId ?? socket.handshake.query.roomId;
    enqueue(async () => {
      const id = requestRoomId(requested);
      if (requested === undefined) {
        if (rooms.engine(id).snapshot().phase === 'dissolved') return;
        await rooms.join(id, user, 'player');
      } else {
        rooms.view(id, user.id);
        await rooms.engine(id).reconnect(user.id, user.username);
        await rooms.refresh(id, user.id);
      }
      await subscribe(id);
    });

    socket.on('game:join', (payload: { roomId?: string; role?: unknown } | undefined, ack?: Ack) => {
      enqueue(async () => {
        const id = requestRoomId(payload?.roomId ?? roomId);
        const result = await rooms.join(id, user, joinRole(payload?.role));
        await rooms.engine(id).reconnect(user.id, user.username);
        await subscribe(id);
        return result.state;
      }, ack);
    });

    socket.on('game:action', (input: { roomId?: string; requestId?: string }, ack?: Ack) => {
      enqueue(async () => {
        const id = requestRoomId(input?.roomId ?? roomId);
        if (!roomId || id !== roomId) throw new RoomError(403, '请先进入房间');
        const action = readAction(input, false);
        await rooms.action(id, user, action, broadcast);
        broadcast(id);
        if (action.type === 'LEAVE_ROOM') {
          await socket.leave(channel(id));
          roomId = undefined;
        }
        if (action.type === 'CHOOSE_BANKER') return rooms.engine(id).snapshot().bankerId;
      }, ack, input?.requestId);
    });

    socket.on('disconnect', () => {
      enqueue(async () => { if (roomId) await markDisconnected(roomId, user.id); });
    });
  });

  let checkingTimeouts = false;
  let heartbeatAt = 0;
  const timer = setInterval(async () => {
    if (checkingTimeouts) return;
    checkingTimeouts = true;
    try {
      const now = Date.now();
      if (now >= heartbeatAt) {
        heartbeatAt = now + 10_000;
        const active = [...io.sockets.sockets.values()];
        for (const socket of active) {
          for (const subscription of socket.rooms) {
            if (!subscription.startsWith('game:')) continue;
            const id = subscription.slice(5);
            try {
              if (await rooms.refresh(id, (socket.data.user as SessionUser).id)) broadcast(id);
            } catch (error) {
              console.error('房间在线状态更新失败', id, error);
            }
          }
        }
      }
      await rooms.runDueTimeouts(broadcast);
    } finally { checkingTimeouts = false; }
  }, 500);
  timer.unref();
  return { broadcast, stop: () => clearInterval(timer) };
}
