-- Writes the event meta only when it does not exist yet (lazy load after Redis loss or for events
-- created before the meta existed). An explicit update (setEventMeta) always wins, so a lazy load
-- can never overwrite a newer status.
-- KEYS[1]: event meta hash
-- ARGV[1]: status, ARGV[2]: opensAt (epoch ms), ARGV[3]: closesAt (epoch ms)
-- 1 = written, 0 = already present
if redis.call('EXISTS', KEYS[1]) == 1 then
    return 0
end
redis.call('HSET', KEYS[1], 'status', ARGV[1], 'opensAt', ARGV[2], 'closesAt', ARGV[3])
return 1
