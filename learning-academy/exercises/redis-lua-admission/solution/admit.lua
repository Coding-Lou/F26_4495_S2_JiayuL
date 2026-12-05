-- Reference solution for ex.lua-admission (simplified teaching code, not the production script).
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then
  return 2
end
local seats = redis.call('GET', KEYS[1])
if seats == false then
  return 3
end
local remaining = tonumber(seats)
if remaining == nil then
  return redis.error_reply('seat counter is not a number')
end
if remaining <= 0 then
  return 1
end
redis.call('DECR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 0
