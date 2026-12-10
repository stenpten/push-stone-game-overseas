import { isOnline, phase } from './engine.js';
export function toClientState(game, viewerId, now, roomId, roomName, config) {
    const round = game.lastRound;
    const ownSeat = round?.seats[viewerId];
    const participant = game.players[viewerId]?.role === 'player';
    const finished = game.phase === 'settled' || game.phase === 'dissolved';
    const fourCards = game.phase === 'grab_banker' || game.phase === 'player_bet';
    const seatIds = new Set([
        ...Object.keys(round?.seats ?? {}),
        ...Object.values(game.players).filter(member => !member.left && member.role === 'player').map(member => String(member.userId)),
    ]);
    return {
        gameType: 'niuniu', roomId, roomName, config, maxPlayers: 10, balanceMode: 'ledger-zero',
        ...phase(game), ownerId: String(game.ownerId ?? ''), selfId: String(viewerId), round: game.round,
        remainingMs: game.phaseDeadline === undefined ? null : Math.max(0, game.phaseDeadline - now),
        countdown: game.phaseDeadline === undefined ? null : Math.max(0, Math.ceil((game.phaseDeadline - now) / 1000)),
        bankerId: game.bankerId === undefined ? undefined : String(game.bankerId),
        bankerMultiplier: round?.bankerMultiplier, bankerCandidates: round?.bankerCandidates?.map(String),
        players: Object.values(game.players).filter(member => !member.left || seatIds.has(String(member.userId)) || member.userId === viewerId).map(member => ({
            id: String(member.userId), name: member.username, role: member.role, online: isOnline(member, now),
            beans: participant || finished ? game.participantBalances[member.userId] ?? 0 : 0,
            isSelf: viewerId === member.userId, isBanker: member.userId === game.bankerId,
            pendingSeat: Boolean(member.pendingSeat), left: member.left,
        })),
        seats: [...seatIds].map(id => {
            const seat = round?.seats[id];
            const self = id === String(viewerId);
            const visible = participant && ownSeat && seat && (self || (!fourCards && seat.shown));
            const hand = visible && !fourCards ? seat.hand : undefined;
            return {
                playerId: id, inRound: Boolean(seat), ready: Boolean(game.ready?.[id]) && isOnline(game.players[id], now),
                grabMultiplier: seat?.grabMultiplier, betMultiplier: seat?.betMultiplier, shown: Boolean(seat?.shown),
                cards: visible ? seat.cards.slice(0, fourCards ? 4 : 5) : { hidden: true },
                hand: hand && { type: hand.type, level: hand.level, multiplier: hand.multiplier, niuIndices: hand.niuIndices },
            };
        }),
        activity: [],
        roundResults: round?.results, pairResults: round?.pairs, completedRounds: game.completedRounds ?? 0,
        dissolved: game.phase === 'dissolved', participantStats: game.participantStats,
        summary: game.participantStats && {
            roomId, roomName, rounds: game.completedRounds ?? 0, finishedAt: new Date(game.dissolvedAt).toISOString(),
            balanceMode: 'ledger-zero', totalNet: 0, frozen: true,
            entries: game.participantStats.map(({ name, balance: _balance, ...entry }) => ({ ...entry, userName: name })),
        },
    };
}
