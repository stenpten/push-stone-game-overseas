import { HttpError } from './_shared/auth.js';
import { publicAdminRoomDetail } from './_shared/adminRooms.js';
import { removeUserFromRooms } from './_shared/removeUser.js';
import {
  applyAction, applyActionOnce, joinGame, listRooms, refreshPresence, runDueTimeouts,
  ROOM_IDLE_DELETE_MS, toClientState, voiceMemberRole,
} from './_shared/roomManager.js';
import { accumulate, archiveLedger, legacyRoom, run, updateIndex } from './d1Repo.js';
import { json } from './api/http.js';

function rootFor(game) {
  const users = Object.values(game.players).map(p => ({
    id: p.userId, username: p.username, balance: game.globalBalances?.[p.userId],
  }));
  return {
    durable: true, schemaVersion: 2, rooms: { [game.roomId]: game }, game, users,
    ledger: [], ledgerSummary: { [game.roomId]: game.stats }, nextGameId: game.id + 1,
    processedRequests: game.processedRequests ?? {}, requestLimit: 200,
  };
}

function failure(error) {
  const status = error?.status ?? 500;
  if (status >= 500) console.error(error);
  return { status, error: status >= 500 ? '房间服务暂时不可用' : error.message };
}

function send(ws, message) {
  try { ws.send(JSON.stringify(message)); } catch { /* Close callbacks reconcile presence. */ }
}

