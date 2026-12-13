import { isOnline } from './modes/niuniu/engine.js';
import { getMode } from './modes/registry.js';
import { evaluateHand as evaluateNiuniu } from './modes/niuniu/rules.js';
import { evaluateHand as evaluateZhajinhua } from './modes/zhajinhua/rules.js';

const GAME_LABELS = { push_stone: '推大十', zhajinhua: '炸金花', niuniu: '抢庄牛牛' };
const ZHAJINHUA_LABELS = {
  high_card: '散牌', pair: '对子', straight: '顺子', flush: '金花', straight_flush: '顺金', leopard: '豹子',
};
const NIUNIU_LABELS = [
  '无牛', '牛一', '牛二', '牛三', '牛四', '牛五', '牛六', '牛七', '牛八', '牛九', '牛牛',
  '顺子牛', '五花牛', '同花牛', '葫芦牛', '炸弹牛', '五小牛',
];

const POSITION_LABELS = {
  banker: '庄家',
  tian: '天门',
  chu: '初门',
  mo: '末门',
};

const GATE_LABELS = {
  tian: '天门',
  chu: '初门',
  mo: '末门',
};

export function publicAdminRooms(state, now = Date.now()) {
  return roomEntries(state)
    .filter(isLiveRoom)
    .map((room) => projectRoomSummary(room, now))
    .sort((left, right) => right.createdAt - left.createdAt);
}

export function publicAdminRoomDetail(state, roomId, now = Date.now()) {
  const room = roomEntries(state).find((candidate) => candidate.roomId === roomId && isLiveRoom(candidate));
  if (!room) return null;
  const summary = projectRoomSummary(room, now);
  const players = Object.values(room.players ?? {}).map((member) => projectMember(room, member, summary, now));
  const detail = {
    ...summary,
    ownerId: stringId(room.ownerId),
    bankerId: optionalId(room.bankerId),
    phaseDeadline: finiteNumber(room.phaseDeadline),
    paused: Boolean(room.paused),
    players,
    activity: Array.isArray(room.activity) ? room.activity.slice(0, 30).map(String) : [],
  };
  if (summary.gameType === 'zhajinhua') {
    return { ...detail, zhajinhua: projectZhajinhua(room, summary.config), ledger: projectLedgerZero(room) };
  }
  if (summary.gameType === 'niuniu') {
    return { ...detail, niuniu: projectNiuniu(room, summary.config), ledger: projectLedgerZero(room) };
  }

  return {
    ...detail,
    waitingFor: Array.isArray(room.waitingFor) ? room.waitingFor.map(stringId) : [],
    limit: safeInteger(room.limit),
    totalBet: safeInteger(room.totalBet),
    cutOwnerId: optionalId(room.cutOwnerId),
    cutRank: finiteNumber(room.cutRank),
    firstPosition: room.firstPosition ?? null,
    mode: room.mode ?? null,
    bankerRevealed: Boolean(room.bankerRevealed),
    gateCardsRevealed: copyBooleanMap(room.gateCardsRevealed),
    selectors: copyIdMap(room.selectors),
    bets: Array.isArray(room.bets) ? room.bets.map(projectBet) : [],
    hands: projectHands(room),
    ledger: projectPushStoneLedger(state, room, summary.balanceMode),
  };
}

function roomEntries(state) {
  if (!state || typeof state !== 'object') return [];
  const rooms = state.rooms && typeof state.rooms === 'object' && !Array.isArray(state.rooms)
    ? Object.values(state.rooms)
    : [];
  if (rooms.length) return rooms.filter(isRoom);
  return isRoom(state.game) ? [state.game] : [];
}

function isRoom(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && typeof value.roomId === 'string';
}

function isLiveRoom(room) {
  return room.status !== 'dissolved' && room.phase !== 'dissolved';
}

