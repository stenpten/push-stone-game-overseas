import { randomInt } from 'node:crypto';
import type { NiuniuConfig, RoomAction, RoomSnapshot } from '../../roomTypes.js';
import { evaluateHand, settlePair, shuffleDeck, type Card, type Hand } from './rules.js';

export const PHASE_MS = 15_000;
const PRESENCE_MS = 45_000;
export const labels = {
  waiting: '等待准备', grab_banker: '抢庄', player_bet: '闲家下注', show_cards: '亮牌', settled: '本局结算', dissolved: '房间已解散',
};
export type NiuniuPhase = keyof typeof labels;

interface Seat {
  cards: Card[];
  grabMultiplier?: number;
  betMultiplier?: NiuniuConfig['betMultipliers'][number];
  shown?: boolean;
  hand?: Hand;
}
export interface NiuniuRound {
  seats: Record<string, Seat>;
  deck?: Card[];
  bankerCandidates?: number[];
  bankerId?: number;
  bankerMultiplier?: number;
  pairs?: Array<{ playerId: string; winnerId: string; amount: number }>;
  results?: Array<{ userId: string; net: number }>;
}
export interface NiuniuGame extends RoomSnapshot {
  phase: NiuniuPhase;
  lastRound?: NiuniuRound;
  participantBalances: Record<string, number>;
  ready?: Record<string, boolean>;
  roundsPlayed?: Record<string, number>;
  completedRounds?: number;
  dissolvedAt?: number;
  participantStats?: ReturnType<typeof summarize>;
}

export class NiuniuError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function isOnline(member: RoomSnapshot['players'][string], now: number) {
  return !member.left && member.connected && (member.lastSeen === undefined || now - member.lastSeen < PRESENCE_MS);
}

export function touchPresence(game: Pick<NiuniuGame, 'players' | 'ready'>, userId: number, now: number) {
  const member = game.players[userId];
  if (!member || member.left) return false;
  if (member.connected && member.lastSeen !== undefined && now - member.lastSeen < 10_000) return false;
  // A reconnect after the presence window requires a fresh ready action.
  if (!isOnline(member, now)) delete game.ready?.[userId];
  Object.assign(member, { connected: true, lastSeen: now });
  return true;
}

export function phase(game: NiuniuGame) { return { phase: game.phase, phaseLabel: labels[game.phase] }; }

function eligible(game: NiuniuGame, now: number) {
  return Object.values(game.players).filter(member => member.role === 'player' && isOnline(member, now));
}

function seats(game: NiuniuGame) { return Object.entries(game.lastRound!.seats); }

function transition(game: NiuniuGame, next: NiuniuPhase, now: number) {
  game.phase = next;
  game.phaseDeadline = now + PHASE_MS;
}

function startIfReady(game: NiuniuGame, config: NiuniuConfig, now: number, ready = game.ready) {
  const members = eligible(game, now);
  if (members.length < 2 || members.some(member => !ready?.[member.userId])) return false;

  // Reserve enough safe integer range for every possible result before dealing.
  const maxHandMultiplier = config.enableSpecialHands ? 8 : 3;
  const pairLimit = BigInt(config.baseScore) * BigInt(config.maxGrabMultiplier * Math.max(...config.betMultipliers) * maxHandMultiplier);
  const roundLimit = pairLimit * BigInt(members.length - 1);
  if (members.some(member => BigInt(Math.abs(game.participantBalances[member.userId] ?? 0)) + roundLimit > BigInt(Number.MAX_SAFE_INTEGER))) {
    throw new NiuniuError(409, '房间底分或累计盈亏超出安全记账范围');
  }
  const deck = shuffleDeck();
  game.lastRound = {
    seats: Object.fromEntries(members.map(member => [member.userId, { cards: deck.splice(0, 5) }])),
  };
  if (game.phase === 'settled') game.round++;
  delete game.bankerId;
  game.bets = [];
  game.totalBet = 0;
  transition(game, 'grab_banker', now);
  return true;
}

function chooseBanker(game: NiuniuGame, now: number) {
  const highest = Math.max(...seats(game).map(([, seat]) => seat.grabMultiplier!));
  const candidates = seats(game).filter(([, seat]) => seat.grabMultiplier === highest).map(([id]) => Number(id));
  game.bankerId = candidates[randomInt(candidates.length)]!;
  game.lastRound!.bankerId = game.bankerId;
  game.lastRound!.bankerCandidates = candidates;
  game.lastRound!.bankerMultiplier = highest || 1;
  transition(game, 'player_bet', now);
}

function revealHands(game: NiuniuGame, config: NiuniuConfig, now: number) {
  const round = game.lastRound!;
  for (const [, seat] of seats(game)) {
    if (seat.cards.length === 4) seat.cards.push(round.deck!.shift()!);
    seat.hand = evaluateHand(seat.cards, config.enableSpecialHands);
  }
  delete round.deck;
  transition(game, 'show_cards', now);
}