export class RoomDurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.storage = ctx.storage;
    this.queue = Promise.resolve();
    this.archives = Promise.resolve();
    this.closed = new WeakSet();
  }

  // Serialize across awaits (including cold KV imports), without blocking on D1 archives.
  serial(fn) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }

  sockets(except) {
    return this.ctx.getWebSockets().filter(ws => ws !== except && !this.closed.has(ws) &&
      (ws.readyState === undefined || ws.readyState === 1));
  }

  async load(roomId) {
    if (this.room) return this.room;
    const stored = await this.storage.get('room');
    if (stored) {
      this.room = stored;
      this.archive(stored);
    } else if (roomId) {
      const game = await legacyRoom(this.env.DB, roomId);
      if (game) await this.commit(rootFor(game));
    }
    return this.room;
  }

  frame(id) {
    const game = this.room;
    const now = Date.now();
    const state = game?.players[id] && (!game.players[id].left || game.status === 'dissolved')
      ? toClientState(rootFor(game), id, now, game.roomId) : null;
    return { roomVersion: game?.roomVersion ?? 0, serverNow: Date.now(), phaseDeadline: game?.phaseDeadline ?? null, state };
  }

  broadcast(except) {
    for (const ws of this.sockets(except)) {
      const { userId } = ws.deserializeAttachment();
      const frame = this.frame(userId);
      if (frame.state) send(ws, { type: 'state', ...frame });
    }
  }

  nextAlarm(game) {
    const phase = game.phaseDeadline ?? Infinity;
    const idle = this.sockets().some(ws => !game.players[ws.deserializeAttachment().userId]?.left)
      ? Infinity : game.lastOnlineAt + ROOM_IDLE_DELETE_MS;
    return Math.min(phase, idle, this.retryAt ?? Infinity);
  }

  schedule(game) {
    const next = this.nextAlarm(game);
    return Number.isFinite(next) ? this.storage.setAlarm(next) : this.storage.deleteAlarm();
  }

  async commit(root, initial = false) {
    const game = root.game;
    game.roomVersion = (this.room?.roomVersion ?? 0) + 1;
    game.processedRequests = root.processedRequests;
    game.lastOnlineAt ??= this.room?.lastOnlineAt ?? Math.max(game.createdAt ?? 0,
      ...Object.values(game.players).map(p => p.lastSeen ?? 0));
    if (game.gameType === 'push_stone') {
      game.stats ??= root.ledgerSummary[game.roomId];
      accumulate(game, root.ledger);
      delete game.completedGameIds;
      if (game.balanceMode === 'global-v1') game.globalBalances = Object.fromEntries(root.users.map(u => [u.id, u.balance]));
    }
    const entries = root.ledger.map((e, i) => ({
      ...e, gameType: game.gameType, round: e.detail.round ?? game.round,
      key: [game.roomId, e.gameId, game.round, game.roomVersion, i].join(':'),
    }));
    // DO groups storage writes issued without an intervening await atomically.
    // Pending ledger batches live outside the hot game value and survive eviction.
    const writes = [this.storage.put('room', game), this.schedule(game)];
    if (entries.length) writes.push(this.storage.put('archive:' + game.roomVersion, entries));
    await Promise.all(writes);
    this.room = game;
    if (!initial) this.archive(game, entries.length > 0);
  }

  archive(game, hasEntries = true) {
    this.archives = this.archives.then(async () => {
      if (hasEntries || this.retryAt) {
        const pending = await this.storage.list({ prefix: 'archive:' });
        for (const [key, entries] of pending) {
          await archiveLedger(this.env.DB, entries);
          await this.storage.delete(key);
        }
      }
      await updateIndex(this.env.DB, game);
      this.retryAt = undefined;
    }).catch(async error => {
      console.error('Room archive failed', error);
      this.retryAt = Date.now() + 15000;
      if (this.room) await this.schedule(this.room);
    });
    this.ctx.waitUntil(this.archives);
  }

  async clear(id) {
    await this.archives;
    if (this.retryAt) {
      this.archive(this.room);
      await this.archives;
      if (this.retryAt) throw new HttpError(503, '房间流水正在重试');
    }
    await run(this.env.DB, 'DELETE FROM room_index WHERE room_id=?', id);
    for (const ws of this.sockets()) this.disconnect(ws);
    await this.storage.deleteAlarm();
    await this.storage.deleteAll();
    this.room = undefined;
  }

  disconnect(ws) {
    this.closed.add(ws);
    try { ws.close(1000, 'Session ended'); } catch { /* Already closed. */ }
  }

  // Active hibernatable sockets remain authoritative even after a long quiet phase.
  refreshSockets(game, now) {
    for (const ws of this.sockets()) {
      const member = game.players[ws.deserializeAttachment().userId];
      if (member && !member.left) {
        Object.assign(member, { connected: true, online: true, lastSeen: now });
        game.lastOnlineAt = now;
      }
    }
  }

  async advance(now) {
    const root = rootFor(structuredClone(this.room));
    this.refreshSockets(root.game, now);
    if (!runDueTimeouts(root, now, root.game.roomId)) return false;
    await this.commit(root);
    return true;
  }

  async action(user, action, ws) {
    const now = Date.now();
    let advanced = false;
    let applied = false;
    let error;
    try {
      if (!this.room || this.room.status === 'dissolved') throw new HttpError(410, '房间已解散');
      if (typeof action?.requestId !== 'string' || action.requestId.length > 128) throw new HttpError(400, 'requestId 无效');
      // Commit elapsed phases independently. A rejected command cannot roll them back
      // or leak any of its own partial mutations into the next command.
      advanced = await this.advance(now);
      const root = rootFor(structuredClone(this.room));
      this.refreshSockets(root.game, now);
      refreshPresence(root, user.id, now, root.game.roomId);
      applied = applyActionOnce(root, { ...user, username: root.game.players[user.id]?.username }, action, now, root.game.roomId);
      if (applied) {
        root.game.lastOnlineAt = now;
        await this.commit(root);
      }
    } catch (cause) {
      error = failure(cause);
    }
    const reply = { ok: !error, ...error, ...this.frame(user.id) };
    if (ws) send(ws, { type: 'ack', requestId: action?.requestId ?? null, ...reply });
    if (advanced || (applied && !error)) this.broadcast(ws);
    if (applied && !error && action.type === 'LEAVE_ROOM') {
      for (const socket of this.sockets()) {
        if (socket.deserializeAttachment().userId === user.id) this.disconnect(socket);
      }
      await this.schedule(this.room);
    }
    return ws ? undefined : json(reply, error?.status ?? 200);
  }

  fetch(request) {
    return this.serial(async () => {
      try {
        const op = new URL(request.url).pathname;
        const id = request.headers.get('X-Room-Id');
        const user = { id: Number(request.headers.get('X-User-Id')), username: decodeURIComponent(request.headers.get('X-User-Name') ?? '') };
        const input = request.method === 'POST' ? await request.json() : {};
        const game = await this.load(id);
        const now = Date.now();
        if (op === '/create') {
          if (game) throw new HttpError(409, '房间已存在');
          await this.commit(rootFor(input.game), true);
          return json({ room: listRooms(rootFor(this.room), user.id)[0], ...this.frame(user.id) }, 201);
        }
        if (op === '/delete' || (op === '/cleanup' && !game)) {
          await this.clear(id);
          return json({ ok: true, deleted: true });
        }
        if (!game) throw new HttpError(404, '房间不存在或已解散');
        if (op === '/cleanup') return json({ deleted: await this.tick(input.now ?? now) });
        if (op === '/action') return this.action(user, input);
        if (op === '/role') return json({ role: voiceMemberRole(rootFor(game), id, user.id) });
        if (op === '/detail') {
          const root = rootFor(structuredClone(game));
          if (game.gameType === 'push_stone') {
            await this.archives;
            const { results } = await this.env.DB.prepare(`SELECT user_id AS userId, game_id AS gameId, type, amount,
              balance_after AS balanceAfter, detail_json, created_at AS createdAt FROM settlement_ledger
              WHERE room_id=? AND game_id=? ORDER BY id`).bind(id, game.id).all();
            root.debugTransactions = results.map(e => ({ ...e, detail: JSON.parse(e.detail_json) }));
          }
          return json({ room: publicAdminRoomDetail(root, id), stateVersion: game.roomVersion, syncedAt: now });
        }
        if (['/remove', '/rename', '/revoke'].includes(op)) {
          await this.accountChange(op, user, now);
          return json({ ok: true });
        }
        if (game.status === 'dissolved' && op !== '/state') throw new HttpError(410, '房间已解散');
        if (op !== '/join') toClientState(rootFor(game), user.id, now, id);
        const advanced = await this.advance(now);
        const root = rootFor(structuredClone(this.room));
        const member = root.game.players[user.id];
        let changed = false;
        if (op === '/join') {
          if (root.game.balanceMode === 'global-v1' && !member) root.users.push({ ...user, balance: input.balance });
          joinGame(root, user, now, id, input.role);
          runDueTimeouts(root, now, id);
          changed = true;
        } else if (op === '/state' || op === '/ws') {
          changed = refreshPresence(root, user.id, now, id, { polling: op === '/state' });
        } else throw new HttpError(404, '接口不存在');
        this.refreshSockets(root.game, now);
        if (changed) await this.commit(root);
        if (changed || advanced) this.broadcast();
        if (op === '/ws') {
          const [client, server] = Object.values(new WebSocketPair());
          this.ctx.acceptWebSocket(server, ['user:' + user.id]);
          server.serializeAttachment({ userId: user.id, username: user.username });
          await this.schedule(this.room);
          send(server, { type: 'state', ...this.frame(user.id) });
          return new Response(null, { status: 101, webSocket: client });
        }
        const role = op === '/join' ? this.room.players[user.id].role : undefined;
        return json({ role, ...this.frame(user.id) });
      } catch (cause) {
        const error = failure(cause);
        return json(error, error.status);
      }
    });
  }

  async accountChange(op, user, now) {
    const root = rootFor(structuredClone(this.room));
    const game = root.game;
    const member = game.players[user.id];
    if (!member) return;
    for (const ws of this.sockets()) {
      if (ws.deserializeAttachment().userId !== user.id) continue;
      if (op === '/rename') ws.serializeAttachment({ userId: user.id, username: user.username });
      else this.disconnect(ws);
    }
    if (op === '/rename') {
      member.username = user.username;
      for (const bet of game.bets) if (bet.userId === user.id) bet.username = user.username;
    } else if (op === '/remove') {
      if (!member.left && game.gameType === 'zhajinhua') applyAction(root, user, { type: 'LEAVE_ROOM' }, now, game.roomId);
      removeUserFromRooms(root, user.id, now);
    } else {
      Object.assign(member, { connected: false, online: false, lastSeen: now });
      delete game.ready?.[user.id];
    }
    await this.commit(root);
    this.broadcast();
  }

  webSocketMessage(ws, data) {
    if (this.closed.has(ws)) return;
    let msg;
    try { msg = typeof data === 'string' && data.length <= 65536 ? JSON.parse(data) : {}; } catch { msg = {}; }
    if (msg?.type === 'ping') {
      send(ws, { type: 'pong', clientTs: msg.clientTs, serverNow: Date.now() });
    }
    return this.serial(async () => {
      if (this.closed.has(ws) || !await this.load()) return;
      const { userId, username } = ws.deserializeAttachment();
      if (msg?.type === 'ping') {
        if (this.room.status !== 'dissolved' && Date.now() - this.room.lastOnlineAt >= 20000) {
          const root = rootFor(structuredClone(this.room));
          this.refreshSockets(root.game, Date.now());
          await this.commit(root);
        }
        return;
      }
      const action = msg?.type === 'action' ? { requestId: msg.requestId, type: msg.actionType, payload: msg.payload } : {};
      return this.action({ id: userId, username }, action, ws);
    });
  }

  webSocketClose(ws) {
    if (this.closed.has(ws)) return;
    this.disconnect(ws);
    return this.serial(async () => {
      const { userId } = ws.deserializeAttachment();
      if (!await this.load() || this.sockets().some(other => other.deserializeAttachment().userId === userId)) return;
      const root = rootFor(structuredClone(this.room));
      const member = root.game.players[userId];
      if (!member || member.left) return;
      const now = Date.now();
      Object.assign(member, { connected: false, online: false, lastSeen: now });
      delete root.game.ready?.[userId];
      root.game.lastOnlineAt = now;
      this.refreshSockets(root.game, now);
      runDueTimeouts(root, now, root.game.roomId);
      await this.commit(root);
      this.broadcast();
    });
  }

  webSocketError(ws) { return this.webSocketClose(ws); }

  async tick(now) {
    if (await this.advance(now)) this.broadcast();
    if (now - this.room.lastOnlineAt >= ROOM_IDLE_DELETE_MS &&
        !this.sockets().some(ws => !this.room.players[ws.deserializeAttachment().userId]?.left)) {
      await this.clear(this.room.roomId);
      return true;
    }
    if (this.sockets().length && now - this.room.lastOnlineAt >= 20000 && this.room.status !== 'dissolved') {
      const root = rootFor(structuredClone(this.room));
      this.refreshSockets(root.game, now);
      await this.commit(root);
    } else {
      if (this.retryAt) {
        this.retryAt = undefined;
        this.archive(this.room);
      }
      await this.schedule(this.room);
    }
    return false;
  }

  alarm() {
    return this.serial(async () => {
      if (await this.load()) await this.tick(Date.now());
    });
  }
}