function projectRoomSummary(room, now = Date.now()) {
  const gameType = room.gameType ?? 'push_stone';
  const mode = getMode(gameType);
  const config = structuredClone({ ...mode.defaults, ...room.config });
  const balanceMode = room.balanceMode ?? (gameType === 'push_stone' ? 'global-v1' : mode.balanceMode);
  const members = Object.values(room.players ?? {});
  const active = members.filter((member) => !member.left);
  const participants = active.filter((member) => member.role !== 'spectator');
  const spectators = active.filter((member) => member.role === 'spectator');
  const online = active.filter((member) => isOnline(member, now));
  const activeBets = Array.isArray(room.bets) ? room.bets.filter((bet) => !bet.settled) : [];

  return {
    roomId: room.roomId,
    gameId: safeInteger(room.id),
    name: String(room.name ?? room.roomId),
    gameType,
    gameLabel: GAME_LABELS[gameType],
    config,
    configSummary: configSummary(gameType, config, balanceMode),
    maxPlayers: mode.maxPlayers,
    balanceMode,
    round: Math.max(1, safeInteger(room.round, 1)),
    phase: String(room.phase ?? 'waiting'),
    phaseLabel: mode.phase(room).phaseLabel ?? String(room.phase ?? '未知状态'),
    status: room.status === 'dissolved' || room.phase === 'dissolved' ? 'dissolved' : room.phase === 'waiting' ? 'waiting' : room.phase === 'settled' ? 'settled' : 'playing',
    onlineCount: online.length,
    memberCount: active.length,
    playerCount: participants.length,
    spectatorCount: spectators.length,
    bettorCount: new Set(activeBets.map((bet) => stringId(bet.userId))).size,
    totalBet: safeInteger(room.totalBet),
    createdAt: finiteNumber(room.createdAt) ?? 0,
    updatedAt: latestActivityAt(room),
  };
}

function configSummary(gameType, config, balanceMode) {
  if (gameType === 'zhajinhua') return [
    `底分 ${config.baseScore}`,
    config.maxSingleBet === null ? '明注不限' : `明注上限 ${config.maxSingleBet}`,
    config.maxRounds === null ? '轮数不限' : `最多 ${config.maxRounds} 轮`,
    config.enableDiLong ? '地龙开启' : '地龙关闭',
    config.special235BeatsLeopard ? '235 吃豹子' : '235 关闭',
    config.bonusAmount > 0 ? `有喜 ${config.bonusAmount} 豆` : '有喜关闭',
  ];
  if (gameType === 'niuniu') return [
    `底分 ${config.baseScore}`, `最高抢庄 ${config.maxGrabMultiplier}×`,
    `下注 ${config.betMultipliers.join(' / ')}×`, config.enableSpecialHands ? '特殊牌型开启' : '特殊牌型关闭',
  ];
  return ['房主坐庄', '四门牌桌', '1:1 结算',
    ...(['room-v1', 'room-v2'].includes(balanceMode) ? ['闲家起步 10,000 豆', '最多补豆 2 次'] : [])];
}

function projectMember(room, member, { gameType, balanceMode }, now) {
  const userId = member.userId;
  const spectator = member.role === 'spectator';
  const bankerId = room.bankerId ?? (gameType === 'push_stone' ? room.ownerId : null);
  return {
    userId: stringId(userId),
    username: String(member.username ?? `用户${userId}`),
    role: spectator ? 'spectator' : userId === bankerId ? 'banker' : 'player',
    online: isOnline(member, now),
    connected: Boolean(member.connected),
    left: Boolean(member.left),
    lastSeen: finiteNumber(member.lastSeen),
    balance: !spectator && balanceMode !== 'global-v1' ? safeInteger(room.participantBalances?.[userId]) : null,
    ready: Boolean(room.ready?.[userId]),
  };
}

