import * as niuniu from './niuniu/engine.js';
import { toClientState as niuniuView } from './niuniu/view.js';
import * as zhajinhua from './zhajinhua/engine.js';
import { toClientState as zhajinhuaView } from './zhajinhua/view.js';
import { HttpError } from '../auth.js';
import * as pushStone from './pushStone/engine.js';
import { phaseMap, phaseLabels, toClientState } from './pushStone/view.js';
import { niuniuNeedsAdvance, zhajinhuaNeedsAdvance } from './ledgerPolling.js';

const positive = (value) => Number.isSafeInteger(value) && value > 0;
const unlimited = (value) => value === null || positive(value);
const boolean = (value) => typeof value === 'boolean';
const betMultipliers = (value) => Array.isArray(value) && value.length === 4
  && value[0] === 1 && value[1] === 2
  && ((value[2] === 3 && value[3] === 5) || (value[2] === 4 && value[3] === 8));

function newLedgerGame(id, round, players, roomId, ownerId, name) {
  return {
    id, round, players, roomId, ownerId, name, status: 'open', phase: 'waiting',
    bets: [], totalBet: 0, activity: [], participantBalances: {},
  };
}

export const modes = {
  push_stone: {
    maxPlayers: 20, balanceMode: 'room-v2', defaults: {}, validators: {},
    newGame: pushStone.newGame, applyAction: pushStone.applyAction, runDueTimeouts: pushStone.runDueTimeouts,
    needsAdvance: pushStone.needsAdvance,
    leave: pushStone.leaveRoom, summarize: pushStone.participantStats, toClientState,
    phase: (game) => ({ phase: phaseMap[game.phase], phaseLabel: phaseLabels[game.phase] }),
  },
  zhajinhua: {
    maxPlayers: 10, balanceMode: 'ledger-zero',
    defaults: { baseScore: 2, maxSingleBet: null, maxRounds: null, enableDiLong: false, special235BeatsLeopard: true, bonusAmount: 10 },
    validators: { baseScore: positive, maxSingleBet: unlimited, maxRounds: unlimited, enableDiLong: boolean, special235BeatsLeopard: boolean,
      bonusAmount: (value) => Number.isSafeInteger(value) && value >= 0 },
    newGame: newLedgerGame,
    phase: zhajinhua.phase,
    applyAction: (_root, game, user, action, payload, now) => zhajinhua.play(game, game.config, user.id, { ...action, payload }, now),
    runDueTimeouts: (_root, game, now) => zhajinhua.advance(game, game.config, now),
    needsAdvance: zhajinhuaNeedsAdvance,
    leave: (_root, userId, now, game) => zhajinhua.leave(game, game.config, userId, now),
    summarize: (_root, game) => zhajinhua.summarize(game),
    toClientState: (_root, game, viewerId, now) => zhajinhuaView(game, viewerId, now, game.roomId, game.name, game.config),
    recordSettlement(root, game, now) {
      root.ledger ??= [];
      for (const { userId, net, ...result } of game.lastRound.results) {
        root.ledger.push({
          userId: Number(userId), roomId: game.roomId, gameId: game.id, balanceScope: 'ledger-zero',
          type: 'zhajinhua_settlement', amount: net, balanceAfter: game.participantBalances[userId],
          detail: { round: game.round, ...result }, createdAt: new Date(now).toISOString(),
        });
      }
    },
  },
  niuniu: {
    maxPlayers: 10, balanceMode: 'ledger-zero',
    defaults: { baseScore: 10, maxGrabMultiplier: 4, betMultipliers: [1, 2, 3, 5], enableSpecialHands: true },
    validators: { baseScore: positive, maxGrabMultiplier: (value) => [2, 3, 4].includes(value), betMultipliers, enableSpecialHands: boolean },
    newGame: newLedgerGame,
    phase: niuniu.phase,
    applyAction: (_root, game, user, action, payload, now) => niuniu.play(game, game.config, user.id, { ...action, payload }, now),
    runDueTimeouts: (_root, game, now) => niuniu.advance(game, game.config, now),
    needsAdvance: niuniuNeedsAdvance,
    summarize: (_root, game) => niuniu.summarize(game),
    recordSettlement(root, game, now) {
      if (!root.durable) return;
      for (const { userId, net } of game.lastRound.results) {
        root.ledger.push({
          userId: Number(userId), roomId: game.roomId, gameId: game.id, type: 'niuniu_settlement',
          amount: net, balanceAfter: game.participantBalances[userId], createdAt: new Date(now).toISOString(),
          detail: { round: game.round, bankerId: game.lastRound.bankerId, bankerMultiplier: game.lastRound.bankerMultiplier },
        });
      }
    },
    toClientState: (_root, game, viewerId, now) => niuniuView(game, viewerId, now, game.roomId, game.name, game.config),
  },
};

export function getMode(gameType = 'push_stone') {
  if (typeof gameType !== 'string' || !Object.hasOwn(modes, gameType)) throw new HttpError(400, '玩法无效');
  return modes[gameType];
}

export function roomConfig(gameType, config = {}) {
  const mode = getMode(gameType);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HttpError(400, '房间规则配置无效');
  const result = Object.fromEntries(Object.entries(mode.defaults).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]));
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(mode.validators, key) || !mode.validators[key](value)) throw new HttpError(400, '房间规则配置无效');
    result[key] = structuredClone(value);
  }
  return result;
}

export function normalizeRoomMetadata(room) {
  room.gameType ??= 'push_stone';
  const mode = getMode(room.gameType);
  room.config ??= roomConfig(room.gameType);
  room.maxPlayers = mode.maxPlayers;
  room.balanceMode ||= room.gameType === 'push_stone' ? 'global-v1' : mode.balanceMode;
}
