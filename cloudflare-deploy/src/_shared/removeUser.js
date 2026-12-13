/** Whether the deleted user actually has a reference in this room. */
function roomReferencesUser(room, key, numericId) {
  if (room.players?.[key] || room.players?.[numericId]) return true;
  if (String(room.ownerId) === key || String(room.bankerId) === key) return true;
  if (Array.isArray(room.waitingFor) && room.waitingFor.some((value) => String(value) === key)) return true;
  if (Array.isArray(room.bankerCandidates) && room.bankerCandidates.some((value) => String(value) === key)) return true;
  const round = room.lastRound;
  if (round?.seats?.[key] || round?.seats?.[numericId]) return true;
  if (Array.isArray(round?.bankerCandidates) && round.bankerCandidates.some((value) => String(value) === key)) return true;
  return false;
}

/** Mark the member offline and drop their pending state without breaking ledgers or admin projections. */
export function removeUserFromRooms(state, userId, now) {
  const key = String(userId);
  const numericId = Number(userId);
  const rooms = Object.values(state.rooms ?? {}).filter((room) => room && typeof room === 'object');
  if (state.game && typeof state.game === 'object' && !rooms.includes(state.game)) rooms.push(state.game);
  for (const room of rooms) {
    // Never touch unrelated rooms — in particular other in-progress niuniu rooms and their timers.
    if (!roomReferencesUser(room, key, numericId)) continue;
    const member = room.players?.[key] ?? room.players?.[numericId];
    const snapshotName = member?.username;
    delete room.ready?.[key];
    delete room.ready?.[numericId];
    if (Array.isArray(room.waitingFor)) room.waitingFor = room.waitingFor.filter((value) => String(value) !== key);
    if (Array.isArray(room.bankerCandidates)) room.bankerCandidates = room.bankerCandidates.filter((value) => String(value) !== key);
    for (const bet of room.bets ?? []) {
      if (String(bet.userId) === key && snapshotName) bet.username = snapshotName;
    }

    const round = room.gameType === 'zhajinhua' ? room.lastRound : null;
    const seat = round?.seats?.[key] ?? round?.seats?.[numericId];
    if (seat) {
      // An in-flight blind hand must not keep the deleted player as the actor.
      if (seat.status === 'active') seat.status = 'folded';
      if (Array.isArray(round.pending)) round.pending = round.pending.filter((id) => String(id) !== key);
      if (String(round.turnPlayerId) === key) room.phaseDeadline = now;
    } else if (room.gameType === 'niuniu') {
      // Only accelerate the timer when the deleted player still holds a seat in the live hand.
      const niuniuRound = room.lastRound;
      const niuniuSeat = niuniuRound?.seats?.[key] ?? niuniuRound?.seats?.[numericId];
      if (niuniuSeat && room.phaseDeadline !== undefined) room.phaseDeadline = Math.min(room.phaseDeadline, now);
    }

    const remaining = Object.values(room.players ?? {}).filter((candidate) =>
      String(candidate.userId) !== key && !candidate.left && candidate.role !== 'spectator');
    remaining.sort((left, right) => Number(left.userId) - Number(right.userId));
    const successor = remaining[0];
    const hasUnsettledBets = room.bets?.some(bet => !bet.settled);
    const liveNiuniu = room.gameType === 'niuniu' && room.lastRound && !['settled', 'waiting'].includes(room.phase);
    // Push Stone's banker balance is derived from the fixed owner. Transferring
    // it to a bettor before settlement would turn that bet into a self-payment.
    if (String(room.ownerId) === key && !hasUnsettledBets) room.ownerId = successor?.userId ?? null;
    if (String(room.bankerId) === key && !hasUnsettledBets && !liveNiuniu) room.bankerId = successor?.userId ?? null;
    if (room.selectors && typeof room.selectors === 'object') {
      for (const [position, selector] of Object.entries(room.selectors)) {
        if (String(selector) === key) delete room.selectors[position];
      }
    }
    if (member) {
      Object.assign(member, { left: true, connected: false, online: false, lastSeen: now, pendingSeat: false });
    }
  }
}