function projectZhajinhua(room, config) {
  const round = room.lastRound;
  const results = Array.isArray(round?.results) ? round.results : [];
  return {
    pot: safeInteger(room.totalBet),
    currentUnit: safeInteger(round?.currentUnit, config.baseScore),
    bettingRound: safeInteger(round?.bettingRound),
    maxRounds: config.maxRounds,
    turnPlayerId: optionalId(round?.turnPlayerId),
    winnerIds: (round?.winnerIds ?? []).map(stringId),
    bonusIds: (round?.bonusIds ?? []).map(stringId),
    bonusDetails: results.map((result) => ({
      userId: stringId(result.userId), received: result.bonusReceived, paid: result.bonusPaid, net: result.bonusNet,
    })),
    seats: (round?.order ?? []).map((id) => {
      const seat = round.seats[id];
      const hand = seat.hand ?? evaluateZhajinhua(seat.cards, config.enableDiLong);
      return {
        userId: stringId(id),
        cards: seat.cards.map(projectCard),
        hand: { type: hand.type, label: ZHAJINHUA_LABELS[hand.type], level: hand.level },
        hasLooked: Boolean(seat.hasLooked),
        firstRoundBlind: seat.firstRoundBlind ?? null,
        status: seat.status,
        contribution: safeInteger(seat.contribution),
      };
    }),
  };
}

function projectNiuniu(room, config) {
  const round = room.lastRound;
  const bankerCandidates = round?.bankerCandidates ?? [];
  const blindPhase = room.phase === 'grab_banker' || room.phase === 'player_bet';
  return {
    ...(blindPhase ? { visibilityNote: '盲抢阶段（玩家尚未看牌）' } : {}),
    bankerMultiplier: round?.bankerMultiplier ?? null,
    bankerCandidates: bankerCandidates.map(stringId),
    seats: Object.entries(round?.seats ?? {}).map(([id, seat], index) => {
      // Older in-progress rounds still store the final card in the deck.
      const fifth = seat.cards[4] ?? round.deck?.[index];
      const cards = fifth ? [...seat.cards.slice(0, 4), fifth] : seat.cards;
      const hand = seat.hand ?? (cards.length === 5 ? evaluateNiuniu(cards, config.enableSpecialHands) : null);
      return {
        userId: id,
        cards: cards.map(projectCard),
        fifthDealt: !blindPhase && seat.cards.length === 5,
        hand: hand ? { type: hand.type, label: NIUNIU_LABELS[hand.level - 1], level: hand.level, multiplier: hand.multiplier } : null,
        grabMultiplier: seat.grabMultiplier ?? null,
        bankerCandidate: bankerCandidates.includes(Number(id)),
        isBanker: id === optionalId(room.bankerId),
        betMultiplier: seat.betMultiplier ?? null,
        shown: Boolean(seat.shown),
      };
    }),
  };
}

function projectLedgerZero(room) {
  const results = room.lastRound?.results ?? [];
  const roundNet = new Map(results.map((result) => [stringId(result.userId), result.net]));
  const entries = Object.entries(room.participantBalances ?? {}).map(([userId, net]) => ({
    userId, name: String(room.players?.[userId]?.username ?? userId), net, balance: net,
    roundNet: roundNet.get(userId) ?? null, refillCount: 0, totalPrincipal: 0,
    roundsPlayed: safeInteger(room.roundsPlayed?.[userId]),
  }));
  const escrow = room.phase === 'betting_turn' ? safeInteger(room.totalBet) : 0;
  return ledgerTotals(entries, escrow);
}

