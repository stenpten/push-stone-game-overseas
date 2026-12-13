import type { RoomAction, RoomMember, RoomSnapshot, ZhajinhuaConfig } from '../../roomTypes.js';
import { isOnline } from '../niuniu/engine.js';
import { callCost, compareCost, evaluateHand, hasBonus, initiatorWins, raisedUnit, showdownWinners, shuffleDeck, splitPot, type Card, type Hand } from './rules.js';

export const TURN_MS = 30_000;
export const labels = { waiting: '等待准备', betting_turn: '轮流下注', settled: '本局结算', dissolved: '房间已解散' };
type Phase = keyof typeof labels;
type SeatStatus = 'active' | 'folded' | 'compared_out';
type Action = 'look' | 'call' | 'raise' | 'compare' | 'fold' | 'timeout' | 'leave';

interface Seat {
  cards: Card[];
  hand: Hand;
  contribution: number;
  hasLooked: boolean;
  status: SeatStatus;
  firstRoundBlind?: boolean;
  compared?: boolean;
  revealed?: boolean;
}

interface PublicAction {
  type: Action;
  playerId: string;
  amount?: number;
  targetId?: string;
  loserId?: string;
}

interface RoundResult {
  userId: string;
  net: number;
  contribution: number;
  potAward: number;
  bonusReceived: number;
  bonusPaid: number;
  bonusNet: number;
}

export interface ZhajinhuaRound {
  seats: Record<string, Seat>;
  order: number[];
  firstPlayerId: number;
  turnPlayerId?: number;
  turnNumber: number;
  bettingRound: number;
  currentUnit: number;
  pending: number[];
  actionSeq: number;
  actions: (PublicAction & { actionId: number })[];
  endReason?: 'last_player' | 'showdown';
  winnerIds?: string[];
  bonusIds?: string[];
  results?: RoundResult[];
}

export interface ZhajinhuaGame extends RoomSnapshot {
  phase: Phase;
  lastRound?: ZhajinhuaRound;
  participantBalances: Record<string, number>;
  ready?: Record<string, boolean>;
  roundsPlayed?: Record<string, number>;
  completedRounds?: number;
  dissolvedAt?: number;
  participantStats?: ReturnType<typeof summarize>;
}

export class ZhajinhuaError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function orderedMembers(members: RoomMember[]) {
  return members.sort((a, b) => (a.seatNumber ?? Infinity) - (b.seatNumber ?? Infinity) || a.userId - b.userId);
}

export function assignSeats(game: Pick<ZhajinhuaGame, 'players'>) {
  const members = orderedMembers(Object.values(game.players));
  let next = Math.max(0, ...members.map(member => member.seatNumber ?? 0));
  for (const member of members) {
    if (member.seatNumber === undefined && (member.role === 'player' || member.pendingSeat)) member.seatNumber = ++next;
  }
}

export function phase(game: ZhajinhuaGame) { return { phase: game.phase, phaseLabel: labels[game.phase] }; }

const safe = BigInt(Number.MAX_SAFE_INTEGER);

function verifyRange(game: ZhajinhuaGame, config: ZhajinhuaConfig, order: number[], pot: bigint, added: (id: number) => number, opening: boolean) {
  const maxBonus = BigInt(config.bonusAmount) * BigInt(order.length - 1);
  if (pot > safe || order.some(id => {
    const amount = BigInt(added(id));
    const balance = BigInt(game.participantBalances[id] ?? 0) - amount;
    const contribution = (opening ? 0n : BigInt(game.lastRound!.seats[id]!.contribution)) + amount;
    return balance - maxBonus < -safe || balance + pot + maxBonus > safe
      || contribution + maxBonus > safe || pot - contribution + maxBonus > safe;
  })) throw new ZhajinhuaError(409, '本局下注或喜钱超出安全记账范围');
}

function startIfReady(game: ZhajinhuaGame, config: ZhajinhuaConfig, now: number, ready = game.ready) {
  const members = orderedMembers(Object.values(game.players));
  const eligible = members.filter(member => member.role === 'player' && isOnline(member, now));
  if (eligible.length < 2 || eligible.some(member => !ready?.[member.userId])) return false;
  const order = eligible.map(member => member.userId);
  const priorSeat = members.findIndex(member => member.userId === game.lastRound?.firstPlayerId);
  const nextFirst = [...members.slice(priorSeat + 1), ...members.slice(0, priorSeat + 1)].find(member => order.includes(member.userId))!;
  const firstPlayerId = nextFirst.userId;
  const pot = BigInt(config.baseScore) * BigInt(order.length);
  verifyRange(game, config, order, pot, () => config.baseScore, true);

  const deck = shuffleDeck();
  game.lastRound = {
    order, firstPlayerId, turnPlayerId: firstPlayerId, turnNumber: 1, bettingRound: 1, currentUnit: config.baseScore,
    pending: [...order], actionSeq: 0, actions: [],
    seats: Object.fromEntries(order.map(id => {
      const cards = deck.splice(0, 3);
      game.participantBalances[id] = (game.participantBalances[id] ?? 0) - config.baseScore;
      return [id, { cards, hand: evaluateHand(cards, config.enableDiLong), contribution: config.baseScore, hasLooked: false, status: 'active' }];
    })),
  };
  game.totalBet = Number(pot);
  game.bets = [];
  if (game.phase === 'settled') game.round++;
  game.phase = 'betting_turn';
  game.phaseDeadline = now + TURN_MS;
  game.ready = {};
  return true;
}

