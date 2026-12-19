import 'server-only';

import type { CacheBackend } from '@/lib/cache/core';
import {
  type OrderCacheIndexRefs,
  type OrderDetailCacheInvalidation,
  type OrderDetailCacheStore,
  type OrderDetailCacheWrite,
} from '@/features/orders/infrastructure/cache/order-cache-core';

const WRITE_ORDER_LUA = `
local function cmp(a, b)
  a = tostring(a or '0'):gsub('^0+', '')
  b = tostring(b or '0'):gsub('^0+', '')
  if a == '' then a = '0' end
  if b == '' then b = '0' end
  if #a < #b then return -1 end
  if #a > #b then return 1 end
  if a == b then return 0 end
  if a < b then return -1 end
  return 1
end

local generation = ARGV[1]
local orderId = ARGV[2]
local currentFence = redis.call('GET', KEYS[4])
if currentFence and cmp(currentFence, generation) > 0 then return 0 end

local currentRaw = redis.call('GET', KEYS[1])
if currentRaw then
  local ok, current = pcall(cjson.decode, currentRaw)
  if ok and current and current.generation and cmp(current.generation, generation) > 0 then return 0 end
end

local okNew, newRefs = pcall(cjson.decode, ARGV[5])
local okOld, oldRefs = pcall(cjson.decode, ARGV[6])
if not okNew or not okOld then return redis.error_reply('invalid order cache index refs') end
local allowed = {}
for i = 5, #KEYS do allowed[KEYS[i]] = true end

local function removeRefs(refs)
  for _, key in ipairs(refs.dataKeys or {}) do
    if allowed[key] then redis.call('DEL', key) end
  end
  for _, key in ipairs(refs.idKeys or {}) do
    if allowed[key] and redis.call('GET', key) == orderId then redis.call('DEL', key) end
  end
  for _, key in ipairs(refs.codeKeys or {}) do
    if allowed[key] and redis.call('GET', key) == orderId then redis.call('DEL', key) end
  end
  for _, key in ipairs(refs.phoneKeys or {}) do
    if allowed[key] then
      redis.call('SREM', key, orderId)
      if redis.call('SCARD', key) == 0 then redis.call('DEL', key) end
    end
  end
  for _, key in ipairs(refs.consignmentKeys or {}) do
    if allowed[key] then
      redis.call('SREM', key, orderId)
      if redis.call('SCARD', key) == 0 then redis.call('DEL', key) end
    end
  end
end

removeRefs(oldRefs)
removeRefs(newRefs)
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4])
redis.call('SET', KEYS[2], orderId, 'EX', ARGV[4])
redis.call('SET', KEYS[3], orderId, 'EX', ARGV[4])
for _, key in ipairs(newRefs.phoneKeys or {}) do
  if allowed[key] then
    redis.call('SADD', key, orderId)
    redis.call('EXPIRE', key, ARGV[4])
  end
end
for _, key in ipairs(newRefs.consignmentKeys or {}) do
  if allowed[key] then
    redis.call('SADD', key, orderId)
    redis.call('EXPIRE', key, ARGV[4])
  end
end
redis.call('SET', KEYS[4], generation, 'EX', ARGV[4])
return 1
`;

