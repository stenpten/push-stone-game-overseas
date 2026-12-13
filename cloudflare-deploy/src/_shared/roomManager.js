import { isOnline, touchPresence } from './modes/niuniu/engine.js';
import { assignSeats } from './modes/zhajinhua/engine.js';
import { pollPresenceNeedsRefresh } from './modes/ledgerPolling.js';
import { HttpError } from './auth.js';
import { getMode, normalizeRoomMetadata, roomConfig } from './modes/registry.js';
import { activity, normalizeRefillFields, pruneRoundHistory } from './modes/pushStone/engine.js';
export { pruneRoundHistory };

export const ROOM_IDLE_DELETE_MS = 30 * 60 * 1000;

function* idleRoomEntries(root) {
  yield* Object.entries(root.rooms ?? {});
  const legacy = root.game;
  const legacyId = legacy?.roomId ?? 'friends-table';
  if (!hasRoomSchema(root) && legacy && !Object.hasOwn(root.rooms ?? {}, legacyId)) yield [legacyId, legacy];
}

function hasOnlineMember(room, now) {
  return room.status !== 'dissolved' && room.phase !== 'dissolved' &&
    Object.values(room.players ?? {}).some(member => isOnline(member, now));
}

function lastOnlineAt(room, now) {
  if (Number.isFinite(room.lastOnlineAt)) return room.lastOnlineAt;
  let latest;
  for (const member of Object.values(room.players ?? {})) {
    if (Number.isFinite(member.lastSeen)) latest = Math.max(latest ?? 0, member.lastSeen);
  }
  return latest ?? (room.createdAt || now);
}

function expired(room, now) {
  return !hasOnlineMember(room, now) && now - lastOnlineAt(room, now) >= ROOM_IDLE_DELETE_MS;
}

export function hasExpiredIdleRooms(root, now = Date.now()) {
  for (const [, room] of idleRoomEntries(root)) if (expired(room, now)) return true;
  return false;
}

export function purgeExpiredIdleRooms(root, now = Date.now()) {
  const deleted = [];
  for (const [id, room] of idleRoomEntries(root)) {
    if (!expired(room, now)) continue;
    if (root.rooms) delete root.rooms[id];
    if (root.game && (root.game.roomId ?? 'friends-table') === id) root.game = null;
    deleted.push(id);
  }
  return deleted;
}

export function refreshOnlineRooms(root, now) {
  let changed = false;
  for (const [, room] of idleRoomEntries(root)) {
    if (hasOnlineMember(room, now) && (room.lastOnlineAt ?? -1) < now) {
      room.lastOnlineAt = now;
      changed = true;
    }
  }
  return changed;
}

