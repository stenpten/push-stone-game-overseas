import type { GameDatabase, SessionUser } from '../../../db.js';
import { audit } from '../../../db.js';
import { executePushStone } from './actions.js';
import { participantStats, phaseMap, phaseLabels, toClientState } from './view.js';
import { RoomTransactions } from '../../roomTransactions.js';
import { RoomError, type RoomAction, type RoomMember, type RoomRole, type RoomRow, type RoomSnapshot } from '../../roomTypes.js';

import { buildHand, canCannonAtCutRank, compareGateToBanker, createDeck, firstPosition, GATES, POSITIONS, secureIndex, shuffle, validateRoundDeal, type BuiltHand, type Card, type Gate, type Position } from './rules.js';

export type Phase = 'waiting' | 'banker_selection' | 'limit_setting' | 'betting' | 'cut_claim' | 'cutting' | 'deal_choice' | 'banker_play' | 'gate_selection' | 'settled' | 'dissolved';
export interface Bet { userId: number; username: string; gate: Gate; amount: number; settled: boolean; }
export type PlayerState = RoomMember;
export interface GameState {
  id: number;
  round: number;
  phase: Phase;
  paused: boolean;
  waitingFor: number[];
  players: Record<string, PlayerState>;
  bankerCandidates: number[];
  ownerId?: number;
  roomId?: string;
  roomName?: string;
  bankerId?: number;
  limit?: number;
  totalBet: number;
  bets: Bet[];
  deck: Card[];
  cursor: number;
  cutOwnerId?: number;
  cutRank?: number;
  firstPosition?: Position;
  mode?: 'normal' | 'cannon';
  hands: Record<Position, Card[]>;
  combinations: Partial<Record<Position, BuiltHand>>;
  selectors: Partial<Record<Gate, number>>;
  bankerRevealed: boolean;
  gateCardsRevealed: Partial<Record<Gate, boolean>>;
  results: Partial<Record<Gate, 'gate' | 'banker' | 'draw'>>;
  bankerNet: number;
  balanceMode?: 'global-v1' | 'room-v2';
  participantBalances?: Record<string, number>;
  refillCount?: Record<string, number>;
  totalPrincipal?: Record<string, number>;
  participantStats?: ReturnType<typeof participantStats>;
  phaseDeadline?: number;
  pausedAt?: number;
}

const emptyHands = (): Record<Position, Card[]> => ({ chu: [], tian: [], mo: [], banker: [] });

export class GameEngine {
  private state: GameState;
  private readonly room: RoomRow;
  private readonly transactions: RoomTransactions;

  constructor(private db: GameDatabase, room?: RoomRow) {
    this.room = room ?? db.prepare("SELECT * FROM rooms WHERE slug='friends-table'").get() as RoomRow;
    this.transactions = new RoomTransactions(db, this.room.id);
    const row = db.prepare("SELECT id,state_json FROM games WHERE room_id=? ORDER BY id DESC LIMIT 1")
      .get(this.room.id) as { id: number; state_json: string } | undefined;
    if (row) {
      this.state = JSON.parse(row.state_json) as GameState;
      this.state.id = row.id;
      this.state.roomId = this.room.slug;
      this.state.roomName = this.room.name;
      this.state.ownerId ??= this.room.owner_user_id ?? this.state.bankerId ?? Object.values(this.state.players).find((member) => member.role !== 'spectator')?.userId;
      this.state.bankerId ??= this.state.ownerId;
      this.state.bankerCandidates = this.state.ownerId ? [this.state.ownerId] : [];
      this.state.gateCardsRevealed ??= {};
      this.state.bankerNet ??= 0;
      if (!this.state.phaseDeadline) {
        if (this.state.phase === 'betting' && this.state.bets.length) this.state.phaseDeadline = Date.now() + 60_000;
        if (this.state.phase === 'cutting') this.state.phaseDeadline = Date.now() + 15_000;
        if (['gate_selection', 'banker_play'].includes(this.state.phase)) this.state.phaseDeadline = Date.now() + 30_000;
      }
      this.state.balanceMode ??= this.room.slug === 'friends-table' ? 'global-v1' : 'room-v2';
    } else {
      this.state = this.newState(0);
      if (this.state.ownerId) {
        const owner = db.prepare('SELECT username FROM users WHERE id=?').get(this.state.ownerId) as { username: string };
        this.state.players[this.state.ownerId] = { userId: this.state.ownerId, username: owner.username, connected: true, left: false, role: 'player', lastSeen: Date.now() };
      }
      const result = db.prepare("INSERT INTO games(room_id,round_no,state_json,status) VALUES (?,1,?,'active')")
        .run(this.room.id, JSON.stringify(this.state));
      this.state.id = Number(result.lastInsertRowid);
      this.persist();
    }
  }

