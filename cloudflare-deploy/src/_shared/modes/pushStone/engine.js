import { buildHand, canCannonAtCutRank, compareGateToBanker, createDeck, firstPosition, GATES, POSITIONS, secureIndex, shuffle, validateRoundDeal } from './rules.js';
import { HttpError } from '../../auth.js';

const MAX_RECORDED_GAMES = 100;
const SETTLEMENT_TYPES = new Set(['banker_win', 'banker_loss', 'bet_return_and_win', 'bet_return_draw']);
const ARRANGE_MS = 30_000;
const CUT_CLAIM_MS = 15_000;
const DEAL_CHOICE_MS = 20_000;
const gateMap = { heaven: 'tian', exit: 'chu', end: 'mo' };
const positionMap = { heaven: 'tian', exit: 'chu', end: 'mo', banker: 'banker' };

function deadlineReached(game, now) {
  return game.phaseDeadline && game.phaseDeadline <= now;
}

function onlineBankerCandidate(game, id) {
  return game.players[id]?.online && !game.players[id]?.left;
}

export function needsAdvance(game, _config, now) {
  return deadlineReached(game, now) && (['betting', 'cut_claim', 'cutting', 'banker_play', 'gate_selection'].includes(game.phase) ||
    (game.phase === 'deal_choice' && (!game.mode || game.mode === 'normal')) ||
    (game.phase === 'banker_selection' && game.bankerCandidates.some((id) => onlineBankerCandidate(game, id))));
}

export function runDueTimeouts(root, game, now) {
  let changed = false;
  while (deadlineReached(game, now)) {
    if (game.phase === 'banker_selection') {
      const candidates = game.bankerCandidates.filter((id) => onlineBankerCandidate(game, id));
      delete game.phaseDeadline;
      if (!candidates.length) return true;
      const bankerId = game.ownerId ?? candidates[0];
      game.bankerId = bankerId;
      game.phase = 'limit_setting';
      activity(root, '房主已确认为固定庄家', game);
      changed = true;
      continue;
    }
    const deadline = game.phaseDeadline;
    if (game.phase === 'betting' && game.bets.length) {
      closeBetting(root, game.bankerId, deadline);
      changed = true;
      continue;
    }
    if (game.phase === 'cut_claim' || game.phase === 'cutting') {
      performCut(root, game.deck[0].rank, true, deadline);
      changed = true;
      continue;
    }
    if (game.phase === 'deal_choice') {
      game.mode ||= 'normal';
      if (game.mode !== 'normal') break;
      const remaining = 4 - game.hands.banker.length;
      dealAll(game, remaining);
      game.phase = 'gate_selection';
      game.phaseDeadline = deadline + ARRANGE_MS;
      activity(root, '发牌选择超时，庄闲同步拆牌');
      changed = true;
      continue;
    }
    if (game.phase === 'banker_play' || game.phase === 'gate_selection') {
      const hand = position => buildHand(game.hands[position], game.hands[position].slice(0, 2).map(card => card.id));
      game.combinations.banker ??= hand('banker');
      if (game.phase === 'banker_play') {
        dealCannonGates(game, deadline);
      } else {
        for (const gate of GATES) {
          if (game.bets.some(bet => bet.gate === gate)) game.combinations[gate] ??= hand(gate);
        }
        trySettle(root);
      }
      changed = true;
      continue;
    }
    break;
  }
  return changed;
}

export function applyAction(root, game, user, action, payload, now) {
  switch (action.type) {
    case 'START_GAME': startGame(root, user.id, now); break;
    case 'SIGN_UP_BANKER': volunteerBanker(root, user.id, now); break;
    case 'CHOOSE_BANKER': chooseBanker(root); break;
    case 'SET_LIMIT': setLimit(root, user.id, payload.limit); break;
    case 'PLACE_BET': placeBet(root, user, payload.gate, payload.amount, now); break;
    case 'REFILL_BEANS': refillBeans(root, user.id); break;
    case 'CLOSE_BETTING': closeBetting(root, user.id, now); break;
    case 'CLAIM_CUT': claimCut(root, user.id, now); break;
    case 'EXECUTE_CUT': executeCut(root, user.id, payload.cutIndex, now); break;
    case 'DEAL_ROUND': dealRound(root, user.id, payload.count, now); break;
    case 'SELECT_CANNON': chooseMode(root, user.id, 'cannon', now); break;
    case 'CLAIM_GATE_PICK': claimGatePick(root, user.id, payload.gate); break;
    case 'ARRANGE_HAND': arrangeHand(root, user.id, payload.seat, payload.selectedCardIds ?? payload.pairA, now); break;
    case 'NEXT_ROUND': nextRound(root, user.id); break;
    default: throw new HttpError(400, '未知游戏操作');
  }
  return game;
}