function record(round: ZhajinhuaRound, event: PublicAction) {
  round.actionSeq ??= round.actions.length;
  round.actions.push({ ...event, actionId: ++round.actionSeq });
  if (round.actions.length > 20) round.actions.shift();
}

function alive(round: ZhajinhuaRound) {
  return round.order.filter(id => round.seats[id]!.status === 'active');
}

function settle(game: ZhajinhuaGame, config: ZhajinhuaConfig, remaining: number[], endReason: NonNullable<ZhajinhuaRound['endReason']>) {
  const round = game.lastRound!;
  const start = round.order.indexOf(round.firstPlayerId);
  const clockwise = [...round.order.slice(start), ...round.order.slice(0, start)].filter(id => remaining.includes(id));
  const winners = endReason === 'last_player' ? clockwise
    : showdownWinners(clockwise.map(id => round.seats[id]!.hand), config.special235BeatsLeopard).map(index => clockwise[index]!);
  const payouts = splitPot(game.totalBet, winners.length);
  const bonusIds = round.order.filter(id => hasBonus(round.seats[id]!.hand, round.seats[id]!.firstRoundBlind, config.bonusAmount));
  const results = round.order.map(id => {
    const seat = round.seats[id]!;
    const hasJoy = bonusIds.includes(id);
    const potAward = payouts[winners.indexOf(id)] ?? 0;
    const bonusReceived = hasJoy ? config.bonusAmount * (round.order.length - 1) : 0;
    const bonusPaid = config.bonusAmount * (bonusIds.length - Number(hasJoy));
    const bonusNet = bonusReceived - bonusPaid;
    const net = potAward - seat.contribution + bonusNet;
    return { userId: String(id), net, contribution: seat.contribution, potAward, bonusReceived, bonusPaid, bonusNet };
  });
  if (results.reduce((sum, result) => sum + BigInt(result.net), 0n) !== 0n) throw new Error('本局账本不平衡');

  const played = game.roundsPlayed ??= {};
  for (const result of results) {
    const id = Number(result.userId);
    const seat = round.seats[id]!;
    seat.revealed = winners.includes(id) || seat.compared === true || bonusIds.includes(id) ||
      (endReason === 'showdown' && remaining.includes(id));
    game.participantBalances[id] = game.participantBalances[id]! + result.potAward + result.bonusNet;
    played[id] = (played[id] ?? 0) + 1;
  }
  Object.assign(round, { results, endReason, winnerIds: winners.map(String), bonusIds: bonusIds.map(String), pending: [] });
  delete round.turnPlayerId;
  game.completedRounds = (game.completedRounds ?? 0) + 1;
  game.phase = 'settled';
  delete game.phaseDeadline;
  game.ready = {};
}

function finishAction(game: ZhajinhuaGame, config: ZhajinhuaConfig, userId: number, now: number) {
  const round = game.lastRound!;
  const seat = round.seats[userId]!;
  if (round.bettingRound === 1 && round.pending.includes(userId)) seat.firstRoundBlind = !seat.hasLooked;
  const remaining = alive(round);
  round.pending = round.pending.filter(id => id !== userId && remaining.includes(id));
  if (remaining.length === 1) return settle(game, config, remaining, 'last_player');
  if (round.pending.length === 0) {
    if (config.maxRounds !== null && round.bettingRound >= config.maxRounds) return settle(game, config, remaining, 'showdown');
    round.bettingRound++;
    round.pending = remaining;
  }
  if (userId !== round.turnPlayerId) return;
  const index = round.order.indexOf(userId);
  round.turnPlayerId = [...round.order.slice(index + 1), ...round.order.slice(0, index + 1)].find(id => round.pending.includes(id))!;
  round.turnNumber++;
  game.phaseDeadline = now + TURN_MS;
}

function fold(game: ZhajinhuaGame, config: ZhajinhuaConfig, userId: number, now: number, type: 'fold' | 'timeout' | 'leave') {
  const round = game.lastRound!;
  round.seats[userId]!.status = 'folded';
  record(round, { type, playerId: String(userId) });
  finishAction(game, config, userId, now);
}

export function leave(game: ZhajinhuaGame, config: ZhajinhuaConfig, userId: number, now: number) {
  if (game.phase === 'betting_turn' && game.lastRound?.seats[userId]?.status === 'active') fold(game, config, userId, now, 'leave');
  Object.assign(game.players[userId]!, { left: game.ownerId !== userId, connected: false, lastSeen: now, pendingSeat: false });
  delete game.ready?.[userId];
}