  snapshot(): RoomSnapshot { return this.state; }

  phase() {
    return { phase: this.state.paused ? 'paused' : phaseMap[this.state.phase], phaseLabel: this.state.paused ? '等待重连' : phaseLabels[this.state.phase] };
  }

  view(viewerId: number) { return toClientState(this.state, viewerId, this.db); }

  action(user: SessionUser, action: RoomAction) { return executePushStone(this, user.id, action); }

  runOnce(requestKey: string, action: () => Promise<void>) { return this.transactions.runOnce(requestKey, action); }

  private newState(id: number): GameState {
    const ownerId = this.room.owner_user_id ?? undefined;
    return {
      id, roomId: this.room.slug, roomName: this.room.name, ownerId, bankerId: ownerId,
      round: 1, phase: 'waiting', paused: false, waitingFor: [], players: {}, bankerCandidates: ownerId ? [ownerId] : [],
      totalBet: 0, bets: [], deck: [], cursor: 0, hands: emptyHands(), combinations: {}, selectors: {},
      bankerRevealed: false, gateCardsRevealed: {}, results: {}, bankerNet: 0,
      balanceMode: this.room.slug === 'friends-table' ? 'global-v1' : 'room-v2',
      participantBalances: {}, refillCount: {}, totalPrincipal: {},
    };
  }