function startGame(root, userId, now) {
  const game = running(root);
  if (game.phase !== 'waiting') throw new HttpError(400, '当前牌局已经开始');
  if (!game.players[userId] || game.players[userId].left) throw new HttpError(400, '请先进入房间');
  if (game.ownerId && game.ownerId !== userId) throw new HttpError(403, '只有房主庄家能开始游戏');
  game.ownerId ||= userId;
  game.bankerId = game.ownerId;
  game.bankerCandidates = [game.ownerId];
  game.phase = 'limit_setting';
  delete game.phaseDeadline;
  activity(root, '游戏已开始，房主固定为庄家', game);
}

function volunteerBanker(root, userId) {
  const game = running(root);
  if (userId !== game.ownerId) throw new HttpError(403, '房主固定为庄家，无需报名');
  throw new HttpError(409, '房主已固定为庄家');
}

function chooseBanker(root) {
  const game = running(root);
  if (game.phase !== 'banker_selection') throw new HttpError(409, '当前不能重选庄家');
  if (!game.ownerId) throw new HttpError(400, '房间缺少房主');
  game.bankerId = game.ownerId;
  game.bankerCandidates = [game.ownerId];
  game.phase = 'limit_setting';
  delete game.phaseDeadline;
  activity(root, '房主固定为庄家', game);
}

function setLimit(root, userId, limit) {
  const game = running(root);
  if (game.phase !== 'limit_setting' || game.bankerId !== userId) throw new HttpError(400, '只有当前庄家能设置接注上限');
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new HttpError(400, '接注上限必须为正整数');
  game.limit = limit;
  game.phase = 'betting';
  activity(root, `庄家设置接注上限 ${limit}`);
}

function refillBeans(root, userId) {
  const game = running(root);
  normalizeRefillFields(game);
  const member = game.players[userId];
  if (!member || member.left) throw new HttpError(403, '请先进入房间');
  if (userId === game.ownerId) throw new HttpError(403, '房主不能补领欢乐豆');
  if (member.role === 'spectator') throw new HttpError(403, '旁观者不能补领欢乐豆');
  const balance = balanceOf(root, game, userId);
  if (balance !== 0) throw new HttpError(409, '仅当前房间余额为 0 时可以补领');
  if (game.refillCount[userId] >= 2) throw new HttpError(409, '每名玩家每房最多补领 2 次');
  const next = changeBalance(root, game, userId, 5000);
  game.refillCount[userId] += 1;
  game.totalPrincipal[userId] += 5000;
  ledger(root, userId, 'refill_principal', 5000, next, { refillCount: game.refillCount[userId], principal: 5000 });
}

function placeBet(root, user, clientGate, amount, now) {
  const game = running(root);
  const gate = Object.hasOwn(gateMap, clientGate) && gateMap[clientGate];
  if (game.phase !== 'betting') throw new HttpError(400, '当前不在下注阶段');
  if (game.bankerId === user.id) throw new HttpError(400, '庄家不能下注');
  if (!gate || !Number.isInteger(amount) || amount <= 0) throw new HttpError(400, '下注门位或金额无效');
  if (!game.limit || game.totalBet + amount > game.limit) throw new HttpError(400, '该下注会超过庄家累计接注上限');
  const balanceAfter = changeBalance(root, game, user.id, -amount);
  const existingBet = game.bets.find((bet) => bet.userId === user.id && bet.gate === gate && !bet.settled);
  if (existingBet) existingBet.amount += amount;
  else game.bets.push({ userId: user.id, username: user.username, gate, amount, settled: false });
  game.totalBet += amount;
  game.phaseDeadline ??= now + 60_000; // A disconnected banker cannot strand locked bets.
  ledger(root, user.id, 'bet_locked', -amount, balanceAfter, { gate });
  activity(root, `收到一笔 ${amount} 豆下注`);
}

