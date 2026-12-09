import type { GameDatabase } from '../db.js';
import type { GameState } from './engine.js';
import { compareStrength, type BuiltHand, type Card, type Gate, type PairStrength, type Position } from './rules.js';

const gateMap: Record<Gate, 'heaven' | 'exit' | 'end'> = { tian: 'heaven', chu: 'exit', mo: 'end' };
const seatMap: Record<Position, 'heaven' | 'exit' | 'end' | 'banker'> = { tian: 'heaven', chu: 'exit', mo: 'end', banker: 'banker' };
const phaseMap: Record<GameState['phase'], string> = {
  waiting: 'waiting_start', banker_selection: 'banker_signup', limit_setting: 'set_limit', betting: 'betting',
  cut_claim: 'cutting', cutting: 'cutting', deal_choice: 'dealing', banker_play: 'banker_arrange',
  gate_selection: 'gate_arrange', settled: 'settled', dissolved: 'settled',
};
const phaseLabels: Record<GameState['phase'], string> = {
  waiting: '等待开始', banker_selection: '报名当庄', limit_setting: '设置接注上限', betting: '下注中',
  cut_claim: '抢切牌', cutting: '等待切牌', deal_choice: '选择发牌', banker_play: '庄家拆牌',
  gate_selection: '庄闲同步拆牌', settled: '本局结算', dissolved: '房间已解散',
};

export function toClientState(state: GameState, viewerId: number, db: GameDatabase) {
  const accountRows = db.prepare('SELECT id,balance FROM users').all() as Array<{ id: number; balance: number }>;
  const balances = new Map(accountRows.map((row) => [row.id, row.balance]));
  const isBanker = viewerId === state.bankerId;
  const players = Object.values(state.players).map((player) => ({
    id: String(player.userId), name: player.username, beans: balances.get(player.userId) ?? 0,
    online: player.connected && !player.left, isBanker: player.userId === state.bankerId,
    isSelf: player.userId === viewerId,
  }));
  const makeHand = (position: Position, combination?: BuiltHand) => {
    const bankerHidden = position === 'banker' && !state.bankerRevealed && !isBanker;
    const gateHidden = position !== 'banker' && state.mode === 'normal' && !state.combinations.banker && isBanker;
    const hidden = bankerHidden || gateHidden;
    const cards = hidden
      ? state.hands[position].map((_, index) => clientCard({ id: `hidden-${position}-${index}`, rank: 0, suit: 'spade' }))
      : state.hands[position].map(clientCard);
    return {
      cards, dealtCount: state.hands[position].length,
      locked: Boolean(combination), hidden,
      ...(combination && !hidden ? { head: pairView(combination.head, combination.headStrength), tail: pairView(combination.tail, combination.tailStrength) } : {}),
    };
  };
  const makeGate = (gate: Gate) => {
    const hand = makeHand(gate, state.combinations[gate]);
    const bankerCombination = state.combinations.banker;
    const gateCombination = state.combinations[gate];
    const comparisonVisible = !hand.hidden && state.bankerRevealed && bankerCombination && gateCombination;
    return {
      id: gateMap[gate],
      hand,
      bets: state.bets.filter((bet) => bet.gate === gate).map((bet) => ({
        playerId: String(bet.userId), playerName: bet.username, gate: gateMap[gate], amount: bet.amount,
      })),
      ...(state.selectors[gate] ? { pickerId: String(state.selectors[gate]) } : {}),
      ...(state.results[gate] ? { result: state.results[gate] === 'gate' ? 'win' : state.results[gate] === 'banker' ? 'lose' : 'draw' } : {}),
      ...(comparisonVisible ? {
        headResult: compareStrength(gateCombination.headStrength, bankerCombination.headStrength) > 0 ? 'win' : 'lose',
        tailResult: compareStrength(gateCombination.tailStrength, bankerCombination.tailStrength) > 0 ? 'win' : 'lose',
      } : {}),
    };
  };
  const pausedReason = state.paused
    ? `等待 ${state.waitingFor.map((id) => state.players[id]?.username ?? id).join('、')} 重连；全部操作与倒计时已暂停。`
    : undefined;
  const countdown = state.phaseDeadline && !state.paused ? Math.max(0, Math.ceil((state.phaseDeadline - Date.now()) / 1000)) : null;

  return {
    roomId: state.roomId ?? 'friends-table', roomName: state.roomName ?? '推大十好友局', ownerId: String(state.ownerId ?? state.bankerId ?? ''), round: state.round,
    phase: state.paused ? 'paused' : phaseMap[state.phase],
    phaseLabel: state.paused ? '等待重连' : phaseLabels[state.phase], countdown, pausedReason,
    players, selfId: String(viewerId),
    ...(state.bankerId ? { bankerId: String(state.bankerId) } : {}),
    bankerCandidates: state.bankerCandidates.map(String), limit: state.limit ?? 0, accepted: state.totalBet,
    bankerNet: state.bankerNet ?? loadBankerNet(db, state.id, state.bankerId),
    refillCount: 0, totalPrincipal: 0, canRefill: false,
    ...(state.cutOwnerId ? { cutOwnerId: String(state.cutOwnerId) } : {}),
    ...(state.cutRank ? { cutRank: state.cutRank } : {}),
    ...(state.firstPosition ? { firstSeat: seatMap[state.firstPosition] } : {}),
    ...(state.mode ? { dealMode: state.mode } : {}),
    remainingPerSeat: 4 - state.hands.banker.length,
    bankerHand: makeHand('banker', state.combinations.banker),
    gates: { heaven: makeGate('tian'), exit: makeGate('chu'), end: makeGate('mo') },
    activity: loadActivity(db, state.id),
  };
}

