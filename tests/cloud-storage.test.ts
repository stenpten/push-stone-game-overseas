import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mutateState, readLatestState } from '../cloud-deploy-release-v32-admin/cloud-functions/_shared/storage.js';

type Stored = Record<string, any>;

class MockStore {
  values: Stored;
  calls = { get: 0, list: 0, setJSON: 0 };
  beforeSet?: (key: string, value: any, options?: any, store?: MockStore) => void;

  constructor(values: Stored = {}) {
    this.values = structuredClone(values);
  }

  async get(key: string) {
    this.calls.get += 1;
    return this.values[key] === undefined ? null : structuredClone(this.values[key]);
  }

  async list({ prefix = '' } = {}) {
    this.calls.list += 1;
    return { blobs: Object.keys(this.values).filter((key) => key.startsWith(prefix)).map((key) => ({ key, etag: key })), directories: [] };
  }

  async setJSON(key: string, value: any, options?: { onlyIfNew?: boolean }) {
    this.calls.setJSON += 1;
    this.beforeSet?.(key, value, options, this);
    if (options?.onlyIfNew && this.values[key] !== undefined) throw new Error('Precondition failed');
    this.values[key] = structuredClone(value);
  }
}

const key = (version: number) => `state/${String(version).padStart(12, '0')}.json`;
const state = (version: number) => ({ version, users: [], rooms: {}, ledger: [], processedRequests: {} });

describe('云端 Blob 状态指针恢复与复用', () => {
  it('latest 指针有效时沿不可变版本向前读取且不调用 list', async () => {
    const store = new MockStore({
      'state/latest.json': { key: key(2), version: 2 },
      [key(2)]: state(2),
      [key(3)]: state(3),
    });
    const current = await readLatestState(store as any);
    assert.equal(current.version, 3);
    assert.equal(store.calls.list, 0);
    assert.deepEqual(store.values['state/latest.json'], { key: key(3), version: 3, commitId: undefined });
  });

  it('latest 缺失时仅恢复路径扫描最高版本并重建指针', async () => {
    const store = new MockStore({ [key(1)]: state(1), [key(4)]: state(4), 'sessions/ignored.json': {} });
    const current = await readLatestState(store as any);
    assert.equal(current.version, 4);
    assert.equal(store.calls.list, 1);
    assert.deepEqual(store.values['state/latest.json'], { key: key(4), version: 4, commitId: undefined });
  });

  it('mutateState 复用 initialCurrent，不额外读取 latest 或 list', async () => {
    const initial = { key: key(7), version: 7, state: state(7) };
    const store = new MockStore({ [key(7)]: state(7), 'state/latest.json': { key: key(7), version: 7 } });
    const result = await mutateState((next: any) => { next.changed = true; }, store as any, initial);
    assert.equal(result.version, 8);
    assert.equal(result.state.changed, true);
    assert.equal(store.calls.list, 0);
    // one latest read is only for monotonic pointer publication, not initial-state discovery
    assert.equal(store.values[key(8)].changed, true);
  });

  it('发布旧版本指针前发现新版本时不会覆盖新版本', async () => {
    const store = new MockStore({
      'state/latest.json': { key: key(4), version: 4 },
      [key(4)]: state(4),
    });
    let injected = false;
    store.beforeSet = (target, _value, options, targetStore) => {
      if (!injected && target === key(5) && options?.onlyIfNew) {
        injected = true;
        targetStore!.values[key(6)] = { ...state(6), commitId: 'newer-writer' };
      }
    };
    const result = await mutateState((next: any) => { next.changed = true; }, store as any);
    assert.equal(result.version, 5);
    assert.equal(store.values['state/latest.json'].version, 6);
    assert.equal(store.values['state/latest.json'].key, key(6));
  });
});
