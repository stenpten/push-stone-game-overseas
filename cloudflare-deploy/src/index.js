import { createD1Store } from './d1Store.js';
import { onRequest } from './api/handler.js';
import { hasExpiredIdleRooms, purgeExpiredIdleRooms } from './_shared/roomManager.js';
import { mutateState, NO_COMMIT, readLatestState } from './_shared/storage.js';

export async function scheduled(controller, env, _ctx) {
  const store = createD1Store(env.DB);
  const now = controller.scheduledTime ?? Date.now();
  const current = await readLatestState(store, { readOnly: true });
  if (!hasExpiredIdleRooms(current.state, now)) return;
  const { result } = await mutateState(state => {
    const deleted = purgeExpiredIdleRooms(state, now);
    return deleted.length ? deleted : NO_COMMIT;
  }, store, current);
  if (result !== NO_COMMIT) console.info('已清理空置房间', result);
}

export default {
  scheduled,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const store = createD1Store(env.DB);
      return onRequest({ request, store, env, ctx });
    }
    return env.ASSETS.fetch(request);
  },
};
