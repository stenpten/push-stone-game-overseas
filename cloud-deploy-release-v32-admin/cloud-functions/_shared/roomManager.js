import { isOnline, touchPresence } from './modes/niuniu/engine.js';
import { assignSeats } from './modes/zhajinhua/engine.js';
import { HttpError } from './auth.js';
import { getMode, normalizeRoomMetadata, roomConfig } from './modes/registry.js';
import { activity, normalizeRefillFields, pruneRoundHistory } from './modes/pushStone/engine.js';
export { pruneRoundHistory };

export function refreshPresence(root, viewerId, now = Date.now(), roomId) {
  const game = resolveGame(root, roomId);
  if (game.balanceMode === 'ledger-zero') return touchPresence(game, viewerId, now);
  const viewer = game.players[viewerId];
  if (viewer && !viewer.left) {
    viewer.lastSeen = now;
    viewer.online = true;
    viewer.connected = true;
  }
  game.paused = false;
  game.waitingFor = [];
  delete game.pausedAt;
}

export function ensureRooms(root) {
  migrateRoot(root);
  return pruneRoundHistory(root);
}

export function createRoom(root, user, name, now = Date.now(), { gameType = 'push_stone', config } = {}) {
  const mode = getMode(gameType);
  const effectiveConfig = roomConfig(gameType, config);
  const roomName = normalizeRoomName(name, user.username);
  migrateRoot(root);
  if (Object.values(root.rooms).some((room) => room.status === 'open' && room.ownerId === user.id)) throw new HttpError(409, '你已经有一个开放房间');
  const sequence = root.nextRoomId++;
  const roomId = `room-${sequence}`;
  const game = mode.newGame(root.nextGameId++, 1, {}, roomId, user.id, roomName);
  Object.assign(game, { gameType, config: effectiveConfig, maxPlayers: mode.maxPlayers, balanceMode: mode.balanceMode, createdAt: now });
  game.participantBalances = {};
  game.players[user.id] = player(user, now, 'player');
  if (gameType === 'zhajinhua') assignSeats(game);
  root.rooms[roomId] = game;
  if (game.balanceMode === 'ledger-zero') game.participantBalances[user.id] = 0;
  activity(root, gameType === 'push_stone' ? '庄家创建房间' : '房主创建房间', game);
  return game;
}

export function listRooms(root, viewerId) {
  migrateRoot(root);
  return Object.values(root.rooms).filter((room) => room.status !== 'dissolved' && room.phase !== 'dissolved').map((room) => {
    const members = activeMembers(room);
    const playerCount = members.filter((member) => member.role !== 'spectator').length;
    const canSpectate = room.gameType !== 'push_stone' || members.length < room.maxPlayers;
    return {
      id: room.roomId, name: room.name, ownerId: String(room.ownerId), bankerId: String(room.bankerId ?? ''),
      bankerName: room.players[room.ownerId]?.username ?? root.users.find((user) => user.id === room.ownerId)?.username ?? '待定',
      gameType: room.gameType, config: room.config, maxPlayers: room.maxPlayers, balanceMode: room.balanceMode,
      ...getMode(room.gameType).phase(room), round: room.round,
      playerCount, spectatorCount: members.length - playerCount, memberCount: members.length,
      bettorCount: new Set(room.bets.map((bet) => bet.userId)).size,
      accepted: room.totalBet, limit: room.limit ?? 0, joined: members.some((member) => member.userId === viewerId),
      canJoin: canSpectate && reservedSeats(members) < room.maxPlayers, canSpectate, createdAt: room.createdAt,
    };
  }).sort((left, right) => right.createdAt - left.createdAt);
}