function closeBetting(root, userId, now) {
  const game = running(root);
  if (game.phase !== 'betting' || game.bankerId !== userId) throw new HttpError(400, '只有庄家能截止下注');
  if (!game.bets.length) throw new HttpError(400, '至少需要一笔有效下注');
  game.deck = shuffle(createDeck());
  game.phase = 'cut_claim';
  game.phaseDeadline = now + CUT_CLAIM_MS;
  activity(root, '下注截止，开始抢切牌');
}

function claimCut(root, userId, now) {
  const game = running(root);
  if (game.phase !== 'cut_claim') throw new HttpError(400, '切牌权已被抢到或当前不可抢');
  if (game.bankerId === userId) throw new HttpError(400, '庄家不能抢切牌');
  if (!game.bets.some((bet) => bet.userId === userId)) throw new HttpError(400, '只有有有效下注的闲家能抢切牌');
  game.cutOwnerId = userId;
  game.phase = 'cutting';
  game.phaseDeadline = now + CUT_CLAIM_MS;
  activity(root, '切牌权已被抢到');
}

function executeCut(root, userId, requestedIndex, now) {
  const game = running(root);
  if (game.phase !== 'cutting' || game.cutOwnerId !== userId) throw new HttpError(400, '你没有切牌权');
  const cutIndex = requestedIndex === undefined ? 1 + secureIndex(31) : requestedIndex;
  performCut(root, cutIndex, false, now);
}

function performCut(root, cutIndex, automatic, now = Date.now()) {
  const game = root.game;
  if (!Number.isInteger(cutIndex) || cutIndex < 1 || cutIndex >= game.deck.length) throw new HttpError(400, '切牌位置无效');
  const cutCard = game.deck[cutIndex - 1];
  game.deck = [...game.deck.slice(cutIndex), ...game.deck.slice(0, cutIndex)];
  game.cutRank = cutCard.rank;
  game.firstPosition = firstPosition(cutCard.rank);
  game.phase = 'deal_choice';
  game.phaseDeadline = now + DEAL_CHOICE_MS;
  activity(root, `切牌完成，点数 ${cutCard.rank}${automatic ? '（系统）' : ''}`);
}

function chooseMode(root, userId, mode, now) {
  const game = running(root);
  if (game.phase !== 'deal_choice' || game.bankerId !== userId) throw new HttpError(400, '只有庄家能选择发牌模式');
  if (mode === 'cannon' && !canCannonAtCutRank(game.cutRank)) throw new HttpError(400, '只有切牌点数为 5 或 9 时庄家才能打炮');
  game.mode = mode;
  if (mode === 'cannon') {
    dealTo(game, 'banker', 4);
    game.phase = 'banker_play';
    game.phaseDeadline = now + ARRANGE_MS;
  }
  activity(root, `发牌模式：${mode === 'cannon' ? '打炮' : '普通'}`);
}

function dealRound(root, userId, amount, now) {
  const game = running(root);
  if (!game.mode && game.phase === 'deal_choice' && game.bankerId === userId) chooseMode(root, userId, 'normal', now);
  if (game.bankerId !== userId || game.mode !== 'normal' || game.phase !== 'deal_choice') throw new HttpError(400, '当前不能选择普通发牌张数');
  try { validateRoundDeal(game.hands.banker.length, amount); }
  catch (error) { throw new HttpError(400, error.message); }
  dealAll(game, amount);
  activity(root, `每个位置发 ${amount} 张`);
  if (game.hands.banker.length === 4) {
    game.phase = 'gate_selection';
    game.phaseDeadline = now + ARRANGE_MS;
  } else {
    game.phaseDeadline = now + DEAL_CHOICE_MS;
  }
}

function dealAll(game, amount) {
  const start = POSITIONS.indexOf(game.firstPosition);
  for (let offset = 0; offset < 4; offset += 1) dealTo(game, POSITIONS[(start + offset) % 4], amount);
}

