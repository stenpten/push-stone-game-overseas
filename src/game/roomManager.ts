import { randomUUID } from 'node:crypto';
import type { GameDatabase, SessionUser } from '../db.js';
import { GameEngine } from './modes/pushStone/engine.js';
import { modes, roomSettings } from './modes/registry.js';
import { RoomError, type RoomAction, type RoomEngine, type RoomMember, type RoomRole, type RoomRow, type RoomSettings } from './roomTypes.js';

function reservedSeats(members: RoomMember[]) {
  return members.filter(member => member.role !== 'spectator' || member.pendingSeat).length;
}

export class RoomManager {
  private readonly engines = new Map<string, RoomEngine>();
  readonly legacyEngine: GameEngine;

  constructor(private db: GameDatabase) {
    const legacy = this.row('friends-table');
    this.legacyEngine = new GameEngine(db, legacy);
    this.engines.set(legacy.slug, this.legacyEngine);
    for (const room of db.prepare("SELECT * FROM rooms WHERE status<>'dissolved'").all() as RoomRow[]) this.engine(room.slug);
  }

  private row(id: string) {
    const room = this.db.prepare('SELECT * FROM rooms WHERE slug=?').get(id) as RoomRow | undefined;
    if (!room) throw new RoomError(404, '房间不存在或已解散');
    return room;
  }

  engine(id: string): RoomEngine {
    const loaded = this.engines.get(id);
    if (loaded) return loaded;
    const row = this.row(id);
    const settings = roomSettings(row.game_type, JSON.parse(row.config_json), id === 'friends-table');
    const engine = this.open(row, settings);
    if (row.status !== 'dissolved') this.engines.set(id, engine);
    return engine;
  }

  private open(row: RoomRow, settings: RoomSettings): RoomEngine {
    switch (settings.gameType) {
      case 'push_stone': return modes.push_stone.open(this.db, row, settings);
      case 'zhajinhua': return modes.zhajinhua.open(this.db, row, settings);
      case 'niuniu': return modes.niuniu.open(this.db, row, settings);
    }
  }

  private lobbyRoom(row: RoomRow, viewerId: number) {
    const settings = roomSettings(row.game_type, JSON.parse(row.config_json), row.slug === 'friends-table');
    const engine = this.engine(row.slug);
    const state = engine.snapshot();
    const members = Object.values(state.players).filter(member => !member.left);
    const playerCount = members.filter(member => member.role !== 'spectator').length;
    const canSpectate = settings.gameType !== 'push_stone' || members.length < settings.maxPlayers;
    const host = this.db.prepare('SELECT username FROM users WHERE id=?').get(state.ownerId ?? null) as { username: string } | undefined;
    return {
      id: row.slug, name: row.name, ...settings, ...engine.phase(),
      ownerId: String(state.ownerId ?? ''), bankerId: String(state.bankerId ?? ''), bankerName: host?.username ?? '待定',
      round: state.round, playerCount, spectatorCount: members.length - playerCount, memberCount: members.length,
      bettorCount: new Set(state.bets.map(bet => bet.userId)).size, accepted: state.totalBet, limit: state.limit ?? 0,
      joined: members.some(member => member.userId === viewerId),
      canJoin: canSpectate && reservedSeats(members) < settings.maxPlayers, canSpectate,
      createdAt: Date.parse(row.created_at.replace(' ', 'T') + 'Z'),
    };
  }

  list(viewerId: number) {
    return (this.db.prepare("SELECT * FROM rooms WHERE status<>'dissolved' ORDER BY id DESC").all() as RoomRow[])
      .filter(row => row.slug !== 'friends-table' || this.legacyEngine.snapshot().ownerId !== undefined)
      .map(row => this.lobbyRoom(row, viewerId));
  }