export function joinGame(root, user, now = Date.now(), roomId, role = 'player') {
  const game = resolveGame(root, roomId);
  if (game.gameType === 'push_stone') normalizeRefillFields(game);
  if (game.phase === 'dissolved' || game.status === 'dissolved') throw new HttpError(410, '房间已解散');
  if (role !== 'player' && role !== 'spectator') throw new HttpError(400, '房间身份无效');
  const existing = game.players[user.id];
  const returning = existing && !existing.left;
  const isPushStone = game.gameType === 'push_stone';
  const members = activeMembers(game);
  if (isPushStone && !returning && members.length >= game.maxPlayers) throw new HttpError(409, '房间人数已满（最多 20 人）');
  const wantsSeat = role === 'player' && reservedSeats(members) < game.maxPlayers;
  const pendingSeat = !isPushStone && wantsSeat && !['waiting', 'settled'].includes(game.phase);
  const fixedRole = user.id === game.ownerId ? 'player' : returning ? existing.role : isPushStone || (wantsSeat && !pendingSeat) ? role : 'spectator';
  if (game.balanceMode === 'ledger-zero' && existing && !isOnline(existing, now)) delete game.ready?.[user.id];
  if (game.gameType === 'zhajinhua') assignSeats(game);
  game.players[user.id] = { ...(returning ? existing : {}), ...player(user, now, fixedRole) };
  if (!returning && pendingSeat) game.players[user.id].pendingSeat = true;
  if (game.gameType === 'zhajinhua') {
    if (existing?.seatNumber !== undefined) game.players[user.id].seatNumber = existing.seatNumber;
    assignSeats(game);
  }
  if (game.balanceMode === 'ledger-zero' && fixedRole === 'player') game.participantBalances[user.id] ??= 0;
  if ((game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2') && fixedRole === 'player' && user.id !== game.ownerId && game.participantBalances?.[user.id] === undefined) {
    game.participantBalances ||= {};
    game.participantBalances[user.id] = 10000;
    game.refillCount[user.id] = 0;
    game.totalPrincipal[user.id] = 10000;
  }
  game.paused = false;
  game.waitingFor = [];
  activity(root, fixedRole === 'spectator' ? '旁观者进入牌桌' : '玩家进入牌桌', game);
  return game.players[user.id];
}

export function runDueTimeouts(root, now = Date.now(), roomId) {
  const game = resolveGame(root, roomId);
  const mode = getMode(game.gameType);
  const previous = game.completedRounds;
  const changed = mode.runDueTimeouts(root, game, now);
  if (game.completedRounds !== previous) mode.recordSettlement?.(root, game, now);
  return seatWaitingPlayers(game) || changed;
}

export function toClientState(root, viewerId, now = Date.now(), roomId) {
  const game = resolveGame(root, roomId);
  const viewer = game.players[viewerId];
  if (!viewer || (viewer.left && game.status !== 'dissolved')) throw new HttpError(403, '请先进入房间');
  return getMode(game.gameType).toClientState(root, game, viewerId, now);
}

export function applyAction(root, user, action, now = Date.now(), roomId) {
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new HttpError(400, '无效游戏操作');
  const game = resolveGame(root, roomId);
  if (game.balanceMode === 'ledger-zero' && game.phase === 'dissolved') throw new HttpError(410, '房间已解散');
  const member = game.players[user.id];
  if (!member || member.left) throw new HttpError(403, '请先进入房间');
  if (member.role === 'spectator' && action.type !== 'LEAVE_ROOM') throw new HttpError(403, '旁观者不能参与牌局操作');
  const mode = getMode(game.gameType);
  const previous = game.completedRounds;
  const payload = action.payload && typeof action.payload === 'object' && !Array.isArray(action.payload) ? action.payload : {};
  if (action.type === 'DISSOLVE_ROOM') dissolveRoom(root, game, user.id, mode, now);
  else if (action.type === 'LEAVE_ROOM') {
    if (mode.leave) mode.leave(root, user.id, now, game);
    else {
      const niuniu = game.gameType === 'niuniu';
      Object.assign(member, { left: !niuniu || game.ownerId !== user.id, connected: false, online: false, lastSeen: now, pendingSeat: false });
      if (niuniu) delete game.ready?.[user.id];
    }
  } else mode.applyAction(root, game, user, action, payload, now);
  if (game.completedRounds !== previous) mode.recordSettlement?.(root, game, now);
  seatWaitingPlayers(game);
  if (game.balanceMode === 'ledger-zero' && action.type === 'LEAVE_ROOM') runDueTimeouts(root, now, game.roomId);
  return game;
}

function seatWaitingPlayers(game) {
  if (game.balanceMode !== 'ledger-zero' || !['waiting', 'settled'].includes(game.phase)) return false;
  const members = activeMembers(game);
  let available = game.maxPlayers - members.filter((member) => member.role === 'player').length;
  let changed = false;
  for (const member of members) {
    if (available <= 0) break;
    if (!member.pendingSeat) continue;
    member.role = 'player';
    delete member.pendingSeat;
    delete game.ready?.[member.userId];
    game.participantBalances[member.userId] ??= 0;
    available -= 1;
    changed = true;
  }
  return changed;
}

export function applyActionOnce(root, user, action, now = Date.now(), roomId) {
  if (!action || typeof action.requestId !== 'string' || !action.requestId.trim()) throw new HttpError(400, 'requestId 不能为空');
  if (!root.processedRequests || typeof root.processedRequests !== 'object' || Array.isArray(root.processedRequests)) root.processedRequests = {};
  const game = resolveGame(root, roomId);
  const requestKey = `room:${game.roomId}:${user.id}:${action.requestId}`;
  const legacyKey = `${user.id}:${action.requestId}`;
  if (Object.hasOwn(root.processedRequests, requestKey) || Object.hasOwn(root.processedRequests, legacyKey)) return false;
  applyAction(root, user, action, now, game.roomId);
  root.processedRequests[requestKey] = now;
  const entries = Object.entries(root.processedRequests);
  if (entries.length > 100) {
    entries.sort((left, right) => (Number(left[1]) || 0) - (Number(right[1]) || 0));
    for (const [key] of entries.slice(0, entries.length - 100)) delete root.processedRequests[key];
  }
  return true;
}

function dissolveRoom(root, game, userId, mode, now) {
  const isLedger = game.balanceMode === 'ledger-zero';
  if ((isLedger ? game.ownerId : game.bankerId) !== userId) throw new HttpError(400, isLedger ? '只有房主能解散房间' : '只有庄家能解散房间');
  if (isLedger && !['waiting', 'settled'].includes(game.phase)) throw new HttpError(409, '完成结算后才能解散房间');
  if (game.bets.some((bet) => !bet.settled)) throw new HttpError(409, '本局仍有未结算下注，完成结算后才能解散房间');
  game.participantStats = mode.summarize ? mode.summarize(root, game) : ledgerSummary(game);
  game.status = 'dissolved';
  game.dissolvedAt = now;
  game.phase = 'dissolved';
  for (const member of Object.values(game.players)) {
    member.left = true;
    member.connected = false;
    member.online = false;
    member.lastSeen = game.dissolvedAt;
  }
  delete game.phaseDeadline;
  activity(root, isLedger ? '房主已解散房间' : '庄家已解散房间', game);
}

function ledgerSummary(game) {
  const entries = Object.entries(game.participantBalances).map(([id, net]) => ({
    userId: id, name: game.players[id]?.username ?? id, role: 'player', net, balance: net, finalBalance: net,
    totalPrincipal: 0, refillCount: 0, totalBet: 0, roundsPlayed: 0,
  }));
  if (entries.reduce((total, entry) => total + entry.net, 0) !== 0) throw new HttpError(409, '房间账本不平衡');
  return entries.sort((left, right) => right.net - left.net);
}

function migrateRoot(root) {
  if (root.schemaVersion >= 2 && root.rooms && (Object.keys(root.rooms).length || !root.game)) {
    for (const room of Object.values(root.rooms)) {
      normalizeMemberRoles(room);
      normalizeRoomMetadata(room);
      if (room.gameType !== 'push_stone') continue;
      if (room.balanceMode === 'room-v1') {
        room.balanceMode = 'room-v2';
        if (room.participantBalances) delete room.participantBalances[room.ownerId];
      }
      room.gateCardsRevealed ||= {};
      normalizeRefillFields(room);
      if (room.name === '朋友牌桌' || room.name === '朋友牌桌（迁移）') room.name = '推大十好友局';
    }
    return root;
  }
  const legacy = root.game;
  root.schemaVersion = 2;
  root.nextRoomId ||= 2;
  root.nextGameId ||= Math.max(2, Number(legacy?.id ?? 1) + 1);
  root.rooms ||= {};
  if (legacy && legacy.phase !== 'dissolved' && !root.rooms[legacy.roomId ?? 'friends-table']) {
    legacy.roomId ||= 'friends-table';
    legacy.name ||= '推大十好友局（迁移）';
    legacy.ownerId ||= legacy.bankerId ?? Number(Object.keys(legacy.players ?? {})[0]);
    legacy.bankerId ||= legacy.ownerId;
    legacy.bankerCandidates = legacy.ownerId ? [legacy.ownerId] : [];
    legacy.status ||= 'open';
    legacy.createdAt ||= Date.now();
    legacy.activity ||= root.activity ?? [];
    legacy.gateCardsRevealed ||= {};
    normalizeRoomMetadata(legacy);
    normalizeRefillFields(legacy);
    for (const member of Object.values(legacy.players ?? {})) member.role ||= 'player';
    if (legacy.players?.[legacy.ownerId]) legacy.players[legacy.ownerId].role = 'player';
    root.rooms[legacy.roomId] = legacy;
  }
  return root;
}

function resolveGame(root, roomId) {
  migrateRoot(root);
  const selectedId = roomId || root.game?.roomId || 'friends-table';
  const game = Object.hasOwn(root.rooms, selectedId) ? root.rooms[selectedId] : undefined;
  if (!game) throw new HttpError(404, '房间不存在或已解散');
  root.game = game;
  return game;
}

function player(user, now, role = 'player') {
  return { userId: user.id, username: user.username, role, connected: true, online: true, left: false, lastSeen: now };
}

function activeMembers(game) {
  return Object.values(game.players).filter((member) => !member.left);
}

function reservedSeats(members) {
  return members.filter((member) => member.role !== 'spectator' || member.pendingSeat).length;
}

function normalizeMemberRoles(game) {
  for (const member of Object.values(game.players ?? {})) member.role ||= 'player';
  if (game.ownerId && game.players?.[game.ownerId]) game.players[game.ownerId].role = 'player';
}

function normalizeRoomName(name, username) {
  if (name === undefined || name === null || (typeof name === 'string' && !name.trim())) return `${username}的牌桌`;
  if (typeof name !== 'string') throw new HttpError(400, '房间名须为 2 至 24 个字符');
  const normalized = name.trim();
  if (normalized.length < 2 || normalized.length > 24) throw new HttpError(400, '房间名须为 2 至 24 个字符');
  return normalized;
}

