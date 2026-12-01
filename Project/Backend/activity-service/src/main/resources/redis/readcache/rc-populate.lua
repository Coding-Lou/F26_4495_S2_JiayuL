-- Version-fenced population of one read-cache entry (L2).
--
-- KEYS[1] data hash   {v = revision, b = envelope json}   (TTL)
-- KEYS[2] fence       highest revision known to be valid  (no TTL, never deleted by expiry)
-- KEYS[3] lock        the rebuild lock (only read here)
-- ARGV[1] candidate revision, decimal string   ARGV[2] envelope json   ARGV[3] ttl in ms
-- ARGV[4] lock token, or ''                    ARGV[5] '1' = the writer must still own the lock
--
-- Returns one of: STORED, STORED_ADVANCED (stored and raised the fence), LOCK_NOT_OWNED,
-- FENCE_MISSING (the fence is gone: the caller must re-initialise it from the database),
-- STALE_VERSION (candidate < fence), SUPERSEDED (candidate < the revision already cached).
-- Nothing is written unless the result starts with STORED. Revisions are compared as decimal
-- strings (length, then lexicographic), so there is no loss of precision above 2^53.

local function cmp(a, b)
  if #a ~= #b then
    if #a < #b then return -1 end
    return 1
  end
  if a == b then return 0 end
  if a < b then return -1 end
  return 1
end

if ARGV[5] == '1' then
  local owner = redis.call('GET', KEYS[3])
  if owner ~= ARGV[4] then
    return 'LOCK_NOT_OWNED'
  end
end

local fence = redis.call('GET', KEYS[2])
if not fence then
  return 'FENCE_MISSING'
end
if cmp(ARGV[1], fence) < 0 then
  return 'STALE_VERSION'
end

local existing = redis.call('HGET', KEYS[1], 'v')
if existing and cmp(ARGV[1], existing) < 0 then
  return 'SUPERSEDED'
end

redis.call('HSET', KEYS[1], 'v', ARGV[1], 'b', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
if cmp(ARGV[1], fence) > 0 then
  redis.call('SET', KEYS[2], ARGV[1])
  return 'STORED_ADVANCED'
end
return 'STORED'
