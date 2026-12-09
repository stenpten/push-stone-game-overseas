const hands = () => ({ chu: [], tian: [], mo: [], banker: [] });

export function createBlankState(inviteCode = '520saima') {
  return {
    schemaVersion: 2,
    nextRoomId: 1,
    nextGameId: 1,
    inviteCode,
    nextUserId: 1,
    users: [],
    rooms: {},
    game: null,
    activity: [],
    ledger: [],
    ledgerSummary: {},
    processedRequests: {},
  };
}

export const seed = {
  schemaVersion: 2,
  nextRoomId: 2,
  nextGameId: 2,
  inviteCode: '520saima',
  nextUserId: 1,
  users: [],
  rooms: {
    'friends-table': {
      id: 1, roomId: 'friends-table', name: '推大十好友局', ownerId: null, bankerId: null, status: 'open', createdAt: 0,
      round: 1, phase: 'waiting', paused: false, waitingFor: [],
      players: {},
      bankerCandidates: [], totalBet: 0, bets: [], deck: [], cursor: 0, hands: hands(), combinations: {}, selectors: {}, bankerRevealed: false, results: {}, activity: [],
    },
  },
  game: {
    id: 1,
    roomId: 'friends-table',
    name: '推大十好友局',
    ownerId: null,
    bankerId: null,
    status: 'open',
    createdAt: 0,
    round: 1,
    phase: 'waiting',
    paused: false,
    waitingFor: [],
    players: {},
    bankerCandidates: [],
    totalBet: 0,
    bets: [],
    deck: [],
    cursor: 0,
    hands: hands(),
    combinations: {},
    selectors: {},
    bankerRevealed: false,
    results: {},
  },
  activity: [],
  ledger: [],
  processedRequests: {},
};
