import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyAction, applyActionOnce, createRoom, joinGame, listRooms, participantStats, pruneRoundHistory, runDueTimeouts, toClientState } from '../cloudflare-deploy/src/_shared/engine.js';
import { buildHand, compareGateToBanker } from '../cloudflare-deploy/src/_shared/rules.js';
import { seed, createBlankState } from '../cloudflare-deploy/src/_shared/seed.js';

function user(id: number) {
  return { id, username: `用户${id}`, balance: 1000, password_hash: 'test', created_at: '' };
}

function root() {
  return {
    schemaVersion: 2, nextRoomId: 1, nextGameId: 1,
    users: Array.from({ length: 25 }, (_, index) => user(index + 1)),
    rooms: {}, game: undefined, activity: [], ledger: [], processedRequests: {},
  } as any;
}

describe('云端多房间旁观权限与累计统计', () => {
  for (const gameType of ['push_stone', 'zhajinhua', 'niuniu'] as const) {
    it(`${gameType} 解散权限只取决于房主身份，房主可不在牌桌成员列表`, () => {
      const state = root();
      const [host, guest] = state.users;
      const room = createRoom(state, host, '大厅解散测试', 1, { gameType });
      joinGame(state, guest, 2, room.roomId, 'player');
      delete room.players[host.id];
      if (gameType === 'push_stone') room.bankerId = guest.id;

      const action = { type: 'DISSOLVE_ROOM', requestId: 'lobby-dissolve' };
      assert.throws(() => applyActionOnce(state, guest, action, 3, room.roomId),
        { status: 403, message: '只有房主能解散房间' });
      assert.equal(applyActionOnce(state, host, action, 3, room.roomId), true);
      assert.equal(room.phase, 'dissolved');
      assert.doesNotThrow(() => toClientState(state, host.id, 3, room.roomId));
      assert.deepEqual(listRooms(state, host.id, 3), []);
    });
  }

  it('空白初始态为 0 用户、0 房间且大厅列表为空', () => {
    const state = createBlankState('520saima');
    assert.equal(state.inviteCode, '520saima');
    assert.equal(state.users.length, 0);
    assert.equal(Object.keys(state.rooms).length, 0);
    assert.equal(state.ledger.length, 0);
    assert.deepEqual(listRooms(state, 1), []);
  });

  it('默认房间使用推大十用户可见名称且保留内部 room id', () => {
    assert.equal(seed.rooms['friends-table'].name, '推大十好友局');
    assert.equal(seed.game.roomId, 'friends-table');
  });

  it('服务端持久化旁观角色并拒绝旁观者执行游戏动作', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '测试房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'spectator');
    assert.equal(room.players[2].role, 'spectator');
    assert.throws(() => applyAction(state, state.users[1], { type: 'PLACE_BET', payload: { gate: 'heaven', amount: 10 } }, 3, room.roomId), (error: any) => {
      assert.equal(error.status, 403);
      assert.equal(error.message, '旁观者不能参与牌局操作');
      return true;
    });
    assert.doesNotThrow(() => applyAction(state, state.users[1], { type: 'LEAVE_ROOM' }, 4, room.roomId));
  });

  it('大厅分别返回真实参与者和旁观者人数', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '人数房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    joinGame(state, state.users[2], 3, room.roomId, 'spectator');
    const summary = listRooms(state, 1)[0];
    assert.equal(state.rooms[room.roomId].name, '人数房间');
    assert.equal(summary.playerCount, 2);
    assert.equal(summary.spectatorCount, 1);
    assert.equal(summary.memberCount, 3);
  });

  it('新房间仅闲家发放独立欢乐豆且重复加入不重置', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '欢乐豆房间', 1);
    assert.equal(room.balanceMode, 'room-v2');
    assert.equal(room.participantBalances[1], undefined);
    assert.equal(state.users[0].balance, 1000);
    assert.equal(toClientState(state, 1, 1, room.roomId).players.find((entry: any) => entry.id === '1')?.beans, 0);

    joinGame(state, state.users[1], 2, room.roomId, 'player');
    joinGame(state, state.users[2], 3, room.roomId, 'spectator');
    assert.equal(room.participantBalances[2], 10000);
    assert.equal(room.participantBalances[3], undefined);
    room.participantBalances[2] = 1750;
    joinGame(state, state.users[1], 4, room.roomId, 'player');
    assert.equal(room.participantBalances[2], 1750);
  });

  it('闲家仅余额为零时每房最多补领两次且旧房间字段兼容', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '补领房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    joinGame(state, state.users[2], 3, room.roomId, 'spectator');
    assert.throws(() => applyAction(state, state.users[1], { type: 'REFILL_BEANS' }, 3, room.roomId), /余额为 0/);
    assert.throws(() => applyAction(state, state.users[0], { type: 'REFILL_BEANS' }, 4, room.roomId), /房主不能补领/);
    assert.throws(() => applyAction(state, state.users[2], { type: 'REFILL_BEANS' }, 5, room.roomId), /旁观者/);
    assert.throws(() => applyAction(state, state.users[3], { type: 'REFILL_BEANS' }, 6, room.roomId), /请先进入房间/);

    room.participantBalances[2] = 0;
    applyAction(state, state.users[1], { type: 'REFILL_BEANS' }, 7, room.roomId);
    assert.equal(room.participantBalances[2], 5000);
    assert.equal(room.refillCount[2], 1);
    assert.equal(room.totalPrincipal[2], 15000);
    room.participantBalances[2] = 0;
    applyAction(state, state.users[1], { type: 'REFILL_BEANS' }, 8, room.roomId);
    assert.equal(room.refillCount[2], 2);
    assert.equal(room.totalPrincipal[2], 20000);
    room.participantBalances[2] = 0;
    assert.throws(() => applyAction(state, state.users[1], { type: 'REFILL_BEANS' }, 9, room.roomId), /最多补领 2 次/);

    delete room.refillCount;
    delete room.totalPrincipal;
    room.participantBalances[2] = 0;
    const migrated = toClientState(state, 2, 10, room.roomId);
    assert.equal(migrated.refillCount, 0);
    assert.equal(migrated.totalPrincipal, 10000);
    assert.equal(migrated.canRefill, true);
  });

  it('REFILL_BEANS 接入 requestId 幂等体系且兼容旧 Blob 缺失或零时间戳记录', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '幂等补领房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    delete state.processedRequests;
    room.participantBalances[2] = 0;
    const action = { type: 'REFILL_BEANS', requestId: 'refill-001' };
    assert.equal(applyActionOnce(state, state.users[1], action, 3, room.roomId), true);
    assert.equal(applyActionOnce(state, state.users[1], action, 4, room.roomId), false);
    assert.equal(room.participantBalances[2], 5000);
    assert.equal(room.refillCount[2], 1);
    assert.equal(state.ledger.filter((entry: any) => entry.type === 'refill_principal').length, 1);

    state.processedRequests['2:legacy-zero'] = 0;
    assert.equal(applyActionOnce(state, state.users[1], { type: 'REFILL_BEANS', requestId: 'legacy-zero' }, 5, room.roomId), false);
  });

  it('下一局继承补领次数、本金和房间余额', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '跨局补领房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    room.participantBalances[2] = 0;
    applyActionOnce(state, state.users[1], { type: 'REFILL_BEANS', requestId: 'next-r1' }, 2, room.roomId);
    room.phase = 'settled';
    applyActionOnce(state, state.users[0], { type: 'NEXT_ROUND', requestId: 'next-round' }, 3, room.roomId);
    const next = state.rooms[room.roomId];
    assert.equal(next.round, 2);
    assert.equal(next.participantBalances[2], 5000);
    assert.equal(next.refillCount[2], 1);
    assert.equal(next.totalPrincipal[2], 15000);
  });

  it('云端打炮只允许切牌点数 5 或 9', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '打炮规则房间', 1);
    room.phase = 'deal_choice';
    room.bankerId = 1;
    room.cutRank = 4;
    room.firstPosition = 'mo';
    room.deck = Array.from({ length: 32 }, (_, index) => ({ id: `card-${index}`, rank: 3 + (index % 8), suit: 'spade' }));
    assert.throws(() => applyAction(state, state.users[0], { type: 'SELECT_CANNON' }, 2, room.roomId), /切牌点数为 5 或 9/);
    room.cutRank = 9;
    room.firstPosition = 'banker';
    assert.doesNotThrow(() => applyAction(state, state.users[0], { type: 'SELECT_CANNON' }, 3, room.roomId));
    assert.equal(room.hands.banker.length, 4);
  });

  it('庄家无余额限制可任设正整数上限，闲家仍使用房间欢乐豆', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '独立资金房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    applyAction(state, state.users[0], { type: 'START_GAME' }, 3, room.roomId);
    assert.doesNotThrow(() => applyAction(state, state.users[0], { type: 'SET_LIMIT', payload: { limit: 50000 } }, 4, room.roomId));
    assert.equal(room.limit, 50000);
    room.phase = 'limit_setting';
    assert.throws(() => applyAction(state, state.users[0], { type: 'SET_LIMIT', payload: { limit: 0 } }, 5, room.roomId), /必须为正整数/);
    room.phase = 'betting';
    applyAction(state, state.users[1], { type: 'PLACE_BET', payload: { gate: 'heaven', amount: 300 } }, 6, room.roomId);
    applyAction(state, state.users[1], { type: 'PLACE_BET', payload: { gate: 'heaven', amount: 200 } }, 7, room.roomId);
    assert.equal(room.participantBalances[2], 9500);
    assert.equal(room.bets.filter((bet: any) => bet.userId === 2 && bet.gate === 'tian').length, 1);
    assert.equal(room.bets.find((bet: any) => bet.userId === 2 && bet.gate === 'tian')?.amount, 500);
    assert.equal(state.ledger.filter((entry: any) => entry.userId === 2 && entry.type === 'bet_locked').length, 2);
    assert.equal(state.users[1].balance, 1000);
    assert.equal(state.ledger.at(-1).balanceScope, 'room-v2');
    state.ledger.push({ roomId: room.roomId, gameId: room.id, userId: 1, type: 'banker_loss', amount: -12000 });
    assert.equal(toClientState(state, 1, 8, room.roomId).bankerNet, -12000);
    assert.equal(toClientState(state, 1, 8, room.roomId).players.find((entry: any) => entry.id === '1')?.beans, -12000);
  });

  it('房间最多容纳二十名未离开成员', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '满员房间', 1);
    for (let id = 2; id <= 20; id += 1) joinGame(state, state.users[id - 1], id, room.roomId, id % 2 ? 'spectator' : 'player');
    assert.equal(listRooms(state, 1)[0].canJoin, false);
    assert.throws(() => joinGame(state, state.users[20], 21, room.roomId, 'spectator'), (error: any) => error.status === 409 && /最多 20 人/.test(error.message));
  });

  it('participantStats 按 roomId 汇总至少两局且全桌净变化为零', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '累计房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    room.id = 3;
    room.completedGameIds = [1, 2];
    state.ledger.push(
      { roomId: room.roomId, gameId: 1, userId: 2, type: 'bet_locked', amount: -100 },
      { roomId: room.roomId, gameId: 1, userId: 1, type: 'banker_win', amount: 100 },
      { roomId: room.roomId, gameId: 2, userId: 2, type: 'bet_locked', amount: -50 },
      { roomId: room.roomId, gameId: 2, userId: 2, type: 'bet_return_and_win', amount: 100 },
      { roomId: room.roomId, gameId: 2, userId: 1, type: 'banker_loss', amount: -50 },
    );
    room.participantBalances[2] = 9950;
    const stats = participantStats(state, room);
    const banker = stats.find((entry: any) => entry.userId === '1');
    const player = stats.find((entry: any) => entry.userId === '2');
    assert.deepEqual({ net: banker.net, roundsPlayed: banker.roundsPlayed, totalBet: banker.totalBet }, { net: 50, roundsPlayed: 2, totalBet: 0 });
    assert.deepEqual({ net: player.net, roundsPlayed: player.roundsPlayed, totalBet: player.totalBet }, { net: -50, roundsPlayed: 2, totalBet: 150 });
    assert.equal(stats.reduce((sum: number, entry: any) => sum + entry.net, 0), 0);
  });

  it('全局仅保留最近 100 个已完成 gameId 明细并将旧流水幂等汇总', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '历史裁剪房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    room.id = 106;
    room.phase = 'betting';
    room.completedGameIds = Array.from({ length: 105 }, (_, index) => index + 1);
    for (let gameId = 1; gameId <= 105; gameId += 1) {
      state.ledger.push(
        { roomId: room.roomId, gameId, userId: 2, type: 'bet_locked', amount: -10 },
        { roomId: room.roomId, gameId, userId: 1, type: 'banker_win', amount: 10 },
      );
      if (gameId <= 5) state.ledger.push({ roomId: room.roomId, gameId, userId: 2, type: 'refill_principal', amount: 5000 });
    }
    // The current unfinished game must never be archived.
    state.ledger.push({ roomId: room.roomId, gameId: 106, userId: 1, type: 'round_started', amount: 0 });

    assert.equal(pruneRoundHistory(state), true);
    assert.deepEqual(room.completedGameIds, Array.from({ length: 100 }, (_, index) => index + 6));
    assert.deepEqual([...new Set(state.ledger.filter((entry: any) => entry.gameId <= 105).map((entry: any) => entry.gameId))], Array.from({ length: 100 }, (_, index) => index + 6));
    assert.equal(state.ledger.some((entry: any) => entry.gameId === 106), true);
    assert.deepEqual(state.ledgerSummary[room.roomId].gameIds, [1, 2, 3, 4, 5]);
    assert.deepEqual(state.ledgerSummary[room.roomId].users[1], { net: 50, totalBet: 0, gameIds: [1, 2, 3, 4, 5] });
    assert.deepEqual(state.ledgerSummary[room.roomId].users[2], { net: -50, totalBet: 50, gameIds: [1, 2, 3, 4, 5] });
    const before = structuredClone(state);
    assert.equal(pruneRoundHistory(state), false);
    assert.deepEqual(state, before);

    const stats = participantStats(state, room);
    assert.equal(stats.find((entry: any) => entry.userId === '1')?.net, 1050);
    assert.equal(stats.find((entry: any) => entry.userId === '2')?.net, 0);
    assert.equal(stats.find((entry: any) => entry.userId === '2')?.totalBet, 1050);
    assert.equal(stats.find((entry: any) => entry.userId === '2')?.roundsPlayed, 105);
    const view = toClientState(state, 1, 3, room.roomId);
    assert.equal(view.bankerNet, 1050);
    assert.equal(view.players.find((entry: any) => entry.id === '1')?.beans, 1050);
  });

  it('跨房间按全局 gameId 裁剪而非每房各保留 100 局', () => {
    const state = root();
    const first = createRoom(state, state.users[0], '第一房间', 1);
    const second = createRoom(state, state.users[1], '第二房间', 2);
    first.id = 121;
    second.id = 122;
    first.completedGameIds = Array.from({ length: 60 }, (_, index) => index + 1);
    second.completedGameIds = Array.from({ length: 60 }, (_, index) => index + 61);
    for (let gameId = 1; gameId <= 120; gameId += 1) {
      const target = gameId <= 60 ? first : second;
      state.ledger.push({ roomId: target.roomId, gameId, userId: target.ownerId, type: 'banker_win', amount: 1 });
    }
    assert.equal(pruneRoundHistory(state), true);
    assert.equal(new Set(state.ledger.map((entry: any) => entry.gameId)).size, 100);
    assert.equal(Math.min(...state.ledger.map((entry: any) => entry.gameId)), 21);
    assert.deepEqual(first.completedGameIds, Array.from({ length: 40 }, (_, index) => index + 21));
    assert.equal(second.completedGameIds.length, 60);
  });

  it('云端普通模式保留庄闲可见性，旁观者全程只收到牌背', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '可见性房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    joinGame(state, state.users[2], 3, room.roomId, 'player');
    joinGame(state, state.users[3], 4, room.roomId, 'spectator');
    room.phase = 'gate_selection'; room.mode = 'normal'; room.bankerId = 1;
    room.hands.tian = [{ id: 'spade-3', rank: 3, suit: 'spade' }, { id: 'heart-4', rank: 4, suit: 'heart' }];
    room.hands.chu = [{ id: 'club-5', rank: 5, suit: 'club' }, { id: 'diamond-6', rank: 6, suit: 'diamond' }];
    room.hands.mo = [{ id: 'spade-7', rank: 7, suit: 'spade' }, { id: 'heart-8', rank: 8, suit: 'heart' }];
    room.hands.banker = [
      { id: 'club-9', rank: 9, suit: 'club' }, { id: 'diamond-10', rank: 10, suit: 'diamond' },
      { id: 'spade-5', rank: 5, suit: 'spade' }, { id: 'heart-6', rank: 6, suit: 'heart' },
    ];
    room.selectors.tian = 2;

    const bankerView = toClientState(state, 1, 1, room.roomId);
    for (const gate of Object.values(bankerView.gates) as any[]) assert.ok(gate.hand.cards.every((card: any) => card.hidden));

    for (const viewerId of [2, 3]) {
      const view = toClientState(state, viewerId, 1, room.roomId);
      for (const gate of Object.values(view.gates) as any[]) assert.ok(gate.hand.cards.every((card: any) => !card.hidden));
      assert.ok(view.bankerHand.cards.every((card: any) => card.hidden));
    }

    assert.throws(() => toClientState(state, 5, 1, room.roomId), (error: any) => error.status === 403 && /请先进入房间/.test(error.message));
    room.combinations.banker = buildHand(room.hands.banker, room.hands.banker.slice(0, 2).map((card: any) => card.id));
    const lockedBankerView = toClientState(state, 1, 1, room.roomId);
    for (const gate of Object.values(lockedBankerView.gates) as any[]) assert.ok(gate.hand.cards.every((card: any) => !card.hidden));

    room.bets.push({ userId: 2, username: state.users[1].username, gate: 'tian', amount: 100, settled: true });
    for (const phase of ['deal_choice', 'gate_selection', 'settled', 'dissolved']) {
      room.phase = phase;
      room.bankerRevealed = ['settled', 'dissolved'].includes(phase);
      if (room.bankerRevealed) room.results.tian = 'gate';
      const view = toClientState(state, 4, 1, room.roomId);
      for (const hand of [view.bankerHand, ...Object.values(view.gates).map(gate => gate.hand)]) {
        assert.equal(hand.hidden, true);
        assert.deepEqual(hand.cards, Array.from({ length: hand.dealtCount }, () => ({ hidden: true })));
        assert.equal('head' in hand || 'tail' in hand, false);
      }
      if (room.bankerRevealed) {
        assert.equal(view.gates.heaven.result, 'win');
        assert.deepEqual(view.roundResults, [{ userId: '2', net: 100 }, { userId: '1', net: -100 }]);
      }
    }
  });

  it('云端持久化三玩法配置并为局中入房的玩家预留座位', () => {
    const state = root();
    const push = createRoom(state, state.users[0], '推大十房间', 1);
    const zjh = createRoom(state, state.users[1], '炸金花房间', 2, { gameType: 'zhajinhua', config: { bonusAmount: 0 } });
    const nn = createRoom(state, state.users[2], '抢庄牛牛房间', 3, { gameType: 'niuniu', config: { betMultipliers: [1, 2, 4, 8] } });
    assert.deepEqual(listRooms(state, 1).map(room => [room.gameType, room.maxPlayers, room.balanceMode]),
      [['niuniu', 10, 'ledger-zero'], ['zhajinhua', 10, 'ledger-zero'], ['push_stone', 20, 'room-v2']]);
    assert.deepEqual(nn.config.betMultipliers, [1, 2, 4, 8]);
    assert.equal(zjh.config.bonusAmount, 0);
    assert.equal(nn.participantBalances[3], 0);
    assert.throws(() => createRoom(state, state.users[3], '无效房间', 4, { gameType: 'niuniu', config: { betMultipliers: [1, 2, 3, 8] } }),
      (error: any) => error.status === 400);
    assert.throws(() => applyAction(state, state.users[2], { type: 'START_GAME' }, 3, nn.roomId), /当前阶段无法执行此操作/);
    assert.equal(push.phase, 'waiting');

    nn.phase = 'grab_banker';
    assert.equal(joinGame(state, state.users[3], 4, nn.roomId, 'player').role, 'spectator');
    assert.equal(nn.players[4].pendingSeat, true);
    assert.equal(nn.participantBalances[4], undefined);
    assert.deepEqual(toClientState(state, 4, 4, nn.roomId).seats.map(seat => seat.cards), [{ hidden: true }]);
    nn.phase = 'settled';
    assert.equal(runDueTimeouts(state, 5, nn.roomId), true);
    assert.equal(nn.players[4].role, 'player');
    assert.equal(nn.participantBalances[4], 0);
    nn.participantBalances = { 3: -12, 4: 12 };
    applyAction(state, state.users[2], { type: 'DISSOLVE_ROOM' }, 6, nn.roomId);
    assert.deepEqual(nn.participantStats.map(entry => entry.net), [12, -12]);
  });

  it('云端普通模式允许庄闲在同一阶段拆牌，庄家可后提交', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '同步拆牌房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    room.phase = 'gate_selection'; room.mode = 'normal'; room.bankerId = 1;
    room.bets = [{ userId: 2, username: '用户2', gate: 'tian', amount: 100, settled: false }];
    room.selectors.tian = 2;
    room.hands.banker = [
      { id: 'spade-3', rank: 3, suit: 'spade' }, { id: 'heart-10', rank: 10, suit: 'heart' },
      { id: 'club-5', rank: 5, suit: 'club' }, { id: 'diamond-9', rank: 9, suit: 'diamond' },
    ];
    room.hands.tian = [
      { id: 'heart-3', rank: 3, suit: 'heart' }, { id: 'club-10', rank: 10, suit: 'club' },
      { id: 'diamond-5', rank: 5, suit: 'diamond' }, { id: 'spade-9', rank: 9, suit: 'spade' },
    ];
    assert.throws(() => applyAction(state, state.users[0], { type: 'ARRANGE_HAND', payload: { seat: 'banker', selectedCardIds: ['spade-3', 'spade-3'] } }, 2, room.roomId), /不重复/);
    applyAction(state, state.users[1], { type: 'ARRANGE_HAND', payload: { seat: 'heaven', selectedCardIds: ['heart-3', 'club-10'] } }, 3, room.roomId);
    assert.equal(room.phase, 'gate_selection');
    assert.ok(room.combinations.tian);
    assert.equal(room.combinations.banker, undefined);
    applyAction(state, state.users[0], { type: 'ARRANGE_HAND', payload: { seat: 'banker', selectedCardIds: ['club-5', 'diamond-9'] } }, 4, room.roomId);
    assert.equal(room.phase, 'settled');
    assert.ok(room.combinations.banker.headStrength.primary <= room.combinations.banker.tailStrength.primary);
  });

  it('云端逐组庄大半点：双严格大胜、两组庄占优负、一胜一负为本', () => {
    const hand = (head: number, tail: number) => ({ head: [], tail: [], headStrength: { kind: 'normal', primary: head, high: head }, tailStrength: { kind: 'normal', primary: tail, high: tail } });
    assert.equal(compareGateToBanker(hand(4, 8), hand(3, 7)), 'gate');
    assert.equal(compareGateToBanker(hand(2, 6), hand(3, 7)), 'banker');
    assert.equal(compareGateToBanker(hand(4, 6), hand(3, 7)), 'draw');
    assert.equal(compareGateToBanker(hand(3, 8), hand(3, 7)), 'draw');
    assert.equal(compareGateToBanker(hand(2, 7), hand(3, 7)), 'banker');
    assert.equal(compareGateToBanker(hand(3, 7), hand(3, 7)), 'banker');
  });

  it('解散房间会冻结全员统计并将所有成员退出牌桌', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '解散统计房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    joinGame(state, state.users[2], 3, room.roomId, 'spectator');
    room.phase = 'settled';
    state.ledger.push(
      { roomId: room.roomId, gameId: room.id, userId: 1, type: 'banker_win', amount: 100 },
      { roomId: room.roomId, gameId: room.id, userId: 2, type: 'bet_locked', amount: -100 },
    );
    applyAction(state, state.users[0], { type: 'DISSOLVE_ROOM' }, 10, room.roomId);
    assert.equal(room.status, 'dissolved');
    assert.ok(Object.values(room.players).every((member: any) => member.left && !member.online));
    assert.equal(room.participantStats.find((entry: any) => entry.userId === '1')?.net, 100);
    assert.equal(room.participantStats.find((entry: any) => entry.userId === '2')?.net, 0);
    assert.equal(listRooms(state, 2).length, 0);
    assert.equal(toClientState(state, 2, 11, room.roomId).participantStats.length, 3);
  });

  it('解散冻结统计按两次补领后的 20000 本金计算且房主成员读取相同 state', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '补领解散房间', 1);
    joinGame(state, state.users[1], 2, room.roomId, 'player');
    room.participantBalances[2] = 0;
    applyActionOnce(state, state.users[1], { type: 'REFILL_BEANS', requestId: 'r1' }, 2, room.roomId);
    room.participantBalances[2] = 0;
    applyActionOnce(state, state.users[1], { type: 'REFILL_BEANS', requestId: 'r2' }, 3, room.roomId);
    room.participantBalances[2] = 4500;
    state.ledger.push({ roomId: room.roomId, gameId: room.id, userId: 1, type: 'banker_win', amount: 700 });
    room.phase = 'settled';
    applyActionOnce(state, state.users[0], { type: 'DISSOLVE_ROOM', requestId: 'd1' }, 4, room.roomId);
    const ownerState = toClientState(state, 1, 5, room.roomId);
    const memberState = toClientState(state, 2, 5, room.roomId);
    assert.deepEqual(ownerState.participantStats, memberState.participantStats);
    const player = ownerState.participantStats.find((entry: any) => entry.userId === '2');
    assert.deepEqual({ finalBalance: player.finalBalance, totalPrincipal: player.totalPrincipal, refillCount: player.refillCount, net: player.net }, { finalBalance: 4500, totalPrincipal: 20000, refillCount: 2, net: -15500 });
    assert.equal(ownerState.participantStats.find((entry: any) => entry.userId === '1').net, 700);
  });

  it('仍有未结算下注时禁止解散房间', () => {
    const state = root();
    const room = createRoom(state, state.users[0], '安全房间', 1);
    room.bets.push({ userId: 2, username: '用户2', gate: 'tian', amount: 10, settled: false });
    assert.throws(() => applyAction(state, state.users[0], { type: 'DISSOLVE_ROOM' }, 2, room.roomId), (error: any) => error.status === 409 && /未结算下注/.test(error.message));
    assert.notEqual(room.phase, 'dissolved');
  });
});
