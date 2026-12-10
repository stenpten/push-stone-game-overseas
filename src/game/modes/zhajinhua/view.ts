import type { ZhajinhuaConfig } from '../../roomTypes.js';
import { isOnline } from '../niuniu/engine.js';
import { orderedMembers, phase, type ZhajinhuaGame } from './engine.js';

export function toClientState(game: ZhajinhuaGame, viewerId: number, now: number, roomId: string, roomName: string, config: ZhajinhuaConfig) {
  const round = game.lastRound;
  const viewer = game.players[viewerId];
  const participant = viewer?.role === 'player';
  const inRound = participant && Boolean(round?.seats[viewerId]);
  const finished = game.phase === 'settled' || game.phase === 'dissolved';
  const remainingMs = game.phaseDeadline === undefined ? null : Math.max(0, game.phaseDeadline - now);
  const members = orderedMembers(Object.values(game.players));
  const seats = members.filter(member => round?.seats[member.userId] || (!member.left && member.role === 'player'));

  return {
    gameType: 'zhajinhua' as const, roomId, roomName, config, maxPlayers: 10, balanceMode: 'ledger-zero' as const,
    ...phase(game), ownerId: String(game.ownerId ?? ''), selfId: String(viewerId), round: game.round,
    remainingMs, countdown: remainingMs === null ? null : Math.ceil(remainingMs / 1000),
    firstPlayerId: round && String(round.firstPlayerId), turnPlayerId: round?.turnPlayerId === undefined ? undefined : String(round.turnPlayerId),
    turnNumber: round?.turnNumber, bettingRound: round?.bettingRound, pot: game.totalBet, currentUnit: round?.currentUnit ?? config.baseScore,
    players: members.filter(member => !member.left || round?.seats[member.userId] || member.userId === viewerId).map(member => ({
      id: String(member.userId), name: member.username, role: member.role, online: isOnline(member, now), left: member.left,
      beans: participant || finished ? game.participantBalances[member.userId] ?? 0 : 0,
      isSelf: viewerId === member.userId, pendingSeat: Boolean(member.pendingSeat),
    })),
    seats: seats.map(member => {
      const id = member.userId;
      const seat = round?.seats[id];
      const visible = inRound && seat && ((id === viewerId && seat.hasLooked) || (finished && seat.revealed));
      return {
        playerId: String(id), ready: Boolean(game.ready?.[id]) && isOnline(member, now), inRound: Boolean(seat),
        status: seat?.status, hasLooked: Boolean(seat?.hasLooked),
        cards: visible ? seat.cards : { hidden: true as const },
        handType: visible && finished ? seat.hand.type : undefined,
      };
    }),
    actions: round?.actions ?? [], activity: [],
    endReason: round?.endReason, winnerIds: round?.winnerIds, bonusIds: round?.bonusIds, roundResults: round?.results,
    completedRounds: game.completedRounds ?? 0, dissolved: game.phase === 'dissolved', participantStats: game.participantStats,
    summary: game.participantStats && {
      roomId, roomName, rounds: game.completedRounds ?? 0, finishedAt: new Date(game.dissolvedAt!).toISOString(),
      balanceMode: 'ledger-zero' as const, totalNet: 0, frozen: true,
      entries: game.participantStats.map(({ name, balance: _balance, ...entry }) => ({ ...entry, userName: name })),
    },
  };
}
