-- Applies a committed revision to L2: raises the fence (never lowers it) and removes any cached
-- entry older than that revision. Idempotent: a duplicate or an older revision changes nothing
-- that a newer one did not already change, and never deletes a newer entry.
--
-- KEYS[1] data hash   KEYS[2] fence
-- ARGV[1] committed revision, decimal string
-- Returns: ADVANCED_REMOVED, ADVANCED, REMOVED or NOOP.

local function cmp(a, b)
  if #a ~= #b then
    if #a < #b then return -1 end
    return 1
  end
  if a == b then return 0 end
  if a < b then return -1 end
  return 1
end

local advanced = false
local fence = redis.call('GET', KEYS[2])
if (not fence) or cmp(ARGV[1], fence) > 0 then
  redis.call('SET', KEYS[2], ARGV[1])
  advanced = true
end

local removed = false
local v = redis.call('HGET', KEYS[1], 'v')
if v and cmp(v, ARGV[1]) < 0 then
  redis.call('DEL', KEYS[1])
  removed = true
end

if advanced and removed then return 'ADVANCED_REMOVED' end
if advanced then return 'ADVANCED' end
if removed then return 'REMOVED' end
return 'NOOP'
