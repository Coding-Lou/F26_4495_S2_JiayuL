-- Compare-and-delete: releases the lock only when it still holds the caller's token.
-- KEYS[1] lock   ARGV[1] token   Returns 1 when deleted, 0 when the lock is gone or owned by someone else.
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