function projectPushStoneLedger(state, room, balanceMode) {
  const bets = room.bets ?? [];
  // Push Stone's shared statistics normalize legacy refill fields in place.
  const snapshot = { ...room, balanceMode, bets, refillCount: { ...room.refillCount }, totalPrincipal: { ...room.totalPrincipal } };
  const root = { ...state, users: state.users ?? [], ledger: state.ledger ?? [] };
  const settled = room.phase === 'settled';
  const roundNet = new Map();
  const transactions = (root.debugTransactions ?? root.ledger).filter((entry) => entry.gameId === room.id && (!entry.roomId || entry.roomId === room.roomId));
  for (const entry of transactions) {
    if (entry.type !== 'refill_principal') {
      const id = stringId(entry.userId);
      roundNet.set(id, (roundNet.get(id) ?? 0) + entry.amount);
    }
  }
  const entries = getMode('push_stone').summarize(root, snapshot).filter((entry) => entry.role !== 'spectator')
    .map(({ userId, name, net, balance, refillCount, totalPrincipal, roundsPlayed }) => ({
      userId, name, net, balance, refillCount, totalPrincipal, roundsPlayed, roundNet: settled ? roundNet.get(userId) ?? 0 : null,
    }));
  const escrow = bets.filter((bet) => !bet.settled).reduce((sum, bet) => sum + bet.amount, 0);
  return { ...ledgerTotals(entries, escrow), transactions: transactions.map(projectTransaction) };
}

function projectTransaction(entry) {
  return {
    userId: stringId(entry.userId), type: entry.type, amount: entry.amount,
    balanceAfter: entry.balanceAfter, createdAt: entry.createdAt,
    gateLabel: GATE_LABELS[entry.detail?.gate] ?? null,
  };
}

function ledgerTotals(entries, escrow) {
  const netTotal = entries.reduce((sum, entry) => sum + BigInt(entry.net), 0n);
  const resultEntries = entries.filter((entry) => entry.roundNet !== null);
  const roundTotal = resultEntries.length ? resultEntries.reduce((sum, entry) => sum + BigInt(entry.roundNet), 0n) : null;
  return {
    entries, escrow, netTotal: Number(netTotal), zeroSum: netTotal + BigInt(escrow) === 0n,
    roundNetTotal: roundTotal === null ? null : Number(roundTotal),
  };
}

function projectBet(bet) {
  return {
    userId: stringId(bet.userId),
    username: String(bet.username ?? ''),
    gate: String(bet.gate ?? ''),
    gateLabel: GATE_LABELS[bet.gate] ?? String(bet.gate ?? ''),
    amount: safeInteger(bet.amount),
    settled: Boolean(bet.settled),
  };
}

function projectHands(room) {
  return Object.fromEntries(['banker', 'tian', 'chu', 'mo'].map((position) => {
    const combination = room.combinations?.[position];
    return [position, {
      position,
      positionLabel: POSITION_LABELS[position],
      cards: Array.isArray(room.hands?.[position]) ? room.hands[position].map(projectCard) : [],
      locked: Boolean(combination),
      lockedByUserId: position === 'banker'
        ? (room.bankerId === undefined || room.bankerId === null ? null : stringId(room.bankerId))
        : (room.selectors?.[position] === undefined ? null : stringId(room.selectors[position])),
      combination: combination ? projectCombination(combination) : null,
    }];
  }));
}

function projectCard(card) {
  return {
    id: String(card?.id ?? ''),
    rank: safeInteger(card?.rank),
    suit: String(card?.suit ?? ''),
  };
}

function projectCombination(combination) {
  return {
    head: projectPair(combination.head, combination.headStrength),
    tail: projectPair(combination.tail, combination.tailStrength),
  };
}

function projectPair(cards, strength) {
  const primary = safeInteger(strength?.primary);
  return {
    cards: Array.isArray(cards) ? cards.map(projectCard) : [],
    label: strength?.kind === 'bomb' ? `${primary} 炸弹` : `${primary} 点`,
    isBomb: strength?.kind === 'bomb',
  };
}

function copyBooleanMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, current]) => [key, Boolean(current)]));
}

function copyIdMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, current]) => [key, stringId(current)]));
}

function latestActivityAt(room) {
  const candidates = [room.dissolvedAt, room.finishedAt, room.phaseDeadline, room.createdAt]
    .map(finiteNumber)
    .filter((value) => value !== null);
  return candidates.length ? Math.max(...candidates) : 0;
}

function finiteNumber(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : fallback;
}

function stringId(value) {
  return String(value ?? '');
}

function optionalId(value) {
  return value === undefined || value === null ? null : stringId(value);
}
