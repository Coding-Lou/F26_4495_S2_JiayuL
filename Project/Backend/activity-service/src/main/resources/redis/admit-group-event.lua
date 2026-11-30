-- Atomic admission. Rejections change no state at all.
-- KEYS[1]: remaining seats counter
-- KEYS[2]: admitted participant subjects (set)
-- KEYS[3]: registration stream
-- KEYS[4]: event meta hash (status, opensAt, closesAt as epoch milliseconds)
-- ARGV[1]: participant subject
-- ARGV[2]: eventId
-- ARGV[3]: current time, epoch milliseconds (the application's clock, the same one the
--          fulfillment stage uses against Postgres)
--
-- 0 = ADMITTED, 1 = FULL, 2 = DUPLICATE, 3 = NOT_READY (seat counter missing),
-- 4 = META_MISSING, 5 = NOT_OPEN, 6 = CLOSED, 7 = CANCELLED
--
-- Order: DUPLICATE first, so a participant who is already admitted keeps the idempotent answer
-- even after the event was cancelled or closed (the fulfillment stage then resolves that
-- admission); then meta (status, window), then the counter.
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then
    return 2
end

local meta = redis.call('HMGET', KEYS[4], 'status', 'opensAt', 'closesAt')
local status = meta[1]
local opensAt = tonumber(meta[2])
local closesAt = tonumber(meta[3])
if (not status) or opensAt == nil or closesAt == nil then
    return 4
end

local now = tonumber(ARGV[3])
if now == nil then
    return redis.error_reply('Admission time is not a number')
end
if status == 'CANCELLED' then
    return 7
end
if status ~= 'OPEN' then
    -- COMPLETED, and any unknown status, fail closed.
    return 6
end
-- Opens inclusive, closes exclusive (same as GroupEventRepository.tryReserveSeat).
if now < opensAt then
    return 5
end
if now >= closesAt then
    return 6
end

local seats = redis.call('GET', KEYS[1])
if seats == false then
    return 3
end

local remaining = tonumber(seats)
if remaining == nil then
    return redis.error_reply('Seat counter is not a number')
end
if remaining <= 0 then
    return 1
end

redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('XADD', KEYS[3], '*', 'eventId', ARGV[2], 'participantSubject', ARGV[1])
return 0