const INVALIDATE_ORDER_LUA = `
local function cmp(a, b)
  a = tostring(a or '0'):gsub('^0+', '')
  b = tostring(b or '0'):gsub('^0+', '')
  if a == '' then a = '0' end
  if b == '' then b = '0' end
  if #a < #b then return -1 end
  if #a > #b then return 1 end
  if a == b then return 0 end
  if a < b then return -1 end
  return 1
end

local generation = ARGV[1]
local orderId = ARGV[2]
local isDeleted = ARGV[3] == '1'
local okRefs, refs = pcall(cjson.decode, ARGV[4])
if not okRefs then return redis.error_reply('invalid order cache index refs') end
local allowed = {}
for i = 3, #KEYS do allowed[KEYS[i]] = true end

local newestCachedGeneration = nil
local dataKeys = {}
for _, key in ipairs(refs.dataKeys or {}) do dataKeys[key] = true end
dataKeys[KEYS[1]] = true
for key, _ in pairs(dataKeys) do
  if allowed[key] or key == KEYS[1] then
    local raw = redis.call('GET', key)
    if raw then
      local ok, entry = pcall(cjson.decode, raw)
      if ok and entry and entry.generation then
        if not newestCachedGeneration or cmp(entry.generation, newestCachedGeneration) > 0 then
          newestCachedGeneration = tostring(entry.generation)
        end
      end
    end
  end
end

local shouldKeep = false
if newestCachedGeneration then
  local relative = cmp(newestCachedGeneration, generation)
  if relative > 0 or (not isDeleted and relative == 0) then shouldKeep = true end
end

local currentFence = redis.call('GET', KEYS[2])
if not currentFence or cmp(currentFence, generation) < 0 then
  redis.call('SET', KEYS[2], generation, 'EX', ARGV[5])
end
if shouldKeep then return 0 end

for _, key in ipairs(refs.dataKeys or {}) do
  if allowed[key] then redis.call('DEL', key) end
end
redis.call('DEL', KEYS[1])
for _, key in ipairs(refs.idKeys or {}) do
  if allowed[key] and redis.call('GET', key) == orderId then redis.call('DEL', key) end
end
for _, key in ipairs(refs.codeKeys or {}) do
  if allowed[key] and redis.call('GET', key) == orderId then redis.call('DEL', key) end
end
for _, key in ipairs(refs.phoneKeys or {}) do
  if allowed[key] then
    redis.call('SREM', key, orderId)
    if redis.call('SCARD', key) == 0 then redis.call('DEL', key) end
  end
end
for _, key in ipairs(refs.consignmentKeys or {}) do
  if allowed[key] then
    redis.call('SREM', key, orderId)
    if redis.call('SCARD', key) == 0 then redis.call('DEL', key) end
  end
end
return 1
`;

const PRUNE_SET_LUA = `
local result = {}
for i = 1, #ARGV do
  local orderId = ARGV[i]
  if redis.call('SISMEMBER', KEYS[1], orderId) == 1 and redis.call('EXISTS', KEYS[i + 1]) == 1 then
    table.insert(result, orderId)
  else
    redis.call('SREM', KEYS[1], orderId)
  end
end
if redis.call('SCARD', KEYS[1]) == 0 then redis.call('DEL', KEYS[1]) end
return result
`;

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function safeOrderId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

function canonicalKey(prefix: string, orderId: string): string {
  return `${prefix}:{order-detail-v2}:data:${orderId}`;
}

function generationFenceKey(prefix: string, orderId: string): string {
  return `${prefix}:{order-detail-v2}:fence:${orderId}`;
}

function allIndexKeys(refs: OrderCacheIndexRefs): string[] {
  return unique([
    ...refs.dataKeys,
    ...refs.idKeys,
    ...refs.codeKeys,
    ...refs.phoneKeys,
    ...refs.consignmentKeys,
  ]);
}

function validIndexKey(key: string): boolean {
  return key.length <= 250 && /^[A-Za-z0-9:_-]{1,50}:\{order-detail-v2\}:[A-Za-z0-9:_-]{1,180}$/.test(key);
}

function evalRedis(backend: CacheBackend, script: string, keys: string[], args: string[]): Promise<unknown> {
  if (!backend.eval) throw new Error('Redis scripting is unavailable for order cache operations.');
  return backend.eval(script, keys.length, ...keys, ...args);
}

function refsKeySet(...values: OrderCacheIndexRefs[]): string[] {
  return unique(values.flatMap(allIndexKeys)).filter(validIndexKey);
}