function dealTo(game, position, amount) {
  if (game.hands[position].length + amount > 4) throw new HttpError(400, '发牌不能超过四张');
  const cards = game.deck.slice(game.cursor, game.cursor + amount);
  if (cards.length !== amount) throw new HttpError(400, '牌堆剩余牌数不足');
  game.hands[position].push(...cards);
  game.cursor += amount;
}

function claimGatePick(root, userId, clientGate) {
  const game = running(root);
  const gate = Object.hasOwn(gateMap, clientGate) && gateMap[clientGate];
  if (game.phase !== 'gate_selection') throw new HttpError(400, '当前不能抢选牌');
  if (!gate || !game.bets.some((bet) => bet.userId === userId && bet.gate === gate)) throw new HttpError(400, '只有在该门有有效下注的玩家能抢选牌');
  if (game.selectors[gate]) throw new HttpError(409, '该门选牌权已被抢到');
  game.selectors[gate] = userId;
  activity(root, '门位选牌权已被抢到');
}

function dealCannonGates(game, now) {
  for (const gate of ['chu', 'tian', 'mo']) {
    dealTo(game, gate, 4);
    game.gateCardsRevealed[gate] = true;
  }
  game.phase = 'gate_selection';
  game.phaseDeadline = now + ARRANGE_MS;
}

function arrangeHand(root, userId, clientSeat, pairA, now) {
  const game = running(root);
  const position = Object.hasOwn(positionMap, clientSeat) && positionMap[clientSeat];
  if (!position) throw new HttpError(400, '牌位无效');
  const selectedHand = () => {
    try { return buildHand(game.hands[position], pairA); }
    catch (error) { throw new HttpError(400, error.message); }
  };
  if (position === 'banker') {
    const canArrangeBanker = game.bankerId === userId
      && (game.phase === 'banker_play' || (game.mode === 'normal' && game.phase === 'gate_selection'));
    if (!canArrangeBanker) throw new HttpError(400, '当前不能提交庄家组合');
    if (game.combinations.banker) throw new HttpError(409, '庄家组合已经锁定，不能修改');
    game.combinations.banker = selectedHand();
    if (game.mode === 'cannon') {
      dealCannonGates(game, now);
    }
  } else {
    if (game.phase !== 'gate_selection' || game.selectors[position] !== userId) throw new HttpError(400, '你不是该门选牌人');
    if (game.combinations[position]) throw new HttpError(409, '该门组合已经锁定');
    game.combinations[position] = selectedHand();
    game.gateCardsRevealed[position] = true;
  }
  activity(root, '一组头尾牌已确认锁定');
  trySettle(root);
}

function trySettle(root) {
  const game = root.game;
  const activeGates = GATES.filter((gate) => game.bets.some((bet) => bet.gate === gate));
  if (!game.combinations.banker || !activeGates.every((gate) => game.combinations[gate])) return;
  for (const gate of activeGates) game.results[gate] = compareGateToBanker(game.combinations[gate], game.combinations.banker);
  for (const bet of game.bets) {
    if (bet.settled) continue;
    if (game.results[bet.gate] === 'gate') {
      const bettorBalance = changeBalance(root, game, bet.userId, bet.amount * 2);
      const bankerBalance = changeBalance(root, game, game.bankerId, -bet.amount);
      ledger(root, bet.userId, 'bet_return_and_win', bet.amount * 2, bettorBalance, { gate: bet.gate, principal: bet.amount, net: bet.amount });
      ledger(root, game.bankerId, 'banker_loss', -bet.amount, bankerBalance, { gate: bet.gate, opponentUserId: bet.userId });
    } else if (game.results[bet.gate] === 'banker') {
      const bankerBalance = changeBalance(root, game, game.bankerId, bet.amount);
      ledger(root, game.bankerId, 'banker_win', bet.amount, bankerBalance, { gate: bet.gate, opponentUserId: bet.userId });
    } else {
      const bettorBalance = changeBalance(root, game, bet.userId, bet.amount);
      ledger(root, bet.userId, 'bet_return_draw', bet.amount, bettorBalance, { gate: bet.gate, principal: bet.amount, net: 0 });
    }
    bet.settled = true;
  }
  game.bankerRevealed = true;
  for (const gate of activeGates) game.gateCardsRevealed[gate] = true;
  game.phase = 'settled';
  delete game.phaseDeadline;
  activity(root, '本局已按 1:1 完成结算');
}