  private persist(): void {
    this.db.prepare("UPDATE games SET round_no=?,state_json=?,status=?,banker_user_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(this.state.round, JSON.stringify(this.state), this.state.phase === 'dissolved' ? 'dissolved' : 'active', this.state.bankerId ?? null, this.state.id);
    this.db.prepare("UPDATE rooms SET owner_user_id=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status<>'idle_deleted'")
      .run(this.state.ownerId ?? null, this.state.phase === 'dissolved' ? 'dissolved' : 'active', this.room.id);
  }

  private async atomic<T>(fn: () => T): Promise<T> {
    const original = this.state;
    const previous = structuredClone(original);
    try {
      return this.transactions.mutate(fn);
    } catch (error) {
      for (const key of Object.keys(original) as Array<keyof GameState>) {
        if (!Object.hasOwn(previous, key)) delete original[key];
      }
      this.state = Object.assign(original, previous);
      throw error;
    }
  }

  private checkRunning(): void {
    if (this.state.phase === 'dissolved') throw new Error('房间已解散');
    if (this.state.paused) throw new Error('有本局参与者掉线，正在等待重连');
  }

  private isParticipant(userId: number): boolean {
    return this.state.bankerId === userId || this.state.bets.some((bet) => bet.userId === userId);
  }

  join(userId: number, username: string, role: RoomRole = 'player'): Promise<GameState> {
    return this.atomic(() => {
      if (this.state.phase === 'dissolved') throw new RoomError(410, '房间已解散');
      const existing = this.state.players[userId];
      const returning = existing && !existing.left;
      const fixedRole = userId === this.state.ownerId ? 'player' : returning ? existing.role ?? 'player' : role;
      this.state.players[userId] = { userId, username, connected: true, left: false, role: fixedRole, lastSeen: Date.now() };
      if (this.state.balanceMode === 'room-v2' && fixedRole === 'player' && userId !== this.state.ownerId) {
        (this.state.participantBalances ??= {})[userId] ??= 10000;
        (this.state.refillCount ??= {})[userId] ??= 0;
        (this.state.totalPrincipal ??= {})[userId] ??= 10000;
      }
      this.resumeFor(userId);
      audit(this.db, 'room.join', {}, this.state.id, userId);
      this.persist();
      return this.publicState(userId);
    });
  }

  disconnect(userId: number): Promise<void> {
    return this.atomic(() => {
      const player = this.state.players[userId];
      if (!player) return;
      player.connected = false;
      if (this.isParticipant(userId) && !player.left && !['waiting', 'settled', 'dissolved'].includes(this.state.phase)) {
        if (!this.state.paused) this.state.pausedAt = Date.now();
        this.state.paused = true;
        this.state.waitingFor = [...new Set([...this.state.waitingFor, userId])];
      }
      audit(this.db, 'room.disconnect', { paused: this.state.paused }, this.state.id, userId);
      this.persist();
    });
  }

  reconnect(userId: number, username: string): Promise<GameState> {
    const previous = this.state.players[userId];
    if (!previous || previous.left) return this.join(userId, username, previous?.role);
    return this.atomic(() => {
      Object.assign(previous, { username, connected: true, lastSeen: Date.now() });
      this.resumeFor(userId);
      audit(this.db, 'room.reconnect', { resumed: !this.state.paused }, this.state.id, userId);
      this.persist();
      return this.publicState(userId);
    });
  }

  async heartbeat(userId: number, now: number) {
    const member = this.state.players[userId];
    if (!member || member.left || this.state.phase === 'dissolved') return false;
    if (member.connected && member.lastSeen !== undefined && now - member.lastSeen < 10_000) return false;
    return this.atomic(() => {
      Object.assign(member, { connected: true, lastSeen: now });
      this.resumeFor(userId);
      this.persist();
      return true;
    });
  }

  private resumeFor(userId: number): void {
    this.state.waitingFor = this.state.waitingFor.filter((id) => id !== userId);
    this.state.paused = this.state.waitingFor.length > 0;
    if (!this.state.paused && this.state.pausedAt) {
      delete this.state.pausedAt;
    }
  }

  leave(userId: number): Promise<void> {
    return this.atomic(() => {
      const player = this.state.players[userId];
      if (!player) return;
      const roundInProgress = !['waiting', 'settled', 'dissolved'].includes(this.state.phase);
      if (this.state.bankerId === userId && (roundInProgress || this.state.bets.some((bet) => !bet.settled))) {
        throw new Error('牌局进行中庄家不能离开，请使用解散房间');
      }
      player.left = true;
      player.connected = false;
      this.resumeFor(userId);
      if (this.state.cutOwnerId === userId && this.state.phase === 'cutting' && !this.state.cutRank) {
        delete this.state.cutOwnerId;
        this.state.phase = 'cut_claim';
        this.state.phaseDeadline = Date.now() + positiveDuration('CUT_CLAIM_TIMEOUT_MS', 15_000);
      }
      for (const gate of GATES) {
        if (this.state.selectors[gate] === userId && !this.state.combinations[gate]) delete this.state.selectors[gate];
      }
      audit(this.db, 'room.leave', { effectiveBetsKept: true }, this.state.id, userId);
      this.persist();
    });
  }

  startGame(userId: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'waiting') throw new Error('当前牌局已经开始');
      if (!this.state.players[userId] || this.state.players[userId]!.left) throw new Error('请先进入房间');
      this.state.ownerId ??= userId;
      if (this.state.ownerId !== userId) throw new Error('只有房主庄家能开始游戏');
      this.state.bankerId = this.state.ownerId;
      this.state.bankerCandidates = [this.state.ownerId];
      this.state.phase = 'limit_setting';
      delete this.state.phaseDeadline;
      audit(this.db, 'game.started', { ownerFixedBanker: true }, this.state.id, userId);
      this.persist();
    });
  }

  volunteerBanker(userId: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (userId !== this.state.ownerId) throw new Error('房主固定为庄家，无需报名');
      throw new Error('房主已固定为庄家');
    });
  }

  chooseBanker(): Promise<number> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'banker_selection') throw new Error('当前不能重选庄家');
      if (!this.state.ownerId) throw new Error('房间缺少房主');
      this.state.bankerId = this.state.ownerId;
      this.state.bankerCandidates = [this.state.ownerId];
      this.state.phase = 'limit_setting';
      delete this.state.phaseDeadline;
      audit(this.db, 'banker.chosen', { bankerId: this.state.ownerId, ownerFixed: true }, this.state.id, this.state.ownerId);
      this.persist();
      return this.state.ownerId;
    });
  }

  setLimit(userId: number, limit: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'limit_setting' || this.state.bankerId !== userId) throw new Error('只有当前庄家能设置接注上限');
      if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('接注上限必须为正整数');
      this.state.limit = limit;
      this.state.phase = 'betting';
      audit(this.db, 'bet.limit_set', { limit }, this.state.id, userId);
      this.persist();
    });
  }

  placeBet(userId: number, gate: Gate, amount: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'betting') throw new Error('当前不在下注阶段');
      if (this.state.bankerId === userId) throw new Error('庄家不能下注');
      if (this.state.players[userId]?.role === 'spectator') throw new Error('旁观者不能参与牌局操作');
      if (!GATES.includes(gate) || !Number.isInteger(amount) || amount <= 0) throw new Error('下注门位或金额无效');
      if (!this.state.limit || this.state.totalBet + amount > this.state.limit) throw new Error('该下注会超过庄家累计接注上限');
      const user = this.db.prepare('SELECT username FROM users WHERE id=?').get(userId) as { username: string };
      const balanceAfter = this.changeBalance(userId, -amount);
      const existingBet = this.state.bets.find((bet) => bet.userId === userId && bet.gate === gate && !bet.settled);
      if (existingBet) {
        existingBet.amount += amount;
        this.db.prepare('UPDATE bets SET amount=amount+? WHERE game_id=? AND user_id=? AND gate=? AND settled=0').run(amount, this.state.id, userId, gate);
      } else {
        this.db.prepare('INSERT INTO bets(game_id,user_id,gate,amount) VALUES (?,?,?,?)').run(this.state.id, userId, gate, amount);
        this.state.bets.push({ userId, username: user.username, gate, amount, settled: false });
      }
      this.db.prepare('INSERT INTO ledger(user_id,game_id,type,amount,balance_after,detail_json) VALUES (?,?,?,?,?,?)')
        .run(userId, this.state.id, 'bet_locked', -amount, balanceAfter, JSON.stringify({ gate }));
      this.state.totalBet += amount;
      this.state.phaseDeadline ??= Date.now() + 60_000;
      audit(this.db, 'bet.placed', { gate, amount, totalBet: this.state.totalBet }, this.state.id, userId);
      this.persist();
    });
  }

  refillBeans(userId: number): Promise<void> {
    return this.atomic(() => {
      const state = this.state;
      if (state.balanceMode !== 'room-v2' || userId === state.ownerId) throw new Error('当前不能补领');
      const count = state.refillCount?.[userId] ?? 0;
      if (state.participantBalances?.[userId] !== 0 || count >= 2) throw new Error('仅余额为零时可补领，每房最多两次');
      (state.refillCount ??= {})[userId] = count + 1;
      (state.totalPrincipal ??= {})[userId] = (state.totalPrincipal?.[userId] ?? 10000) + 5000;
      this.credit(userId, 5000, 'refill_principal', { refillCount: count + 1 });
      this.persist();
    });
  }

  closeBetting(userId: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'betting' || this.state.bankerId !== userId) throw new Error('只有庄家能截止下注');
      if (!this.state.bets.length) throw new Error('至少需要一笔有效下注');
      this.state.deck = shuffle(createDeck());
      this.state.phase = 'cut_claim';
      this.state.phaseDeadline = Date.now() + positiveDuration('CUT_CLAIM_TIMEOUT_MS', 15_000);
      audit(this.db, 'bet.closed', { totalBet: this.state.totalBet }, this.state.id, userId);
      this.persist();
    });
  }

  claimCut(userId: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'cut_claim') throw new Error('切牌权已被抢到或当前不可抢');
      if (this.state.bankerId === userId) throw new Error('庄家不能抢切牌');
      if (!this.state.bets.some((bet) => bet.userId === userId)) throw new Error('只有有有效下注的闲家能抢切牌');
      this.state.cutOwnerId = userId;
      this.state.phase = 'cutting';
      this.state.phaseDeadline = Date.now() + 15_000;
      audit(this.db, 'cut.claimed', {}, this.state.id, userId);
      this.persist();
    });
  }

  cut(userId: number, cutIndex: number): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'cutting' || this.state.cutOwnerId !== userId) throw new Error('你没有切牌权');
      this.performCut(cutIndex, userId, false);
    });
  }

  autoCut(): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'cut_claim') throw new Error('当前不需要系统切牌');
      this.performCut(1 + secureIndex(31), undefined, true);
    });
  }

  private performCut(cutIndex: number, userId?: number, automatic = false, now = Date.now()): void {
    if (!Number.isInteger(cutIndex) || cutIndex < 1 || cutIndex >= this.state.deck.length) throw new Error('切牌位置无效');
    const cutCard = this.state.deck[cutIndex - 1]!;
    this.state.deck = [...this.state.deck.slice(cutIndex), ...this.state.deck.slice(0, cutIndex)];
    this.state.cutRank = cutCard.rank;
    this.state.firstPosition = firstPosition(cutCard.rank);
    this.state.phase = 'deal_choice';
    this.state.phaseDeadline = now + positiveDuration('DEAL_CHOICE_TIMEOUT_MS', 20_000);
    audit(this.db, 'cut.completed', { cutIndex, cutCard, firstPosition: this.state.firstPosition, automatic }, this.state.id, userId);
    this.persist();
  }

  chooseMode(userId: number, mode: 'normal' | 'cannon'): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'deal_choice' || this.state.bankerId !== userId) throw new Error('只有庄家能选择发牌模式');
      if (mode === 'cannon' && !canCannonAtCutRank(this.state.cutRank)) throw new Error('只有切牌点数为 5 或 9 时庄家才能打炮');
      this.state.mode = mode;
      if (mode === 'cannon') {
        this.dealTo('banker', 4);
        this.state.phase = 'banker_play';
        this.state.phaseDeadline = Date.now() + 30_000;
      } else {
        this.state.phaseDeadline = Date.now() + positiveDuration('DEAL_CHOICE_TIMEOUT_MS', 20_000);
      }
      audit(this.db, 'deal.mode', { mode }, this.state.id, userId);
      this.persist();
    });
  }

  dealRound(userId: number, amount: number, chooseNormal = false): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (chooseNormal) this.state.mode ??= 'normal';
      if (this.state.bankerId !== userId || this.state.mode !== 'normal' || this.state.phase !== 'deal_choice') throw new Error('当前不能选择普通发牌张数');
      const current = this.state.hands.banker.length;
      validateRoundDeal(current, amount);
      const start = POSITIONS.indexOf(this.state.firstPosition!);
      for (let offset = 0; offset < 4; offset += 1) this.dealTo(POSITIONS[(start + offset) % 4]!, amount);
      audit(this.db, 'deal.round', { amount, counts: Object.fromEntries(POSITIONS.map((p) => [p, this.state.hands[p].length])) }, this.state.id, userId);
      if (this.state.hands.banker.length === 4) {
        this.state.phase = 'gate_selection';
        this.state.phaseDeadline = Date.now() + 30_000;
      } else {
        this.state.phaseDeadline = Date.now() + positiveDuration('DEAL_CHOICE_TIMEOUT_MS', 20_000);
      }
      this.persist();
    });
  }

  autoDealRemaining(): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.mode !== 'normal' || this.state.phase !== 'deal_choice' || !this.state.bankerId) throw new Error('当前不能自动发牌');
      const remaining = 4 - this.state.hands.banker.length;
      const start = POSITIONS.indexOf(this.state.firstPosition!);
      for (let offset = 0; offset < 4; offset += 1) this.dealTo(POSITIONS[(start + offset) % 4]!, remaining);
      this.state.phase = 'gate_selection';
      this.state.phaseDeadline = Date.now() + 30_000;
      audit(this.db, 'deal.timeout_auto', { remaining }, this.state.id, this.state.bankerId);
      this.persist();
    });
  }

  runDueTimeout(now = Date.now()): Promise<boolean> {
    if (!this.state.phaseDeadline || this.state.phaseDeadline > now) return Promise.resolve(false);
    return this.atomic(() => {
      this.state.paused = false;
      this.state.waitingFor = [];
      delete this.state.pausedAt;
      if (this.state.phase === 'betting' && this.state.bets.length) {
        this.state.deck = shuffle(createDeck());
        this.state.phase = 'cut_claim';
        this.state.phaseDeadline = now + positiveDuration('CUT_CLAIM_TIMEOUT_MS', 15_000);
        audit(this.db, 'bet.closed', { totalBet: this.state.totalBet, automatic: true }, this.state.id, this.state.bankerId);
        this.persist();
        return true;
      }
      if (this.state.phase === 'banker_play' || this.state.phase === 'gate_selection') {
        const hand = (position: Position) => buildHand(this.state.hands[position], this.state.hands[position].slice(0, 2).map(card => card.id));
        this.state.combinations.banker ??= hand('banker');
        if (this.state.phase === 'banker_play') {
          for (const gate of ['chu', 'tian', 'mo'] as Gate[]) {
            this.dealTo(gate, 4);
            this.state.gateCardsRevealed[gate] = true;
          }
          this.state.phase = 'gate_selection';
          this.state.phaseDeadline = now + 30_000;
        } else {
          for (const gate of GATES) {
            if (this.state.bets.some(bet => bet.gate === gate)) this.state.combinations[gate] ??= hand(gate);
          }
          this.trySettle();
        }
        this.persist();
        return true;
      }
      if (this.state.phase === 'banker_selection') {
        const candidates = this.state.bankerCandidates.filter((id) => this.state.players[id]?.connected && !this.state.players[id]?.left);
        if (!candidates.length) { delete this.state.phaseDeadline; return false; }
        const bankerId = this.state.ownerId ?? candidates[0]!;
        this.state.bankerId = bankerId;
        this.state.phase = 'limit_setting';
        delete this.state.phaseDeadline;
        audit(this.db, 'banker.chosen', { candidates, bankerId, random: true, automatic: true }, this.state.id, bankerId);
        this.persist();
        return true;
      }
      if (this.state.phase === 'cut_claim' || this.state.phase === 'cutting') {
        this.performCut(this.state.deck[0]!.rank, undefined, true, now);
        return true;
      }
      if (this.state.phase === 'deal_choice') {
        this.state.mode ??= 'normal';
        if (this.state.mode !== 'normal') return false;
        const remaining = 4 - this.state.hands.banker.length;
        const start = POSITIONS.indexOf(this.state.firstPosition!);
        for (let offset = 0; offset < 4; offset += 1) this.dealTo(POSITIONS[(start + offset) % 4]!, remaining);
        this.state.phase = 'gate_selection';
        this.state.phaseDeadline = now + 30_000;
        audit(this.db, 'deal.timeout_auto', { remaining }, this.state.id, this.state.bankerId);
        this.persist();
        return true;
      }
      return false;
    });
  }

  private dealTo(position: Position, amount: number): void {
    if (this.state.hands[position].length + amount > 4) throw new Error('发牌不能超过四张');
    const cards = this.state.deck.slice(this.state.cursor, this.state.cursor + amount);
    if (cards.length !== amount) throw new Error('牌堆剩余牌数不足');
    this.state.hands[position].push(...cards);
    this.state.cursor += amount;
  }

  submitCombination(userId: number, position: Position, firstPairIds: string[]): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (position === 'banker') {
        const canArrangeBanker = this.state.bankerId === userId
          && (this.state.phase === 'banker_play' || (this.state.mode === 'normal' && this.state.phase === 'gate_selection'));
        if (!canArrangeBanker) throw new Error('当前不能提交庄家组合');
        if (this.state.combinations.banker) throw new Error('庄家组合已经锁定，不能修改');
        this.state.combinations.banker = buildHand(this.state.hands.banker, firstPairIds);
        if (this.state.mode === 'cannon') {
          for (const positionToDeal of ['chu', 'tian', 'mo'] as Gate[]) {
            this.dealTo(positionToDeal, 4);
            this.state.gateCardsRevealed[positionToDeal] = true;
          }
          this.state.phase = 'gate_selection';
          this.state.phaseDeadline = Date.now() + 30_000;
        }
      } else {
        if (this.state.phase !== 'gate_selection' || this.state.selectors[position] !== userId) throw new Error('你不是该门选牌人');
        if (this.state.combinations[position]) throw new Error('该门组合已经锁定');
        this.state.combinations[position] = buildHand(this.state.hands[position], firstPairIds);
        this.state.gateCardsRevealed[position] = true;
      }
      audit(this.db, 'cards.combination_locked', { position, firstPairIds, bankerHidden: position === 'banker' }, this.state.id, userId);
      this.trySettle();
      this.persist();
    });
  }

  claimSelector(userId: number, gate: Gate): Promise<void> {
    return this.atomic(() => {
      this.checkRunning();
      if (this.state.phase !== 'gate_selection') throw new Error('当前不能抢选牌');
      if (!GATES.includes(gate) || !this.state.bets.some((bet) => bet.userId === userId && bet.gate === gate)) throw new Error('只有在该门有有效下注的玩家能抢选牌');
      if (this.state.selectors[gate]) throw new Error('该门选牌权已被抢到');
      this.state.selectors[gate] = userId;
      audit(this.db, 'selector.claimed', { gate }, this.state.id, userId);
      this.persist();
    });
  }

  private trySettle(): void {
    const activeGates = GATES.filter((gate) => this.state.bets.some((bet) => bet.gate === gate));
    if (!this.state.combinations.banker || !activeGates.every((gate) => this.state.combinations[gate])) return;
    this.db.transaction(() => {
      for (const gate of activeGates) {
        this.state.results[gate] = compareGateToBanker(this.state.combinations[gate]!, this.state.combinations.banker!);
      }
      for (const bet of this.state.bets) {
        const dbBet = this.db.prepare('SELECT id,settled FROM bets WHERE game_id=? AND user_id=? AND gate=?').get(this.state.id, bet.userId, bet.gate) as { id: number; settled: number };
        if (dbBet.settled) continue;
        const result = this.state.results[bet.gate]!;
        if (result === 'gate') {
          this.credit(bet.userId, bet.amount * 2, 'bet_return_and_win', { gate: bet.gate, principal: bet.amount, net: bet.amount });
          this.state.bankerNet -= bet.amount;
        } else if (result === 'banker') {
          this.state.bankerNet += bet.amount;
        } else {
          this.credit(bet.userId, bet.amount, 'bet_return_draw', { gate: bet.gate, principal: bet.amount, net: 0 });
        }
        const betResult = result === 'gate' ? 'win' : result === 'banker' ? 'loss' : 'draw';
        const net = result === 'gate' ? bet.amount : result === 'banker' ? -bet.amount : 0;
        this.db.prepare('UPDATE bets SET settled=1,result=?,net=? WHERE id=?').run(betResult, net, dbBet.id);
        bet.settled = true;
      }
      this.state.bankerRevealed = true;
      for (const gate of activeGates) this.state.gateCardsRevealed[gate] = true;
      this.state.phase = 'settled';
      delete this.state.phaseDeadline;
      audit(this.db, 'game.settled', { results: this.state.results, noCommission: true }, this.state.id);
    })();
  }

  private changeBalance(userId: number, amount: number): number {
    if (this.state.balanceMode === 'room-v2') {
      const current = this.state.participantBalances?.[userId];
      if (current === undefined || !Number.isSafeInteger(current + amount) || current + amount < 0) throw new Error('欢乐豆余额不足');
      this.state.participantBalances![userId] = current + amount;
      return current + amount;
    }
    const update = this.db.prepare('UPDATE users SET balance=balance+? WHERE id=? AND balance+?>=0').run(amount, userId, amount);
    if (update.changes !== 1) throw new Error('欢乐豆余额不足');
    return (this.db.prepare('SELECT balance FROM users WHERE id=?').get(userId) as { balance: number }).balance;
  }

  private credit(userId: number, amount: number, type: string, detail: unknown): void {
    const balance = this.changeBalance(userId, amount);
    this.db.prepare('INSERT INTO ledger(user_id,game_id,type,amount,balance_after,detail_json) VALUES (?,?,?,?,?,?)')
      .run(userId, this.state.id, type, amount, balance, JSON.stringify(detail));
  }

  nextRound(userId: number): Promise<void> {
    return this.atomic(() => {
      if (this.state.phase !== 'settled' || this.state.bankerId !== userId) throw new Error('只有庄家能开始下一局');
      const oldPlayers = this.state.players;
      const completedState = structuredClone(this.state);
      this.db.prepare("UPDATE games SET state_json=?,status='completed',updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(JSON.stringify(completedState), this.state.id);
      const next = this.newState(0);
      next.round = this.state.round + 1;
      next.bankerNet = this.state.bankerNet;
      next.balanceMode = this.state.balanceMode;
      next.participantBalances = this.state.participantBalances;
      next.refillCount = this.state.refillCount;
      next.totalPrincipal = this.state.totalPrincipal;
      next.players = oldPlayers;
      next.ownerId = this.state.ownerId;
      next.bankerId = this.state.bankerId;
      next.bankerCandidates = [...this.state.bankerCandidates];
      next.phase = 'waiting';
      const result = this.db.prepare("INSERT INTO games(room_id,round_no,state_json,status) VALUES (?,?,?, 'active')")
        .run(this.room.id, next.round, JSON.stringify(next));
      next.id = Number(result.lastInsertRowid);
      this.state = next;
      audit(this.db, 'game.next_round', { round: next.round }, next.id, userId);
      this.persist();
    });
  }

  dissolve(userId: number): Promise<void> {
    return this.atomic(() => {
      if (this.state.ownerId !== userId) throw new RoomError(403, '只有房主能解散房间');
      if (this.state.bets.some((bet) => !bet.settled)) throw new RoomError(409, '本局仍有未结算下注，完成结算后才能解散房间');
      this.state.participantStats = participantStats(this.db, this.state);
      this.state.phase = 'dissolved';
      this.state.paused = false;
      delete this.state.phaseDeadline;
      for (const member of Object.values(this.state.players)) Object.assign(member, { left: true, connected: false });
      audit(this.db, 'room.dissolved', {}, this.state.id, userId);
      this.persist();
    });
  }

  publicState(viewerId?: number): GameState {
    const result = structuredClone(this.state);
    const isBanker = viewerId === this.state.bankerId;
    const spectator = viewerId !== undefined && this.state.players[viewerId]?.role === 'spectator';
    if (spectator || (!this.state.bankerRevealed && !isBanker)) {
      result.hands.banker = hiddenCards(this.state.hands.banker, 'banker');
      delete result.combinations.banker;
    }
    for (const gate of GATES) {
      const hideGatesFromBanker = isBanker && this.state.mode === 'normal' && !this.state.combinations.banker;
      if (spectator || hideGatesFromBanker) {
        result.hands[gate] = hiddenCards(this.state.hands[gate], gate);
        delete result.combinations[gate];
      }
    }
    result.deck = [];
    return result;
  }
}

function hiddenCards(cards: Card[], position: Position): Card[] {
  return cards.map((_, index) => ({ id: `hidden-${position}-${index}`, rank: 0, suit: 'spade' }));
}

function positiveDuration(name: string, fallback: number): number {
  const parsed = Number(process.env[name] ?? fallback);
  return Number.isSafeInteger(parsed) && parsed >= 100 ? parsed : fallback;
}