function clientCard(card: Card) {
  if (card.rank === 0) return { ...card, hidden: true };
  return card;
}

function pairView(cards: Card[], strength: PairStrength) {
  return {
    cards: cards.map(clientCard),
    label: strength.kind === 'bomb' ? `${strength.primary} 炸弹` : `${strength.primary} 点`,
    isBomb: strength.kind === 'bomb',
  };
}

function loadBankerNet(db: GameDatabase, gameId: number, bankerId?: number): number {
  if (!bankerId) return 0;
  const row = db.prepare("SELECT COALESCE(SUM(amount),0) net FROM ledger WHERE game_id=? AND user_id=? AND type IN ('banker_win','banker_loss')")
    .get(gameId, bankerId) as { net: number };
  return row.net;
}

function loadActivity(db: GameDatabase, gameId: number): string[] {
  const rows = db.prepare('SELECT event,payload_json FROM audit_logs WHERE game_id=? ORDER BY id DESC LIMIT 12').all(gameId) as Array<{ event: string; payload_json: string }>;
  return rows.map(({ event, payload_json }) => activityText(event, JSON.parse(payload_json) as Record<string, unknown>));
}

function activityText(event: string, payload: Record<string, unknown>): string {
  const labels: Record<string, string> = {
    'room.join': '玩家进入牌桌', 'room.disconnect': '玩家掉线，对局按规则暂停', 'room.reconnect': '玩家已重连',
    'room.leave': '闲家主动离开，已生效下注保留', 'game.started': '游戏已开始，开放庄家报名',
    'banker.volunteer': '玩家报名当庄',
    'banker.chosen': '服务器已随机确定唯一庄家', 'bet.limit_set': `庄家设置接注上限 ${payload.limit ?? ''}`,
    'bet.placed': `收到一笔 ${payload.amount ?? ''} 豆下注`, 'bet.closed': '下注截止，开始抢切牌',
    'cut.claimed': '切牌权已被抢到', 'cut.completed': `切牌完成，点数 ${String((payload.cutCard as { rank?: number } | undefined)?.rank ?? '')}`,
    'deal.mode': `发牌模式：${payload.mode === 'cannon' ? '打炮' : '普通'}`, 'deal.round': `每个位置发 ${payload.amount ?? ''} 张`,
    'deal.timeout_auto': '发牌选择超时，系统发完剩余张数', 'selector.claimed': '门位选牌权已被抢到',
    'cards.combination_locked': '一组头尾牌已确认锁定', 'game.settled': '本局已按 1:1 完成结算',
    'game.next_round': `开始第 ${payload.round ?? ''} 局`, 'room.dissolved': '庄家已解散房间',
  };
  return labels[event] ?? event;
}
