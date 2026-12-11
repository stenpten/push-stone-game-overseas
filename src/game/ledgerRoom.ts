import type { GameDatabase, SessionUser } from '../db.js';
import * as niuniu from './modes/niuniu/engine.js';
import { toClientState as niuniuView } from './modes/niuniu/view.js';
import * as zhajinhua from './modes/zhajinhua/engine.js';
import { toClientState as zhajinhuaView } from './modes/zhajinhua/view.js';
import { RoomTransactions } from './roomTransactions.js';
import { RoomError, type RoomAction, type RoomEngine, type RoomRole, type RoomRow, type RoomSettings, type RoomSnapshot } from './roomTypes.js';

const phaseLabels = {
  waiting: '等待准备', betting_turn: '轮流下注', grab_banker: '抢庄', player_bet: '闲家下注',
  show_cards: '亮牌', settled: '本局结算', dissolved: '房间已解散',
};

interface LedgerState extends Omit<niuniu.NiuniuGame, 'phase' | 'lastRound'> {
  phase: keyof typeof phaseLabels;
  lastRound?: niuniu.NiuniuRound | zhajinhua.ZhajinhuaRound;
}

/** Shared ledger room for the zero-balance room strategies. */
export class LedgerRoom implements RoomEngine {
  private state: LedgerState;
  private readonly gameId: number;
  private readonly transactions: RoomTransactions;

  constructor(private db: GameDatabase, private room: RoomRow, private settings: Extract<RoomSettings, { balanceMode: 'ledger-zero' }>) {
    this.transactions = new RoomTransactions(db, room.id);
    const existing = db.prepare('SELECT id,state_json FROM games WHERE room_id=? ORDER BY id DESC LIMIT 1')
      .get(room.id) as { id: number; state_json: string } | undefined;
    if (existing) {
      this.gameId = existing.id;
      const saved = JSON.parse(existing.state_json) as LedgerState & { balances?: Record<string, number> };
      this.state = saved;
      this.state.participantBalances ??= saved.balances ?? {};
      delete saved.balances;
      if (settings.gameType === 'zhajinhua') zhajinhua.assignSeats(saved);
    } else {
      this.state = { phase: 'waiting', round: 1, ownerId: room.owner_user_id ?? undefined, players: {}, participantBalances: {}, bets: [], totalBet: 0 };
      if (this.state.ownerId) {
        const owner = db.prepare('SELECT username FROM users WHERE id=?').get(this.state.ownerId) as { username: string };
        this.state.players[this.state.ownerId] = { userId: this.state.ownerId, username: owner.username, connected: true, left: false, role: 'player', lastSeen: Date.now() };
        this.state.participantBalances[this.state.ownerId] = 0;
      }
      if (settings.gameType === 'zhajinhua') zhajinhua.assignSeats(this.state);
      this.gameId = Number(db.prepare("INSERT INTO games(room_id,state_json,status) VALUES (?,?,'active')")
        .run(room.id, JSON.stringify(this.state)).lastInsertRowid);
    }
  }

  snapshot(): RoomSnapshot { return this.state; }

  phase() { return { phase: this.state.phase, phaseLabel: phaseLabels[this.state.phase] }; }

  private niuniuGame(state = this.state) { return state as niuniu.NiuniuGame; }
  private zhajinhuaGame(state = this.state) { return state as zhajinhua.ZhajinhuaGame; }

  view(viewerId: number) {
    const settings = this.settings;
    return settings.gameType === 'niuniu'
      ? niuniuView(this.niuniuGame(), viewerId, Date.now(), this.room.slug, this.room.name, settings.config)
      : zhajinhuaView(this.zhajinhuaGame(), viewerId, Date.now(), this.room.slug, this.room.name, settings.config);
  }

  async join(userId: number, username: string, role: RoomRole = 'player', pendingSeat = false) {
    this.update(next => {
      const existing = next.players[userId];
      const now = Date.now();
      if (existing && !niuniu.isOnline(existing, now)) delete next.ready?.[userId];
      next.players[userId] = existing && !existing.left
        ? { ...existing, username, connected: true, lastSeen: now }
        : { userId, username, connected: true, left: false, role, pendingSeat, lastSeen: now,
            ...(this.settings.gameType === 'zhajinhua' && existing?.seatNumber !== undefined ? { seatNumber: existing.seatNumber } : {}) };
      if (next.players[userId].role === 'player') next.participantBalances[userId] ??= 0;
      if (this.settings.gameType === 'zhajinhua') zhajinhua.assignSeats(next);
    });
  }