export function advance(game: ZhajinhuaGame, config: ZhajinhuaConfig, now: number) {
  let changed = false;
  for (const member of Object.values(game.players)) {
    if (member.connected && !isOnline(member, now)) {
      member.connected = false;
      delete game.ready?.[member.userId];
      changed = true;
    }
  }
  if (game.phase === 'waiting' || game.phase === 'settled') {
    try {
      return startIfReady(game, config, now) || changed;
    } catch (error) {
      if (error instanceof ZhajinhuaError) return changed;
      throw error;
    }
  }
  while (game.phase === 'betting_turn' && game.phaseDeadline !== undefined && game.phaseDeadline <= now) {
    fold(game, config, game.lastRound!.turnPlayerId!, game.phaseDeadline, 'timeout');
    changed = true;
  }
  return changed;
}

export function play(game: ZhajinhuaGame, config: ZhajinhuaConfig, userId: number, action: RoomAction, now: number) {
  const { type, payload } = action;
  if (payload.round !== undefined && payload.round !== game.round) throw new ZhajinhuaError(409, '本局已结束，请刷新牌桌');
  if (type === 'PLAYER_READY' && (game.phase === 'waiting' || game.phase === 'settled')) {
    if (payload.ready !== undefined && typeof payload.ready !== 'boolean') throw new ZhajinhuaError(400, '准备状态无效');
    const ready = { ...game.ready, [userId]: payload.ready ?? !game.ready?.[userId] };
    if (!startIfReady(game, config, now, ready)) game.ready = ready;
    return;
  }

  const round = game.lastRound;
  const seat = round?.seats[userId];
  if (game.phase !== 'betting_turn' || !round || seat?.status !== 'active') throw new ZhajinhuaError(409, '当前阶段无法执行此操作');
  const playerId = String(userId);
  if (type === 'ZJH_LOOK') {
    if (!seat.hasLooked) {
      seat.hasLooked = true;
      record(round, { type: 'look', playerId });
    }
    return;
  }
  if (round.turnPlayerId !== userId || (payload.turnNumber !== undefined && payload.turnNumber !== round.turnNumber)) {
    throw new ZhajinhuaError(409, '当前行动已变更，请刷新牌桌');
  }
  if (type === 'ZJH_FOLD') return fold(game, config, userId, now, 'fold');

  let nextUnit = round.currentUnit;
  let event: PublicAction;
  let target: Seat | undefined;
  let loser: Seat | undefined;
  if (type === 'ZJH_CALL') {
    if (config.maxSingleBet !== null && callCost(nextUnit, seat.hasLooked) > config.maxSingleBet) throw new ZhajinhuaError(400, '跟注超出单注上限');
    event = { type: 'call', playerId, amount: callCost(nextUnit, seat.hasLooked) };
  } else if (type === 'ZJH_RAISE') {
    const unit = raisedUnit(payload.amount, nextUnit, seat.hasLooked, config.maxSingleBet);
    if (unit === null || (config.maxSingleBet !== null && unit * 2 > config.maxSingleBet)) throw new ZhajinhuaError(400, '加注须高于跟注额，且在单注上限内');
    nextUnit = unit;
    event = { type: 'raise', playerId, amount: payload.amount as number };
  } else if (type === 'ZJH_COMPARE') {
    if (round.bettingRound === 1) throw new ZhajinhuaError(409, '满 1 轮后才可比牌');
    const targetId = round.order.find(id => payload.targetId === id || payload.targetId === String(id));
    target = targetId === undefined ? undefined : round.seats[targetId];
    if (targetId === userId || target?.status !== 'active') throw new ZhajinhuaError(400, '请选择仍在局中的其他玩家');
    const wins = initiatorWins(seat.hand, target.hand, config.special235BeatsLeopard);
    loser = wins ? target : seat;
    event = { type: 'compare', playerId, targetId: String(targetId), loserId: wins ? String(targetId) : playerId, amount: compareCost(nextUnit, seat.hasLooked) };
  } else throw new ZhajinhuaError(400, '无效游戏操作');

  const amount = event.amount!;
  if (!Number.isSafeInteger(amount)) throw new ZhajinhuaError(409, '本次下注超出安全整数范围');
  const pot = BigInt(game.totalBet) + BigInt(amount);
  verifyRange(game, config, round.order, pot, id => id === userId ? amount : 0, false);
  game.totalBet = Number(pot);
  game.participantBalances[userId]! -= amount;
  seat.contribution += amount;
  round.currentUnit = nextUnit;
  if (target && loser) {
    seat.compared = target.compared = true;
    loser.status = 'compared_out';
  }
  record(round, event);
  finishAction(game, config, userId, now);
}

export function summarize(game: ZhajinhuaGame) {
  const entries = Object.entries(game.participantBalances).map(([userId, net]) => ({
    userId, name: game.players[userId]?.username ?? userId, role: 'player' as const, net, balance: net, finalBalance: net,
    totalPrincipal: 0, refillCount: 0, totalBet: 0, roundsPlayed: game.roundsPlayed?.[userId] ?? 0,
  }));
  if (entries.reduce((sum, entry) => sum + BigInt(entry.net), 0n) !== 0n) throw new ZhajinhuaError(409, '房间账本不平衡');
  return entries.sort((a, b) => b.net - a.net);
}
