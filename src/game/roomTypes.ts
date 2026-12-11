import type { GameDatabase, SessionUser } from '../db.js';

export type RoomRole = 'player' | 'spectator';
export type GameType = 'push_stone' | 'zhajinhua' | 'niuniu';
export type BalanceMode = 'global-v1' | 'room-v2' | 'ledger-zero';

export interface ZhajinhuaConfig {
  baseScore: number;
  maxSingleBet: number | null;
  maxRounds: number | null;
  enableDiLong: boolean;
  special235BeatsLeopard: boolean;
  bonusAmount: number;
}

export interface NiuniuConfig {
  baseScore: number;
  maxGrabMultiplier: 2 | 3 | 4;
  betMultipliers: [1, 2, 3, 5] | [1, 2, 4, 8];
  enableSpecialHands: boolean;
}

export type RoomSettings =
  | { gameType: 'push_stone'; config: Record<string, never>; maxPlayers: 20; balanceMode: 'global-v1' | 'room-v2' }
  | { gameType: 'zhajinhua'; config: ZhajinhuaConfig; maxPlayers: 10; balanceMode: 'ledger-zero' }
  | { gameType: 'niuniu'; config: NiuniuConfig; maxPlayers: 10; balanceMode: 'ledger-zero' };

export interface RoomRow {
  id: number;
  slug: string;
  name: string;
  status: string;
  owner_user_id: number | null;
  created_at: string;
  last_online_at: number | null;
  game_type: GameType;
  config_json: string;
}

export interface RoomAction {
  type: string;
  payload: Record<string, unknown>;
  requestId?: string;
}

export interface RoomMember {
  userId: number;
  username: string;
  connected: boolean;
  lastSeen?: number;
  left: boolean;
  role?: RoomRole;
  pendingSeat?: boolean;
  seatNumber?: number;
}

export interface RoomSnapshot {
  phase: string;
  round: number;
  phaseDeadline?: number;
  ownerId?: number;
  bankerId?: number;
  players: Record<string, RoomMember>;
  bets: { userId: number; settled: boolean }[];
  totalBet: number;
  limit?: number;
}

export interface RoomEngine {
  snapshot(): RoomSnapshot;
  view(viewerId: number): object;
  phase(): { phase: string; phaseLabel: string };
  join(userId: number, username: string, role?: RoomRole, pendingSeat?: boolean): Promise<unknown>;
  reconnect(userId: number, username: string): Promise<unknown>;
  disconnect(userId: number): Promise<void>;
  runDueTimeout(viewerId?: number): Promise<boolean>;
  action(user: SessionUser, action: RoomAction): Promise<void>;
  runOnce(requestKey: string, action: () => Promise<void>): Promise<void>;
}

export interface RoomStrategy<T extends RoomSettings = RoomSettings> {
  open(db: GameDatabase, room: RoomRow, settings: T): RoomEngine;
}

export class RoomError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function requestRoomId(value: unknown = 'friends-table'): string {
  if (typeof value !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(value)) throw new RoomError(400, '房间 ID 无效');
  return value;
}

export function joinRole(value: unknown = 'player'): RoomRole {
  if (value !== 'player' && value !== 'spectator') throw new RoomError(400, '房间身份无效');
  return value;
}

export function readAction(input: unknown, requireRequestId: boolean): RoomAction {
  if (!input || typeof input !== 'object' || !('type' in input) || typeof input.type !== 'string') throw new RoomError(400, '无效游戏操作');
  const payload = 'payload' in input ? input.payload : undefined;
  const requestId = 'requestId' in input ? input.requestId : undefined;
  if ((requireRequestId || requestId !== undefined) && (typeof requestId !== 'string' || !requestId.trim())) {
    throw new RoomError(400, 'requestId 不能为空');
  }
  return {
    type: input.type,
    payload: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {},
    requestId: typeof requestId === 'string' ? requestId : undefined,
  };
}