export function leaveRoom(root, userId, now) {
  const game = root.game;
  const player = game.players[userId];
  if (!player) return;
  player.left = true;
  player.connected = false;
  player.online = false;
  player.lastSeen = now;
  if (game.cutOwnerId === userId && game.phase === 'cutting' && !game.cutRank) {
    delete game.cutOwnerId;
    game.phase = 'cut_claim';
    game.phaseDeadline = now + CUT_CLAIM_MS;
  }
  for (const gate of GATES) if (game.selectors[gate] === userId && !game.combinations[gate]) delete game.selectors[gate];
  activity(root, '闲家主动离开，已生效下注保留');
}

function nextRound(root, userId) {
  const game = root.game;
  if (game.phase !== 'settled' || game.bankerId !== userId) throw new HttpError(400, '只有庄家能开始下一局');
  const next = newGame(root.nextGameId++, game.round + 1, game.players, game.roomId, game.ownerId, game.name);
  next.createdAt = game.createdAt;
  next.balanceMode = game.balanceMode;
  next.gameType = game.gameType;
  next.config = game.config;
  next.maxPlayers = game.maxPlayers;
  if (game.participantBalances) next.participantBalances = { ...game.participantBalances };
  next.refillCount = { ...(game.refillCount ?? {}) };
  next.totalPrincipal = { ...(game.totalPrincipal ?? {}) };
  next.completedGameIds = [...new Set([...(game.completedGameIds ?? []), game.id])];
  root.rooms[game.roomId] = next;
  root.game = next;
  activity(root, `开始第 ${next.round} 局`, next);
}

export function newGame(id, round, players, roomId, ownerId, name) {
  return {
    id, roomId, ownerId, name, status: 'open', createdAt: Date.now(), activity: [], round, phase: 'waiting',
    paused: false, waitingFor: [], players, bankerCandidates: ownerId ? [ownerId] : [], bankerId: ownerId, totalBet: 0,
    bets: [], deck: [], cursor: 0, hands: { chu: [], tian: [], mo: [], banker: [] }, combinations: {},
    selectors: {}, bankerRevealed: false, gateCardsRevealed: {}, results: {}, refillCount: {}, totalPrincipal: {},
  };
}

function running(root) {
  if (root.game.phase === 'dissolved') throw new HttpError(400, '房间已解散');
  return root.game;
}

function getUser(root, userId) {
  const user = root.users.find((candidate) => candidate.id === userId);
  if (!user) throw new HttpError(401, '用户不存在');
  return user;
}

export function balanceOf(root, game, userId, { allowMissing = false } = {}) {
  if (game.balanceMode === 'room-v2' && userId === game.ownerId) return bankerNet(root, game);
  if (game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2') {
    const balance = game.participantBalances?.[userId];
    if (Number.isSafeInteger(balance) && balance >= 0) return balance;
    if (allowMissing) return 0;
    throw new HttpError(409, '房间欢乐豆状态异常');
  }
  return getUser(root, userId).balance;
}

