import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { publicAdminRoomDetail, publicAdminRooms } from '../cloudflare-deploy/src/_shared/adminRooms.js';

function state() {
  return {
    users: [{ id: 1, username: '庄家', password_hash: 'secret' }],
    rooms: {
      'room-1': {
        id: 8,
        roomId: 'room-1',
        name: '逻辑调试房',
        status: 'open',
        createdAt: 100,
        round: 3,
        phase: 'gate_selection',
        ownerId: 1,
        bankerId: 1,
        players: {
          1: { userId: 1, username: '庄家', role: 'player', online: true, connected: true, left: false, lastSeen: 99 },
          2: { userId: 2, username: '闲家', role: 'player', online: true, connected: true, left: false, lastSeen: 98 },
          3: { userId: 3, username: '旁观者', role: 'spectator', online: false, connected: false, left: true, lastSeen: 97 },
        },
        bets: [{ userId: 2, username: '闲家', gate: 'tian', amount: 500, settled: false }],
        totalBet: 500,
        limit: 1000,
        balanceMode: 'room-v2',
        participantBalances: { 2: 9500 },
        hands: {
          banker: [{ id: 'spade-3', rank: 3, suit: 'spade' }],
          tian: [{ id: 'heart-4', rank: 4, suit: 'heart' }],
          chu: [],
          mo: [],
        },
        combinations: {
          banker: {
            head: [{ id: 'spade-3', rank: 3, suit: 'spade' }],
            tail: [{ id: 'heart-4', rank: 4, suit: 'heart' }],
            headStrength: { kind: 'normal', primary: 3 },
            tailStrength: { kind: 'normal', primary: 4 },
          },
        },
        selectors: { tian: 2 },
        gateCardsRevealed: { tian: true },
        bankerRevealed: false,
        activity: ['闲家已下注'],
      },
    },
    processedRequests: { secret: 1 },
  } as any;
}

describe('管理员房间只读调试投影', () => {
  it('列出全部房间并正确统计当前轮次和在线人数', () => {
    const rooms = publicAdminRooms(state(), 100);
    assert.equal(publicAdminRooms(state(), 45_099)[0].onlineCount, 0);
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].roomId, 'room-1');
    assert.equal(rooms[0].round, 3);
    assert.equal(rooms[0].onlineCount, 2);
    assert.equal(rooms[0].memberCount, 2);
    assert.equal(rooms[0].spectatorCount, 0);
    assert.equal(rooms[0].phaseLabel, '庄闲同步拆牌');
  });

  it('只列出当前存活房间，已解散房间不显示且详情不可读取', () => {
    const root = state();
    root.rooms['room-dissolved'] = {
      ...structuredClone(root.rooms['room-1']),
      roomId: 'room-dissolved',
      name: '已解散房间',
      status: 'dissolved',
      phase: 'dissolved',
      dissolvedAt: 200,
    };

    assert.deepEqual(publicAdminRooms(root).map((room) => room.roomId), ['room-1']);
    assert.equal(publicAdminRoomDetail(root, 'room-dissolved'), null);
  });

  it('状态或阶段任一标记为已解散时都不会显示', () => {
    const root = state();
    root.rooms['status-dissolved'] = {
      ...structuredClone(root.rooms['room-1']),
      roomId: 'status-dissolved',
      status: 'dissolved',
      phase: 'waiting',
    };
    root.rooms['phase-dissolved'] = {
      ...structuredClone(root.rooms['room-1']),
      roomId: 'phase-dissolved',
      status: 'open',
      phase: 'dissolved',
    };

    assert.deepEqual(publicAdminRooms(root).map((room) => room.roomId), ['room-1']);
  });

  it('详情返回真实私有手牌、锁定牌型和下注信息', () => {
    const detail = publicAdminRoomDetail(state(), 'room-1');
    assert.ok(detail);
    assert.deepEqual(detail.hands.banker.cards, [{ id: 'spade-3', rank: 3, suit: 'spade' }]);
    assert.equal(detail.hands.banker.locked, true);
    assert.equal(detail.hands.banker.combination.head.label, '3 点');
    assert.equal(detail.hands.tian.locked, false);
    assert.equal(detail.bets[0].gateLabel, '天门');
    assert.equal(detail.players.find((player: any) => player.userId === '2')?.balance, 9500);
  });

  it('投影不泄漏牌堆、用户密码、请求幂等记录或完整根状态', () => {
    const detail = publicAdminRoomDetail(state(), 'room-1') as any;
    const serialized = JSON.stringify(detail);
    assert.equal('deck' in detail, false);
    assert.equal('processedRequests' in detail, false);
    assert.equal(serialized.includes('password_hash'), false);
    assert.equal(serialized.includes('secret'), false);
  });

  it('不存在的房间返回 null 且不改变原状态', () => {
    const root = state();
    const before = structuredClone(root);
    assert.equal(publicAdminRoomDetail(root, 'missing'), null);
    publicAdminRooms(root);
    publicAdminRoomDetail(root, 'room-1');
    assert.deepEqual(root, before);
  });
});
