-- Use only the GET/SET/EVAL permissions already required for shared sessions.
-- Each hash prefix addresses a bounded bucket. Store and compare full digests
-- inside it so a collision never attributes failures to a different account.
local active, accounts, peers, recent = unpack(KEYS)
local op, account, pair, id, marker = unpack(ARGV)
local reset, window, limit, parallel, accountThreshold, pairThreshold, maxDelay, timestamp = unpack(ARGV, 6)
local now = tonumber(timestamp)
local function loadBucket(key)
    return cjson.decode(redis.call('GET', key) or '{}')
end
local function save(key, records, ttl)
    redis.call('SET', key, cjson.encode(records), 'PX', next(records) and ttl or 1)
end
local function put(key, bucket, name, at, n, ttl)
    local size, oldest = 0, nil
    bucket[name] = nil
    for field, v in pairs(bucket) do
        if now - v[1] >= tonumber(ttl) then
            bucket[field] = nil
        else
            size = size + 1
            if not oldest or v[1] < bucket[oldest][1] then oldest = field end
        end
    end
    if size >= tonumber(limit) then bucket[oldest] = nil end
    bucket[name] = {at, n}
    save(key, bucket, ttl)
end
if op == 'recent' then
    local v = loadBucket(recent)[marker]
    if v and v[1] <= now and now - v[1] < tonumber(window) then return 1 end
    return 0
end
local function read(bucket, name)
    local v = bucket[name]
    if not v or now - v[1] >= tonumber(reset) then return 0, 0 end
    return v[2], math.min(now, v[1])
end
local function delay(n, at, threshold)
    if n < tonumber(threshold) then return 0 end
    return at + math.min(tonumber(maxDelay), 1000 * 2 ^ (n - threshold + 1)) - now
end
local leases = loadBucket(active)
local byAccount, byPair = loadBucket(accounts), loadBucket(peers)
local a, at = read(byAccount, account)
local p, pt = read(byPair, pair)
p = math.min(a, p)
local lease = 120000
if op == 'begin' then
    if leases[id] then return 0 end
    local wait = math.max(delay(a, at, accountThreshold), delay(p, pt, pairThreshold))
    if wait > 0 then return wait end
    local used = 0
    for name, started in pairs(leases) do
        if now - started >= lease then leases[name] = nil else used = used + 1 end
    end
    if used >= tonumber(parallel) then return 1000 end
    leases[id] = now
    save(active, leases, lease)
    return 0
end
-- A retry after a lost reply cannot count twice or extend a confirmation.
local started = leases[id]
if not started then return 0 end
if op == 'fail' then
    local cap = accountThreshold + 6
    put(accounts, byAccount, account, now, math.min(a + 1, cap), reset)
    put(peers, byPair, pair, now, math.min(p + 1, cap), reset)
elseif op == 'success' then
    byAccount[account], byPair[pair] = nil, nil
    save(accounts, byAccount, reset)
    save(peers, byPair, reset)
    put(recent, loadBucket(recent), marker, started, 1, window)
end
leases[id] = nil
save(active, leases, lease)
return 0
