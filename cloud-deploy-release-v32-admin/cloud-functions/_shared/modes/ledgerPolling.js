import { isOnline } from './niuniu/engine.js';

const SAFE_BALANCE = BigInt(Number.MAX_SAFE_INTEGER);

export function pollPresenceNeedsRefresh(game, userId, now) {
  const member = game.players[userId];
  if (!member || member.left) return false;
  if (!member.connected) return true;
  if (member.lastSeen === undefined) return false;
  // Stable jitter spreads heartbeat writes across members and function instances.
  const jitter = ((Math.imul(userId, 2654435761) ^ Math.floor(member.lastSeen / 1000)) >>> 0) % 4_001;
  return now - member.lastSeen >= 25_000 + jitter;
}

function hasExpiredPresence(members, now) {
  return members.some((member) => member.connected && !isOnline(member, now));
}

function readyPlayers(game, members, now) {
  if (!game.ready) return [];
  const players = members.filter((member) => member.role === 'player' && isOnline(member, now));
  return players.length >= 2 && players.every((member) => game.ready[member.userId]) ? players : [];
}

function deadlineReached(game, now) {
  return game.phaseDeadline !== undefined && game.phaseDeadline <= now;
}

export function niuniuNeedsAdvance(game, config, now) {
  const members = Object.values(game.players);
  if (hasExpiredPresence(members, now)) return true;
  if (!game.phaseDeadline && (game.phase === 'waiting' || game.phase === 'settled')) {
    const players = readyPlayers(game, members, now);
    if (!players.length) return false;
    // Same reserve as the engine's startIfReady, without dealing cards.
    const handMultiplier = config.enableSpecialHands ? 8 : 3;
    const pairLimit = BigInt(config.baseScore) * BigInt(config.maxGrabMultiplier * Math.max(...config.betMultipliers) * handMultiplier);
    const roundLimit = pairLimit * BigInt(players.length - 1);
    return players.every(({ userId }) => BigInt(Math.abs(game.participantBalances[userId] ?? 0)) + roundLimit <= SAFE_BALANCE);
  }
  return deadlineReached(game, now) && ['grab_banker', 'player_bet', 'show_cards'].includes(game.phase);
}

export function zhajinhuaNeedsAdvance(game, config, now) {
  const members = Object.values(game.players);
  if (hasExpiredPresence(members, now)) return true;
  if (game.phase === 'waiting' || game.phase === 'settled') {
    const players = readyPlayers(game, members, now);
    if (!players.length) return false;
    // Same opening-pot and bonus limits as the engine's verifyRange.
    const contribution = BigInt(config.baseScore);
    const pot = contribution * BigInt(players.length);
    const bonus = BigInt(config.bonusAmount) * BigInt(players.length - 1);
    return pot <= SAFE_BALANCE && contribution + bonus <= SAFE_BALANCE && pot - contribution + bonus <= SAFE_BALANCE &&
      players.every(({ userId }) => {
        const balance = BigInt(game.participantBalances[userId] ?? 0) - contribution;
        return balance - bonus >= -SAFE_BALANCE && balance + pot + bonus <= SAFE_BALANCE;
      });
  }
  return game.phase === 'betting_turn' && deadlineReached(game, now);
}