function settle(game: NiuniuGame, config: NiuniuConfig) {
  const round = game.lastRound!;
  round.bankerId ??= game.bankerId; // Pre-migration hands only stored it on the game.
  const bankerId = String(round.bankerId);
  if (!round.seats[bankerId] || !Number.isSafeInteger(round.bankerMultiplier)) throw new NiuniuError(409, '本局庄家数据异常');
  const banker = round.seats[bankerId]!;
  let bankerNet = 0;
  round.pairs = [];
  round.results = [];
  for (const [id, seat] of seats(game)) {
    if (id === bankerId) continue;
    const { playerWins, amount, net } = settlePair(banker.hand!, seat.hand!, config.baseScore, round.bankerMultiplier!, seat.betMultiplier!);
    round.pairs.push({ playerId: id, winnerId: playerWins ? id : bankerId, amount });
    round.results.push({ userId: id, net });
    bankerNet -= net;
  }
  round.results.push({ userId: bankerId, net: bankerNet });
  if (round.results.some(({ userId, net }) => !Number.isSafeInteger(net) || !Number.isSafeInteger((game.participantBalances[userId] ?? 0) + net)) ||
      round.results.reduce((sum, result) => sum + BigInt(result.net), 0n) !== 0n) {
    throw new NiuniuError(409, '本局结算金额异常');
  }
  const played = game.roundsPlayed ??= {};
  for (const { userId, net } of round.results) {
    game.participantBalances[userId] = (game.participantBalances[userId] ?? 0) + net;
    played[userId] = (played[userId] ?? 0) + 1;
  }
  game.completedRounds = (game.completedRounds ?? 0) + 1;
  game.phase = 'settled';
  delete game.phaseDeadline;
  game.ready = {};
}

export function advance(game: NiuniuGame, config: NiuniuConfig, now: number) {
  let changed = false;
  for (const member of Object.values(game.players)) {
    if (member.connected && !isOnline(member, now)) {
      member.connected = false;
      delete game.ready?.[member.userId];
      changed = true;
    }
  }
  if (!game.phaseDeadline && (game.phase === 'waiting' || game.phase === 'settled')) {
    try {
      return startIfReady(game, config, now) || changed;
    } catch (error) {
      if (error instanceof NiuniuError) return changed;
      throw error;
    }
  }
  while (game.phaseDeadline !== undefined && game.phaseDeadline <= now) {
    const deadline = game.phaseDeadline;
    if (game.phase === 'grab_banker') {
      for (const [, seat] of seats(game)) seat.grabMultiplier ??= 0;
      chooseBanker(game, deadline);
    } else if (game.phase === 'player_bet') {
      for (const [id, seat] of seats(game)) {
        if (Number(id) !== (game.lastRound!.bankerId ?? game.bankerId)) seat.betMultiplier ??= Math.min(...config.betMultipliers) as Seat['betMultiplier'];
      }
      revealHands(game, config, deadline);
    } else if (game.phase === 'show_cards') {
      for (const [, seat] of seats(game)) seat.shown = true;
      settle(game, config);
    } else break;
    changed = true;
  }
  return changed;
}

export function play(game: NiuniuGame, config: NiuniuConfig, userId: number, action: RoomAction, now: number) {
  const { type, payload } = action;
  if (payload.round !== undefined && payload.round !== game.round) throw new NiuniuError(409, '本局已结束，请刷新牌桌');
  if (type === 'PLAYER_READY' && (game.phase === 'waiting' || game.phase === 'settled')) {
    if (payload.ready !== undefined && typeof payload.ready !== 'boolean') throw new NiuniuError(400, '准备状态无效');
    const ready = { ...game.ready, [userId]: payload.ready ?? !game.ready?.[userId] };
    startIfReady(game, config, now, ready);
    game.ready = ready;
    return;
  }

  const seat = game.lastRound?.seats[userId];
  if (!seat) throw new NiuniuError(409, '当前阶段无法执行此操作');
  const multiplier = payload.multiplier;
  if (type === 'NN_GRAB_BANKER' && game.phase === 'grab_banker' && seat.grabMultiplier === undefined) {
    if (typeof multiplier !== 'number' || !Number.isInteger(multiplier) || multiplier < 0 || multiplier > config.maxGrabMultiplier) {
      throw new NiuniuError(400, '抢庄倍数无效');
    }
    seat.grabMultiplier = multiplier;
    if (seats(game).every(([, entry]) => entry.grabMultiplier !== undefined)) chooseBanker(game, now);
  } else if (type === 'NN_BET' && game.phase === 'player_bet' && userId !== (game.lastRound!.bankerId ?? game.bankerId) && seat.betMultiplier === undefined) {
    const valid = config.betMultipliers.find(value => value === multiplier);
    if (valid === undefined) throw new NiuniuError(400, '下注倍数无效');
    seat.betMultiplier = valid;
    if (seats(game).every(([id, entry]) => Number(id) === (game.lastRound!.bankerId ?? game.bankerId) || entry.betMultiplier !== undefined)) revealHands(game, config, now);
  } else if ((type === 'NN_SHOW' || type === 'NN_SHOW_CARDS') && game.phase === 'show_cards' && !seat.shown) {
    seat.shown = true;
    if (seats(game).every(([, entry]) => entry.shown)) settle(game, config);
  } else throw new NiuniuError(409, '当前阶段无法执行此操作');
}

export function summarize(game: NiuniuGame) {
  const entries = Object.entries(game.participantBalances).map(([id, net]) => ({
    userId: id, name: game.players[id]?.username ?? id, role: 'player' as const, net, balance: net, finalBalance: net,
    totalPrincipal: 0, refillCount: 0, totalBet: 0, roundsPlayed: game.roundsPlayed?.[id] ?? 0,
  }));
  if (entries.reduce((sum, entry) => sum + BigInt(entry.net), 0n) !== 0n) throw new NiuniuError(409, '房间账本不平衡');
  return entries.sort((a, b) => b.net - a.net);
}
