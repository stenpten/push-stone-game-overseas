import type { Card, GateId, PushStoneState, Suit } from './types'

const card = (rank: number, suit: Suit): Card => ({ id: `${suit}-${rank}`, rank, suit })
const bets = (gate: GateId) => gate === 'heaven'
  ? [{ playerId: 'u2', playerName: '陈远', gate, amount: 300 }, { playerId: 'u3', playerName: '周宁', gate, amount: 200 }]
  : gate === 'exit' ? [{ playerId: 'u1', playerName: '沈知行', gate, amount: 500 }] : []

export const demoState: PushStoneState = {
  gameType: 'push_stone', config: {}, maxPlayers: 20, balanceMode: 'room-v2',
  roomId: 'friends-table', round: 18, phase: 'dealing', phaseLabel: '分轮发牌', countdown: 16,
  players: [
    { id: 'u1', name: '沈知行', beans: 0, online: true, isSelf: true },
    { id: 'u2', name: '陈远', beans: 7350, online: true },
    { id: 'u3', name: '周宁', beans: 9100, online: true },
    { id: 'u4', name: '林川', beans: 6800, online: true, isBanker: true },
    { id: 'u5', name: '许昭', beans: 5450, online: false },
  ],
  selfId: 'u1', bankerId: 'u4', bankerCandidates: ['u2', 'u4'], limit: 3000, accepted: 1000, bankerNet: 0,
  cutOwnerId: 'u2', cutRank: 8, firstSeat: 'banker', remainingPerSeat: 2, refillCount: 1, totalPrincipal: 10000, canRefill: true,
  bankerHand: { cards: [card(10,'spade'), card(6,'heart')], dealtCount: 2 },
  gates: {
    heaven: { id: 'heaven', bets: bets('heaven'), hand: { cards: [card(9,'diamond'), card(3,'club')], dealtCount: 2 } },
    exit: { id: 'exit', bets: bets('exit'), hand: { cards: [card(7,'heart'), card(5,'spade')], dealtCount: 2 } },
    end: { id: 'end', bets: [], hand: { cards: [card(4,'club'), card(8,'diamond')], dealtCount: 2 } },
  },
  activity: ['沈知行本局余额归零，可补领 5,000 豆', '林川选择每门发 2 张', '陈远切牌：8 点，首发位置为庄', '下注截止，共接注 1,000 豆'],
  participantStats: [
    { userId: 'u1', name: '沈知行', role: 'player', net: -10000, balance: 0, finalBalance: 0, totalPrincipal: 10000, refillCount: 1, totalBet: 12500, roundsPlayed: 18 },
    { userId: 'u4', name: '林川', role: 'banker', net: 10000, balance: 15000, finalBalance: 15000, totalPrincipal: 5000, refillCount: 0, totalBet: 0, roundsPlayed: 18 },
  ],
}