function assertRefs(refs: OrderCacheIndexRefs): void {
  if (allIndexKeys(refs).some((key) => !validIndexKey(key))) throw new Error('Invalid order cache index key.');
}

export function createRedisOrderDetailCacheStore(backend: CacheBackend, prefix: string): OrderDetailCacheStore {
  const safePrefix = /^[A-Za-z0-9:_-]{1,50}$/.test(prefix) ? prefix : 'bms';
  return {
    readOrder(orderId) {
      if (!safeOrderId(orderId)) return Promise.resolve(null);
      return backend.get(canonicalKey(safePrefix, orderId));
    },

    async writeOrder(input: OrderDetailCacheWrite) {
      assertRefs(input.refs);
      assertRefs(input.previousRefs);
      if (!safeOrderId(input.orderId) || input.refs.dataKeys[0] !== canonicalKey(safePrefix, input.orderId)) return false;
      const currentIdKey = input.refs.idKeys[0];
      const currentCodeKey = input.refs.codeKeys[0];
      const currentDataKey = canonicalKey(safePrefix, input.orderId);
      if (!currentIdKey || !currentCodeKey) return false;
      const mutableKeys = refsKeySet(input.previousRefs, input.refs);
      const keys = unique([
        currentDataKey,
        currentIdKey,
        currentCodeKey,
        generationFenceKey(safePrefix, input.orderId),
        ...mutableKeys,
      ]);
      const result = await evalRedis(backend, WRITE_ORDER_LUA, keys, [
        input.generation,
        input.orderId,
        input.serialized,
        String(input.ttlSeconds),
        JSON.stringify(input.refs),
        JSON.stringify(input.previousRefs),
      ]);
      return Number(result) === 1;
    },

    async invalidateOrder(input: OrderDetailCacheInvalidation) {
      assertRefs(input.refs);
      if (!safeOrderId(input.orderId)) return;
      const currentDataKey = canonicalKey(safePrefix, input.orderId);
      const fenceKey = generationFenceKey(safePrefix, input.orderId);
      const keys = unique([currentDataKey, fenceKey, ...refsKeySet(input.refs)]);
      await evalRedis(backend, INVALIDATE_ORDER_LUA, keys, [
        input.generation,
        input.orderId,
        input.isDeleted ? '1' : '0',
        JSON.stringify(input.refs),
        String(input.ttlSeconds),
      ]);
    },

    readMappedId(key) {
      if (!validIndexKey(key)) return Promise.resolve(null);
      return backend.get(key);
    },

    async readSetIds(key) {
      if (!validIndexKey(key)) return [];
      const ids = new Set<string>();
      if (backend.sscan) {
        let cursor = '0';
        let pages = 0;
        do {
          const [next, members] = await backend.sscan(key, cursor, 500);
          cursor = next;
          for (const member of members) if (safeOrderId(member)) ids.add(member);
          pages += 1;
        } while (cursor !== '0' && pages < 20 && ids.size < 10_000);
      } else if (backend.smembers) {
        for (const member of (await backend.smembers(key)).slice(0, 10_000)) {
          if (safeOrderId(member)) ids.add(member);
        }
      } else {
        throw new Error('Redis set lookup is unavailable for order cache indexes.');
      }
      const candidates = [...ids];
      if (candidates.length === 0) return [];
      const currentIds = candidates.filter(safeOrderId);
      const canonicalKeys = currentIds.map((id) => canonicalKey(safePrefix, id));
      const keys = [key, ...canonicalKeys];
      const result = await evalRedis(backend, PRUNE_SET_LUA, keys, currentIds);
      if (!Array.isArray(result)) return [];
      return result.filter((member): member is string => typeof member === 'string' && safeOrderId(member));
    },
  };
}

export const orderDetailCacheLuaForTests = {
  write: WRITE_ORDER_LUA,
  invalidate: INVALIDATE_ORDER_LUA,
  pruneSet: PRUNE_SET_LUA,
};
