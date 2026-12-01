-- Raises the fence to at least ARGV[1] (used to re-initialise a lost fence from the database).
-- KEYS[1] fence   ARGV[1] revision, decimal string   ARGV[2] ttl in ms for a ZERO fence
-- Returns 1 when written, 0 when already >=.
--
-- A fence of revision 0 means "this event does not exist (yet)". Such fences are created by reads
-- of unknown ids, which anyone can send, so they MUST expire; a real revision (>= 1) is permanent.
-- If the event is created later, rc-invalidate raises the fence to its revision with a plain SET,
-- which also removes the TTL. If the zero fence expires first, the next population finds the fence
-- missing and re-initialises it from the database.
local function cmp(a, b)
  if #a ~= #b then
    if #a < #b then return -1 end
    return 1
  end
  if a == b then return 0 end
  if a < b then return -1 end
  return 1
end
local fence = redis.call('GET', KEYS[1])
if (not fence) or cmp(ARGV[1], fence) > 0 then
  redis.call('SET', KEYS[1], ARGV[1])
  if ARGV[1] == '0' then
    redis.call('PEXPIRE', KEYS[1], ARGV[2])
  end
  return 1
end
if ARGV[1] == '0' and fence == '0' and redis.call('PTTL', KEYS[1]) == -1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])   -- heal a zero fence written without a TTL
end
return 0
