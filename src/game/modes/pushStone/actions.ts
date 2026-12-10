import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { GameEngine } from './engine.js';
import { RoomError, type RoomAction } from '../../roomTypes.js';

const gates = z.enum(['heaven', 'exit', 'end']);
const positions = z.enum(['heaven', 'exit', 'end', 'banker']);
const gateMap = { heaven: 'tian', exit: 'chu', end: 'mo' } as const;
const positionMap = { ...gateMap, banker: 'banker' } as const;

export async function executePushStone(engine: GameEngine, userId: number, { type, payload }: RoomAction): Promise<void> {
  switch (type) {
    case 'START_GAME': return engine.startGame(userId);
    case 'SIGN_UP_BANKER': return engine.volunteerBanker(userId);
    case 'CHOOSE_BANKER': await engine.chooseBanker(); return;
    case 'SET_LIMIT': return engine.setLimit(userId, z.number().int().positive().parse(payload.limit));
    case 'PLACE_BET': {
      const { gate, amount } = z.object({ gate: gates, amount: z.number().int().positive() }).parse(payload);
      return engine.placeBet(userId, gateMap[gate], amount);
    }
    case 'CLOSE_BETTING': return engine.closeBetting(userId);
    case 'REFILL_BEANS': return engine.refillBeans(userId);
    case 'CLAIM_CUT': return engine.claimCut(userId);
    case 'EXECUTE_CUT': {
      const cutIndex = z.number().int().min(1).max(31).optional().parse(payload.cutIndex);
      return engine.cut(userId, cutIndex ?? (1 + randomInt(31)));
    }
    case 'DEAL_ROUND': return engine.dealRound(userId, z.number().int().min(1).max(4).parse(payload.count), true);
    case 'SELECT_CANNON': return engine.chooseMode(userId, 'cannon');
    case 'CLAIM_GATE_PICK': return engine.claimSelector(userId, gateMap[gates.parse(payload.gate)]);
    case 'ARRANGE_HAND': {
      const seat = positions.parse(payload.seat);
      const ids = z.array(z.string()).length(2).parse(payload.selectedCardIds ?? payload.pairA);
      return engine.submitCombination(userId, positionMap[seat], ids);
    }
    case 'LEAVE_ROOM': return engine.leave(userId);
    case 'DISSOLVE_ROOM': return engine.dissolve(userId);
    case 'NEXT_ROUND': return engine.nextRound(userId);
    default: throw new RoomError(400, '未知游戏操作');
  }
}