export function refreshPresence(root, viewerId, now = Date.now(), roomId, { polling = false } = {}) {
  const game = resolveGame(root, roomId);
  if (game.status === 'dissolved' || game.phase === 'dissolved') return false;
  const viewer = game.players[viewerId];
  if (!viewer || viewer.left || (polling && !pollPresenceNeedsRefresh(game, viewerId, now))) return false;
  if (game.balanceMode === 'ledger-zero') {
    touchPresence(game, viewerId, now);
  } else {
    viewer.lastSeen = now;
    viewer.online = true;
    viewer.connected = true;
    if (!polling) {
      game.paused = false;
      game.waitingFor = [];
      delete game.pausedAt;
    }
  }
  game.lastOnlineAt = Math.max(game.lastOnlineAt ?? 0, now);
  return true;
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
  Object.assign(game, { gameType, config: effectiveConfig, maxPlayers: mode.maxPlayers, balanceMode: mode.balanceMode, createdAt: now, lastOnlineAt: now });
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
  game.lastOnlineAt = Math.max(game.lastOnlineAt ?? 0, now);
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

export function gameStateNeedsCommit(root, viewerId, now, roomId) {
  const game = readGame(root, roomId);
  requireViewer(game, viewerId);
  return ((game.status !== 'dissolved' && game.phase !== 'dissolved') && pollPresenceNeedsRefresh(game, viewerId, now)) ||
    getMode(game.gameType).needsAdvance(game, game.config, now) || waitingSeats(game).length > 0;
}

export function toClientState(root, viewerId, now = Date.now(), roomId) {
  const game = readGame(root, roomId);
  if (game.status !== 'dissolved' || game.ownerId !== viewerId) requireViewer(game, viewerId);
  return getMode(game.gameType).toClientState(root, game, viewerId, now);
}

export function voiceMemberRole(root, roomId, userId) {
  const game = readGame(root, roomId);
  if (game.status === 'dissolved' || game.phase === 'dissolved') throw new HttpError(404, '房间不存在或已解散');
  requireViewer(game, userId);
  return game.players[userId].role;
}

function requireViewer(game, viewerId) {
  const viewer = game.players[viewerId];
  if (!viewer || (viewer.left && game.status !== 'dissolved')) throw new HttpError(403, '请先进入房间');
}

export function applyAction(root, user, action, now = Date.now(), roomId) {
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new HttpError(400, '无效游戏操作');
  const game = resolveGame(root, roomId);
  if (game.phase === 'dissolved' && (action.type === 'DISSOLVE_ROOM' || game.balanceMode === 'ledger-zero')) {
    throw new HttpError(410, '房间已解散');
  }
  const mode = getMode(game.gameType);
  if (action.type === 'DISSOLVE_ROOM') {
    dissolveRoom(root, game, user.id, mode, now);
    return game;
  }
  const member = game.players[user.id];
  if (!member || member.left) throw new HttpError(403, '请先进入房间');
  if (member.role === 'spectator' && action.type !== 'LEAVE_ROOM') throw new HttpError(403, '旁观者不能参与牌局操作');
  if (hasOnlineMember(game, now)) game.lastOnlineAt = Math.max(game.lastOnlineAt ?? 0, now);
  const previous = game.completedRounds;
  const payload = action.payload && typeof action.payload === 'object' && !Array.isArray(action.payload) ? action.payload : {};
  if (action.type === 'LEAVE_ROOM') {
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

function waitingSeats(game) {
  if (game.balanceMode !== 'ledger-zero' || !['waiting', 'settled'].includes(game.phase)) return [];
  const members = activeMembers(game);
  const available = game.maxPlayers - members.filter((member) => member.role === 'player').length;
  return available > 0 ? members.filter((member) => member.pendingSeat).slice(0, available) : [];
}

function seatWaitingPlayers(game) {
  const waiting = waitingSeats(game);
  for (const member of waiting) {
    member.role = 'player';
    delete member.pendingSeat;
    delete game.ready?.[member.userId];
    game.participantBalances[member.userId] ??= 0;
  }
  return waiting.length > 0;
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
  const limit = root.requestLimit ?? 100;
  if (entries.length > limit) {
    entries.sort((left, right) => (Number(left[1]) || 0) - (Number(right[1]) || 0));
    for (const [key] of entries.slice(0, entries.length - limit)) delete root.processedRequests[key];
  }
  return true;
}

function dissolveRoom(root, game, userId, mode, now) {
  const isLedger = game.balanceMode === 'ledger-zero';
  if (game.ownerId !== userId) throw new HttpError(403, '只有房主能解散房间');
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

function hasRoomSchema(root) {
  return root.schemaVersion >= 2 && root.rooms && (Object.keys(root.rooms).length || !root.game);
}

function upgradePushStoneRoom(room) {
  if (room.balanceMode === 'room-v1') {
    room.balanceMode = 'room-v2';
    if (room.participantBalances) delete room.participantBalances[room.ownerId];
  }
  if (room.name === '朋友牌桌' || room.name === '朋友牌桌（迁移）') room.name = '推大十好友局';
}

function migrateLegacyRoom(legacy, root) {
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
  normalizeMemberRoles(legacy);
}

function migrateRoot(root) {
  if (hasRoomSchema(root)) {
    for (const room of Object.values(root.rooms)) {
      normalizeMemberRoles(room);
      normalizeRoomMetadata(room);
      if (room.gameType !== 'push_stone') continue;
      upgradePushStoneRoom(room);
      room.gateCardsRevealed ||= {};
      normalizeRefillFields(room);
    }
    return root;
  }
  const legacy = root.game;
  root.schemaVersion = 2;
  root.nextRoomId ||= 2;
  root.nextGameId ||= Math.max(2, Number(legacy?.id ?? 1) + 1);
  root.rooms ||= {};
  if (legacy && legacy.phase !== 'dissolved' && !root.rooms[legacy.roomId ?? 'friends-table']) {
    migrateLegacyRoom(legacy, root);
    normalizeRefillFields(legacy);
    root.rooms[legacy.roomId] = legacy;
  }
  return root;
}

function copyRoomMembers(game) {
  return Object.fromEntries(Object.entries(game.players ?? {}).map(([id, member]) => [id, { ...member }]));
}

function readGame(root, roomId) {
  const selectedId = roomId || root.game?.roomId || 'friends-table';
  const game = Object.hasOwn(root.rooms ?? {}, selectedId) ? root.rooms[selectedId] : undefined;
  if (!game) {
    const legacy = root.game;
    if (hasRoomSchema(root) || !legacy || legacy.phase === 'dissolved' || (legacy.roomId ?? 'friends-table') !== selectedId) {
      throw new HttpError(404, '房间不存在或已解散');
    }
    const view = { ...legacy, players: copyRoomMembers(legacy) };
    migrateLegacyRoom(view, root);
    return view;
  }

  const mode = getMode(game.gameType);
  const normalizeRoles = Object.values(game.players).some((member) => !member.role) ||
    (game.ownerId && game.players[game.ownerId] && game.players[game.ownerId].role !== 'player');
  const upgradePushStone = mode.balanceMode === 'room-v2' &&
    (game.balanceMode === 'room-v1' || game.name === '朋友牌桌' || game.name === '朋友牌桌（迁移）');
  if (!normalizeRoles && !upgradePushStone && game.gameType && game.config != null &&
      game.maxPlayers === mode.maxPlayers && game.balanceMode) return game;

  // Legacy fields only need a projection of the selected room for polling and views.
  const view = { ...game };
  if (normalizeRoles) {
    view.players = copyRoomMembers(game);
    normalizeMemberRoles(view);
  }
  normalizeRoomMetadata(view);
  if (upgradePushStone) {
    if (game.balanceMode === 'room-v1' && game.participantBalances) view.participantBalances = { ...game.participantBalances };
    upgradePushStoneRoom(view);
  }
  return view;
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