function changeBalance(root, game, userId, amount) {
  const current = balanceOf(root, game, userId);
  const next = current + amount;
  if (!Number.isSafeInteger(next) || (userId !== game.ownerId && next < 0)) {
    if (amount < 0) throw new HttpError(400, '欢乐豆余额不足');
    throw new HttpError(409, '结算余额异常');
  }
  if (game.balanceMode === 'room-v2' && userId === game.ownerId) return next;
  if (game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2') game.participantBalances[userId] = next;
  else getUser(root, userId).balance = next;
  return next;
}

export function activity(root, text, game = root.game) {
  game.activity ||= [];
  game.activity.unshift(text);
  game.activity = game.activity.slice(0, 12);
  root.activity = game.activity;
}

function ledger(root, userId, type, amount, balanceAfter, detail) {
  root.ledger.push({ userId, roomId: root.game.roomId, gameId: root.game.id, balanceScope: root.game.balanceMode ?? 'global-v1', type, amount, balanceAfter, detail, createdAt: new Date().toISOString() });
}

export function pruneRoundHistory(root, maxGames = MAX_RECORDED_GAMES) {
  root.ledger ||= [];
  root.ledgerSummary ||= {};
  const keepCount = Math.max(0, Number.isSafeInteger(maxGames) ? maxGames : MAX_RECORDED_GAMES);
  const rooms = Object.values(root.rooms ?? {});
  // A ledger-zero room reuses its game ID across rounds.
  const latest = new Map();
  for (const entry of root.ledger) {
    if (entry.type === 'zhajinhua_settlement') latest.set(entry.roomId, Math.max(latest.get(entry.roomId) ?? 0, entry.detail?.round ?? 0));
  }
  const before = root.ledger.length;
  root.ledger = root.ledger.filter(entry => entry.type !== 'zhajinhua_settlement' ||
    (entry.detail?.round ?? 0) > latest.get(entry.roomId) - keepCount);
  const currentGameIds = new Set(rooms.filter((room) => room.phase !== 'dissolved').map((room) => room.id));
  const previouslyCompleted = rooms.flatMap((room) => room.completedGameIds ?? []);
  const settlementCompleted = root.ledger
    .filter((entry) => Number.isInteger(entry.gameId) && SETTLEMENT_TYPES.has(entry.type) && !currentGameIds.has(entry.gameId))
    .map((entry) => entry.gameId);
  const completedGameIds = [...new Set([...previouslyCompleted, ...settlementCompleted])]
    .filter((gameId) => Number.isInteger(gameId) && !currentGameIds.has(gameId))
    .sort((left, right) => left - right);
  const keepIds = new Set(keepCount ? completedGameIds.slice(-keepCount) : []);
  const removedIds = new Set(completedGameIds.filter((gameId) => !keepIds.has(gameId)));
  if (!removedIds.size) return before !== root.ledger.length;

  const retained = [];
  for (const entry of root.ledger) {
    if (!removedIds.has(entry.gameId)) {
      retained.push(entry);
      continue;
    }
    const roomId = entry.roomId ?? 'friends-table';
    const userId = Number(entry.userId);
    if (!Number.isInteger(userId)) continue;
    const room = root.ledgerSummary[roomId] ||= { users: {}, gameIds: [] };
    const summary = room.users[userId] ||= { net: 0, totalBet: 0, gameIds: [] };
    if (entry.type !== 'refill_principal') summary.net += Number(entry.amount) || 0;
    if (entry.type === 'bet_locked') summary.totalBet += Math.abs(Number(entry.amount) || 0);
    if (SETTLEMENT_TYPES.has(entry.type) || entry.type === 'bet_locked') summary.gameIds.push(entry.gameId);
    room.gameIds ||= [];
    room.gameIds.push(entry.gameId);
  }
  for (const room of Object.values(root.ledgerSummary)) {
    room.gameIds = [...new Set(room.gameIds ?? [])].filter(Number.isInteger).sort((left, right) => left - right);
    for (const summary of Object.values(room.users ?? {})) summary.gameIds = [...new Set(summary.gameIds)].filter(Number.isInteger).sort((left, right) => left - right);
  }
  root.ledger = retained;
  for (const room of rooms) {
    const roomCompleted = new Set((room.completedGameIds ?? []).filter((gameId) => !removedIds.has(gameId) && !currentGameIds.has(gameId)));
    for (const entry of retained) {
      if (entry.roomId === room.roomId && SETTLEMENT_TYPES.has(entry.type) && !currentGameIds.has(entry.gameId)) roomCompleted.add(entry.gameId);
    }
    room.completedGameIds = [...roomCompleted].sort((left, right) => left - right).slice(-keepCount);
  }
  return true;
}

export function normalizeRefillFields(game) {
  if (!isRefillMap(game.refillCount)) game.refillCount = {};
  if (!isRefillMap(game.totalPrincipal)) game.totalPrincipal = {};
  if (game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2') {
    for (const [id, member] of Object.entries(game.players ?? {})) {
      const userId = Number(id);
      if (!Number.isInteger(userId) || userId === game.ownerId || member.role === 'spectator') continue;
      const { refillCount, totalPrincipal } = refillDetails(game, userId);
      game.refillCount[userId] = refillCount;
      game.totalPrincipal[userId] = totalPrincipal;
    }
  }
}

function isRefillMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

export function refillDetails(game, userId) {
  if (userId === game.ownerId) return { refillCount: 0, totalPrincipal: 0 };
  const member = game.players[userId];
  let refillCount = isRefillMap(game.refillCount) ? game.refillCount[userId] : undefined;
  let totalPrincipal = isRefillMap(game.totalPrincipal) ? game.totalPrincipal[userId] : undefined;
  if (member?.role === 'spectator') return { refillCount: refillCount ?? 0, totalPrincipal: 0 };
  if ((game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2') && member) {
    if (!Number.isSafeInteger(refillCount) || refillCount < 0) refillCount = 0;
    if (!Number.isSafeInteger(totalPrincipal) || totalPrincipal < 0) totalPrincipal = 10000 + refillCount * 5000;
  }
  return { refillCount: refillCount ?? 0, totalPrincipal: totalPrincipal ?? 10000 };
}

export function bankerNet(root, game) {
  const summarized = Number(root.ledgerSummary?.[game.roomId]?.users?.[game.ownerId]?.net) || 0;
  return summarized + root.ledger
    .filter((entry) => entry.roomId === game.roomId && entry.userId === game.ownerId && ['banker_win', 'banker_loss'].includes(entry.type))
    .reduce((sum, entry) => sum + entry.amount, 0);
}

export function participantStats(root, game) {
  const users = new Map(root.users.map((user) => [user.id, user]));
  const knownGameIds = new Set([game.id, ...(game.completedGameIds ?? [])]);
  const roomLedger = root.ledger.filter((entry) => entry.roomId === game.roomId
    || (!entry.roomId && (game.roomId === 'friends-table' || knownGameIds.has(entry.gameId))));
  const archivedRoom = root.ledgerSummary?.[game.roomId] ?? {};
  const archivedUsers = archivedRoom.users ?? {};
  const ids = new Set([
    game.ownerId, ...Object.keys(game.players).map(Number), ...game.bets.map((bet) => bet.userId), ...roomLedger.map((entry) => entry.userId), ...Object.keys(archivedUsers).map(Number),
  ].filter(Number.isInteger));
  const settledRoundIds = new Set(roomLedger.filter((entry) => SETTLEMENT_TYPES.has(entry.type)).map((entry) => entry.gameId));
  const archivedRoomIds = new Set(archivedRoom.gameIds ?? Object.values(archivedUsers).flatMap((summary) => summary.gameIds ?? []));
  const stats = [...ids].map((userId) => {
    const entries = roomLedger.filter((entry) => entry.userId === userId);
    const ownRounds = new Set(entries.map((entry) => entry.gameId));
    const user = users.get(userId);
    const membershipRole = game.players[userId]?.role ?? 'player';
    const finalBalance = balanceOf(root, game, userId, { allowMissing: true });
    const { refillCount, totalPrincipal } = refillDetails(game, userId);
    const ledgerNet = (archivedUsers[userId]?.net ?? 0) + entries.filter((entry) => entry.type !== 'refill_principal').reduce((sum, entry) => sum + entry.amount, 0);
    const playerNet = game.balanceMode === 'room-v1' || game.balanceMode === 'room-v2' ? finalBalance - totalPrincipal : ledgerNet;
    return {
      userId: String(userId), name: user?.username ?? game.players[userId]?.username ?? String(userId),
      role: userId === game.ownerId ? 'banker' : membershipRole,
      net: userId === game.ownerId ? bankerNet(root, game) : membershipRole === 'spectator' ? 0 : playerNet,
      totalBet: (archivedUsers[userId]?.totalBet ?? 0) + entries.filter((entry) => entry.type === 'bet_locked').reduce((sum, entry) => sum + Math.abs(entry.amount), 0),
      roundsPlayed: userId === game.ownerId
        ? (archivedRoom.roundCount ?? new Set([...archivedRoomIds, ...settledRoundIds]).size)
        : (archivedUsers[userId]?.roundCount ?? new Set([...(archivedUsers[userId]?.gameIds ?? []), ...ownRounds]).size),
      balance: finalBalance,
      finalBalance,
      totalPrincipal,
      refillCount: membershipRole === 'spectator' ? 0 : refillCount,
    };
  });
  return stats;
}