  async reconnect(userId: number, username: string) {
    const member = this.state.players[userId];
    if (!member || member.left || this.state.phase === 'dissolved') return;
    this.update(next => {
      const now = Date.now();
      if (!niuniu.isOnline(member, now)) delete next.ready?.[userId];
      Object.assign(next.players[userId]!, { username, connected: true, lastSeen: now });
    });
  }

  async disconnect(userId: number) {
    const member = this.state.players[userId];
    if (member && !member.left) this.update(next => {
      next.players[userId]!.connected = false;
      delete next.ready?.[userId];
    });
  }

  async runDueTimeout(viewerId?: number): Promise<boolean> {
    const now = Date.now();
    const settings = this.settings;
    return this.update(next => {
      const presence = viewerId !== undefined && niuniu.touchPresence(next, viewerId, now);
      const advanced = settings.gameType === 'niuniu' ? niuniu.advance(this.niuniuGame(next), settings.config, now)
        : zhajinhua.advance(this.zhajinhuaGame(next), settings.config, now);
      const seated = this.seatWaitingPlayers(next);
      return Boolean(presence || advanced || seated);
    });
  }

  private seatWaitingPlayers(state: LedgerState) {
    if (state.phase !== 'waiting' && state.phase !== 'settled') return false;
    const members = Object.values(state.players).filter(member => !member.left);
    const occupied = members.filter(member => member.role === 'player').length;
    const waiting = members.filter(member => member.pendingSeat).slice(0, Math.max(0, this.settings.maxPlayers - occupied));
    for (const member of waiting) {
      member.role = 'player';
      delete member.pendingSeat;
      delete state.ready?.[member.userId];
      state.participantBalances[member.userId] ??= 0;
    }
    return waiting.length > 0;
  }

  async action(user: SessionUser, action: RoomAction): Promise<void> {
    const settings = this.settings;
    const now = Date.now();
    switch (action.type) {
      case 'LEAVE_ROOM':
        this.update(next => {
          if (settings.gameType === 'zhajinhua') zhajinhua.leave(this.zhajinhuaGame(next), settings.config, user.id, now);
          else {
            Object.assign(next.players[user.id]!, { left: next.ownerId !== user.id, connected: false, pendingSeat: false });
            delete next.ready?.[user.id];
          }
          this.seatWaitingPlayers(next);
        });
        return;
      case 'DISSOLVE_ROOM':
        if (this.state.ownerId !== user.id) throw new RoomError(400, '只有房主能解散房间');
        if (!['waiting', 'settled'].includes(this.state.phase) || this.state.bets.some(bet => !bet.settled)) throw new RoomError(409, '完成结算后才能解散房间');
        this.update(next => {
          next.participantStats = settings.gameType === 'niuniu' ? niuniu.summarize(this.niuniuGame(next))
            : zhajinhua.summarize(this.zhajinhuaGame(next));
          next.dissolvedAt = now;
          next.phase = 'dissolved';
          delete next.phaseDeadline;
          for (const member of Object.values(next.players)) Object.assign(member, { left: true, connected: false });
        });
        return;
      default:
        this.update(next => {
          try {
            if (settings.gameType === 'niuniu') niuniu.play(this.niuniuGame(next), settings.config, user.id, action, now);
            else zhajinhua.play(this.zhajinhuaGame(next), settings.config, user.id, action, now);
          } catch (error) {
            if (error instanceof niuniu.NiuniuError || error instanceof zhajinhua.ZhajinhuaError) throw new RoomError(error.status, error.message);
            throw error;
          }
          this.seatWaitingPlayers(next);
        });
    }
  }

  runOnce(requestKey: string, action: () => Promise<void>) { return this.transactions.runOnce(requestKey, action); }

  private update(change: (state: LedgerState) => void | boolean) {
    const next = structuredClone(this.state);
    if (change(next) === false) return false;
    this.transactions.mutate(() => {
      if (next.completedRounds !== this.state.completedRounds) {
        const insert = this.db.prepare('INSERT INTO ledger(user_id,game_id,type,amount,balance_after,detail_json) VALUES (?,?,?,?,?,?)');
        for (const { userId, net, ...result } of next.lastRound!.results!) {
          const detail = this.settings.gameType === 'niuniu' ? { round: next.round, bankerId: next.bankerId } : { round: next.round, ...result };
          insert.run(Number(userId), this.gameId, this.settings.gameType + '_settlement', net, next.participantBalances[userId],
            JSON.stringify(detail));
        }
      }
      const status = next.phase === 'dissolved' ? 'dissolved' : 'active';
      this.db.prepare('UPDATE games SET state_json=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(JSON.stringify(next), status, this.gameId);
      this.db.prepare("UPDATE rooms SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'idle_deleted'").run(status, this.room.id);
    });
    this.state = next;
    return true;
  }
}