  create(user: SessionUser, input: { name?: unknown; gameType?: unknown; config?: unknown }) {
    const settings = roomSettings(input.gameType, input.config);
    if (input.name != null && typeof input.name !== 'string') throw new RoomError(400, '房间名须为 2 至 24 个字符');
    const requested = input.name?.trim();
    if (requested && (requested.length < 2 || requested.length > 24)) throw new RoomError(400, '房间名须为 2 至 24 个字符');
    const id = `room-${randomUUID()}`;
    const { room, engine } = this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM rooms WHERE owner_user_id=? AND status='active'").get(user.id)) {
        throw new RoomError(409, '你已经有一个开放房间');
      }
      this.db.prepare('INSERT INTO rooms(slug,name,owner_user_id,game_type,config_json) VALUES (?,?,?,?,?)')
        .run(id, requested || `${user.username}的牌桌`, user.id, settings.gameType, JSON.stringify(settings.config));
      const room = this.row(id);
      return { room, engine: this.open(room, settings) };
    })();
    this.engines.set(id, engine);
    return { role: 'player' as const, state: engine.view(user.id), room: this.lobbyRoom(room, user.id) };
  }

  async join(id: string, user: SessionUser, requestedRole: RoomRole) {
    const engine = this.engine(id);
    const row = this.row(id);
    if (row.game_type !== 'push_stone') await engine.runDueTimeout(user.id);
    const state = engine.snapshot();
    if (state.phase === 'dissolved') throw new RoomError(410, '房间已解散');
    const members = Object.values(state.players).filter(member => !member.left);
    const returning = members.find(member => member.userId === user.id);
    const isPushStone = row.game_type === 'push_stone';
    if (isPushStone && !returning && members.length >= 20) throw new RoomError(409, '房间人数已满（最多 20 人）');
    const hasSeat = reservedSeats(members) < 10;
    const wantsSeat = requestedRole === 'player' && hasSeat;
    const pending = !isPushStone && wantsSeat && !['waiting', 'settled'].includes(state.phase);
    const role = state.ownerId === user.id ? 'player' : returning ? returning.role ?? 'player'
      : isPushStone || (wantsSeat && !pending) ? requestedRole : 'spectator';
    await engine.join(user.id, user.username, role, pending);
    if (row.game_type !== 'push_stone') await engine.runDueTimeout();
    return { role: engine.snapshot().players[user.id]?.role ?? role, state: engine.view(user.id) };
  }

  view(id: string, viewerId: number) {
    const engine = this.engine(id);
    const state = engine.snapshot();
    const member = state.players[viewerId];
    if (!member || (member.left && state.phase !== 'dissolved')) throw new RoomError(403, '请先进入房间');
    return engine.view(viewerId);
  }

  async refresh(id: string, viewerId: number) {
    return this.row(id).game_type !== 'push_stone' && this.engine(id).runDueTimeout(viewerId);
  }

  async action(id: string, user: SessionUser, action: RoomAction, onAdvance?: (id: string) => void) {
    const engine = this.engine(id);
    if (await this.refresh(id, user.id)) onAdvance?.(id);
    const execute = () => {
      const state = engine.snapshot();
      if (state.phase === 'dissolved') throw new RoomError(410, '房间已解散');
      const member = state.players[user.id];
      if (!member || member.left) throw new RoomError(403, '请先进入房间');
      if (member.role === 'spectator' && action.type !== 'LEAVE_ROOM') throw new RoomError(403, '旁观者不能参与牌局操作');
      return engine.action(user, action);
    };
    if (action.requestId) await engine.runOnce(`${user.id}:${action.requestId}`, execute);
    else await execute();
    await engine.runDueTimeout();
    const state = action.type === 'LEAVE_ROOM' ? undefined : this.view(id, user.id);
    if (engine.snapshot().phase === 'dissolved' && id !== 'friends-table') this.engines.delete(id);
    return { ok: true as const, state };
  }

  async runDueTimeouts(onChange: (id: string) => void) {
    await Promise.all([...this.engines].map(async ([id, engine]) => {
      try {
        if (engine.snapshot().phase !== 'dissolved' && await engine.runDueTimeout()) onChange(id);
      } catch (error) {
        console.error('房间超时处理失败', id, error);
      }
    }));
  }
}
