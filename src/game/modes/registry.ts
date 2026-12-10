import { z } from 'zod';
import { GameEngine } from './pushStone/engine.js';
import { LedgerRoom } from '../ledgerRoom.js';
import { RoomError, type GameType, type RoomSettings, type RoomStrategy } from '../roomTypes.js';

const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const configSchemas = {
  push_stone: z.object({}).strict(),
  zhajinhua: z.object({
    baseScore: positive.default(2),
    maxSingleBet: positive.nullable().default(null),
    maxRounds: positive.nullable().default(null),
    enableDiLong: z.boolean().default(false),
    special235BeatsLeopard: z.boolean().default(true),
    bonusAmount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(10),
  }).strict(),
  niuniu: z.object({
    baseScore: positive.default(10),
    maxGrabMultiplier: z.union([z.literal(2), z.literal(3), z.literal(4)]).default(4),
    betMultipliers: z.union([
      z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(5)]),
      z.tuple([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]),
    ]).default([1, 2, 3, 5]),
    enableSpecialHands: z.boolean().default(true),
  }).strict(),
};

function configFor<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new RoomError(400, '房间规则配置无效');
  return parsed.data;
}

export function roomSettings(gameType: unknown = 'push_stone', config: unknown = {}, legacy = false): RoomSettings {
  switch (gameType) {
    case 'push_stone': return {
      gameType, config: configFor(configSchemas.push_stone, config), maxPlayers: 20, balanceMode: legacy ? 'global-v1' : 'room-v2',
    };
    case 'zhajinhua': return { gameType, config: configFor(configSchemas.zhajinhua, config), maxPlayers: 10, balanceMode: 'ledger-zero' };
    case 'niuniu': return { gameType, config: configFor(configSchemas.niuniu, config), maxPlayers: 10, balanceMode: 'ledger-zero' };
    default: throw new RoomError(400, '玩法无效');
  }
}

type SettingsFor<T extends GameType> = Extract<RoomSettings, { gameType: T }>;

export const modes: { [T in GameType]: RoomStrategy<SettingsFor<T>> } = {
  push_stone: { open: (db, room) => new GameEngine(db, room) },
  zhajinhua: { open: (db, room, settings) => new LedgerRoom(db, room, settings) },
  niuniu: { open: (db, room, settings) => new LedgerRoom(db, room, settings) },
};
