import { compareStrength, GATES } from './rules.js';
import { isOnline } from '../niuniu/engine.js';
import { HttpError } from '../../auth.js';
import { balanceOf, bankerNet, participantStats, refillDetails } from './engine.js';

const clientGateMap = { tian: 'heaven', chu: 'exit', mo: 'end' };
const seatMap = { tian: 'heaven', chu: 'exit', mo: 'end', banker: 'banker' };
export const phaseMap = {
  waiting: 'waiting_start', banker_selection: 'banker_signup', limit_setting: 'set_limit', betting: 'betting',
  cut_claim: 'cutting', cutting: 'cutting', deal_choice: 'dealing', banker_play: 'banker_arrange',
  gate_selection: 'gate_arrange', settled: 'settled', dissolved: 'settled',
};
export const phaseLabels = {
  waiting: '等待开始', banker_selection: '确认房主庄家', limit_setting: '设置接注上限', betting: '下注中',
  cut_claim: '抢切牌', cutting: '等待切牌', deal_choice: '选择发牌', banker_play: '庄家拆牌',
  gate_selection: '庄闲同步拆牌', settled: '本局结算', dissolved: '房间已解散',
};

export function toClientState(root, game, viewerId, now) {
  const viewer = game.players[viewerId];
  if ((!viewer || viewer.left) && !(game.status === 'dissolved' && (viewer || game.ownerId === viewerId))) {
    throw new HttpError(403, '请先进入房间');
  }
  const isSpectator = viewer?.role === 'spectator';
  const isBanker = viewerId === game.bankerId;
  const finished = game.phase === 'settled' || game.phase === 'dissolved';
  const players = Object.values(game.players).map((player) => ({
    id: String(player.userId), name: player.username,
    beans: (isSpectator && !finished) || player.role === 'spectator' ? 0 : balanceOf(root, game, player.userId, { allowMissing: true }),
    left: Boolean(player.left), online: isOnline(player, now), role: player.userId === game.ownerId ? 'banker' : (player.role ?? 'player'),
    isBanker: player.userId === game.bankerId, isSelf: player.userId === viewerId,
  }));
  const makeHand = (position, combination) => {
    const bankerHidden = position === 'banker' && !game.bankerRevealed && !isBanker;
    const gateHidden = GATES.includes(position) && game.mode === 'normal' && !game.combinations.banker && isBanker;
    const hidden = isSpectator || bankerHidden || gateHidden;
    const cards = isSpectator
      ? game.hands[position].map(() => ({ hidden: true }))
      : hidden
      ? game.hands[position].map((_, index) => ({ id: `hidden-${position}-${index}`, rank: 0, suit: 'spade', hidden: true }))
      : game.hands[position].map(clientCard);
    const visibleCombination = hidden ? undefined : combination;
    return {
      cards, dealtCount: game.hands[position].length, locked: Boolean(combination), hidden,
      ...(visibleCombination ? {
        head: pairView(visibleCombination.head, visibleCombination.headStrength),
        tail: pairView(visibleCombination.tail, visibleCombination.tailStrength),
      } : {}),
    };
  };
  const makeGate = (gate) => {
    const gateHand = makeHand(gate, game.combinations[gate]);
    const bankerCombination = game.combinations.banker;
    const gateCombination = game.combinations[gate];
    const comparisonVisible = !gateHand.hidden && game.bankerRevealed && bankerCombination && gateCombination;
    return {
      id: clientGateMap[gate], hand: gateHand,
      bets: game.bets.filter((bet) => bet.gate === gate).map((bet) => ({
        playerId: String(bet.userId), playerName: bet.username, gate: clientGateMap[gate], amount: bet.amount,
      })),
      ...(game.selectors[gate] ? { pickerId: String(game.selectors[gate]) } : {}),
      ...(game.results[gate] ? { result: game.results[gate] === 'gate' ? 'win' : game.results[gate] === 'banker' ? 'lose' : 'draw' } : {}),
      ...(comparisonVisible ? {
        headResult: compareStrength(gateCombination.headStrength, bankerCombination.headStrength) > 0 ? 'win' : 'lose',
        tailResult: compareStrength(gateCombination.tailStrength, bankerCombination.tailStrength) > 0 ? 'win' : 'lose',
      } : {}),
    };
  };
  const countdown = game.phaseDeadline ? Math.max(0, Math.ceil((game.phaseDeadline - now) / 1000)) : null;
  const { refillCount, totalPrincipal } = refillDetails(game, viewerId);
  return {
    roomId: game.roomId ?? 'friends-table', roomName: game.name ?? '推大十好友局', ownerId: String(game.ownerId ?? game.bankerId ?? ''),
    gameType: 'push_stone', config: game.config, maxPlayers: game.maxPlayers, balanceMode: game.balanceMode,
    dissolved: game.phase === 'dissolved',
    round: game.round, phase: phaseMap[game.phase], phaseLabel: phaseLabels[game.phase],
    countdown, pausedReason: undefined, players, selfId: String(viewerId),
    ...(game.bankerId ? { bankerId: String(game.bankerId) } : {}),
    bankerCandidates: game.bankerCandidates.map(String), limit: game.limit ?? 0, accepted: game.totalBet,
    bankerNet: isSpectator && !finished ? 0 : bankerNet(root, game),
    ...(game.cutOwnerId ? { cutOwnerId: String(game.cutOwnerId) } : {}),
    ...(game.cutRank ? { cutRank: game.cutRank } : {}),
    ...(game.firstPosition ? { firstSeat: seatMap[game.firstPosition] } : {}),
    ...(game.mode ? { dealMode: game.mode } : {}),
    remainingPerSeat: 4 - game.hands.banker.length,
    bankerHand: makeHand('banker', game.combinations.banker),
    gates: { heaven: makeGate('tian'), exit: makeGate('chu'), end: makeGate('mo') },
    activity: (game.activity ?? root.activity ?? []).slice(0, 12),
    ...(!isSpectator || finished ? { participantStats: game.participantStats ?? participantStats(root, game) } : {}),
    ...(finished ? { roundResults: roundResults(game) } : {}),
    refillCount, totalPrincipal,
    canRefill: viewerId !== game.ownerId && !isSpectator && balanceOf(root, game, viewerId, { allowMissing: true }) === 0 && refillCount < 2,
  };
}

function roundResults(game) {
  const net = new Map();
  for (const bet of game.bets) {
    if (!bet.settled || !game.bankerId) continue;
    const result = game.results[bet.gate];
    const amount = result === 'gate' ? bet.amount : result === 'banker' ? -bet.amount : 0;
    net.set(bet.userId, (net.get(bet.userId) ?? 0) + amount);
    net.set(game.bankerId, (net.get(game.bankerId) ?? 0) - amount);
  }
  return [...net].map(([id, amount]) => ({ userId: String(id), net: amount }));
}

function clientCard(card) {
  return card.rank === 0 ? { ...card, hidden: true } : card;
}

function pairView(cards, strength) {
  return {
    cards: cards.map(clientCard), label: strength.kind === 'bomb' ? `${strength.primary} 炸弹` : `${strength.primary} 点`,
    isBomb: strength.kind === 'bomb',
  };
}
