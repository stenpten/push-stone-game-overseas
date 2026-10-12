const PHASE_LABELS = {
  waiting: '等待开始',
  banker_selection: '确认房主庄家',
  limit_setting: '设置接注上限',
  betting: '下注中',
  cut_claim: '抢切牌',
  cutting: '等待切牌',
  deal_choice: '选择发牌',
  banker_play: '庄家拆牌',
  gate_selection: '庄闲同步拆牌',
  settled: '本局结算',
  dissolved: '房间已解散',
};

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

export function publicAdminRooms(state) {
  return roomEntries(state)
    .filter(isLiveRoom)
    .map((room) => projectRoomSummary(room))
    .sort((left, right) => right.createdAt - left.createdAt);
}

export function publicAdminRoomDetail(state, roomId) {
  const room = roomEntries(state).find((candidate) => candidate.roomId === roomId && isLiveRoom(candidate));
  if (!room) return null;

  return {
    ...projectRoomSummary(room),
    ownerId: stringId(room.ownerId),
    bankerId: room.bankerId === undefined || room.bankerId === null ? null : stringId(room.bankerId),
    phaseDeadline: finiteNumber(room.phaseDeadline),
    paused: Boolean(room.paused),
    waitingFor: Array.isArray(room.waitingFor) ? room.waitingFor.map(stringId) : [],
    limit: safeInteger(room.limit),
    totalBet: safeInteger(room.totalBet),
    cutOwnerId: room.cutOwnerId === undefined || room.cutOwnerId === null ? null : stringId(room.cutOwnerId),
    cutRank: finiteNumber(room.cutRank),
    firstPosition: room.firstPosition ?? null,
    mode: room.mode ?? null,
    bankerRevealed: Boolean(room.bankerRevealed),
    gateCardsRevealed: copyBooleanMap(room.gateCardsRevealed),
    selectors: copyIdMap(room.selectors),
    players: Object.values(room.players ?? {}).map((member) => projectMember(room, member)),
    bets: Array.isArray(room.bets) ? room.bets.map(projectBet) : [],
    hands: projectHands(room),
    activity: Array.isArray(room.activity) ? room.activity.slice(0, 30).map(String) : [],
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

function projectRoomSummary(room) {
  const members = Object.values(room.players ?? {});
  const active = members.filter((member) => !member.left);
  const participants = active.filter((member) => member.role !== 'spectator');
  const spectators = active.filter((member) => member.role === 'spectator');
  const online = active.filter((member) => member.online !== false && member.connected !== false);
  const activeBets = Array.isArray(room.bets) ? room.bets.filter((bet) => !bet.settled) : [];

  return {
    roomId: room.roomId,
    gameId: safeInteger(room.id),
    name: String(room.name ?? room.roomId),
    round: Math.max(1, safeInteger(room.round, 1)),
    phase: String(room.phase ?? 'waiting'),
    phaseLabel: PHASE_LABELS[room.phase] ?? String(room.phase ?? '未知状态'),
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

function projectMember(room, member) {
  const userId = member.userId;
  return {
    userId: stringId(userId),
    username: String(member.username ?? `用户${userId}`),
    role: userId === room.ownerId ? 'banker' : member.role === 'spectator' ? 'spectator' : 'player',
    online: !member.left && member.online !== false && member.connected !== false,
    connected: Boolean(member.connected),
    left: Boolean(member.left),
    lastSeen: finiteNumber(member.lastSeen),
    balance: room.balanceMode === 'room-v1' || room.balanceMode === 'room-v2'
      ? safeInteger(room.participantBalances?.[userId])
      : null,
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
