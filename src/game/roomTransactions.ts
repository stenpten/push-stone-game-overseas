import { AsyncLocalStorage } from 'node:async_hooks';
import type { GameDatabase } from '../db.js';

export class RoomTransactions {
  private readonly request = new AsyncLocalStorage<string>();

  constructor(private db: GameDatabase, private roomId: number) {}

  async runOnce(requestKey: string, action: () => Promise<void>): Promise<void> {
    if (this.db.prepare('SELECT 1 FROM room_requests WHERE room_id=? AND request_key=?').get(this.roomId, requestKey)) return;
    return this.request.run(requestKey, action);
  }

  mutate<T>(operation: () => T): T {
    return this.db.transaction(() => {
      const result = operation();
      const key = this.request.getStore();
      if (key) {
        this.db.prepare('INSERT INTO room_requests(room_id,request_key) VALUES (?,?)').run(this.roomId, key);
        this.db.prepare(`DELETE FROM room_requests WHERE room_id=? AND id NOT IN
          (SELECT id FROM room_requests WHERE room_id=? ORDER BY id DESC LIMIT 100)`).run(this.roomId, this.roomId);
      }
      return result;
    })();
  }
}
