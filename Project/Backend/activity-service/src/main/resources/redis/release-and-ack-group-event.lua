-- Compensates one rejected admission and acknowledges its stream entry in ONE atomic step.
-- The XACK result is the idempotency token: only the first caller for a given stream entry sees 1,
-- so a redelivered or concurrently processed entry can never release a seat twice, and a crash can
-- never fall between the release and the acknowledgement.
-- KEYS[1]: seat counter
-- KEYS[2]: admitted-users set
-- KEYS[3]: registration stream
-- ARGV[1]: participant subject, ARGV[2]: consumer group, ARGV[3]: stream entry id
--
-- 0 = entry was already acknowledged: nothing released
-- 1 = acknowledged and the seat was released
-- 2 = acknowledged, the participant was not admitted (nothing to release)
-- 3 = acknowledged, the seat counter is missing (nothing released)
if redis.call('XACK', KEYS[3], ARGV[2], ARGV[3]) == 0 then
    return 0
end
if redis.call('EXISTS', KEYS[1]) == 0 then
    return 3
end
if redis.call('SREM', KEYS[2], ARGV[1]) == 0 then
    return 2
end
redis.call('INCR', KEYS[1])
return 1
