const { randomUUID } = require('node:crypto');
const origin = 'https://sunny680228.github.io';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const lifetime = 8 * 60 * 60;

async function redis(...command) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command)
  });
  const data = await response.json();
  if (!response.ok || data.error) throw Error('Redis unavailable');
  return data.result;
}

const write = `
if redis.call('EXISTS',KEYS[1]) == 0 then return 404 end
if ARGV[1] == 'vote' then
  local field = 'v:' .. ARGV[2]
  local previous = redis.call('HGET',KEYS[1],field)
  if previous == ARGV[3] then return 200 end
  if previous then redis.call('HINCRBY',KEYS[1],'count:' .. previous,-1) end
  redis.call('HSET',KEYS[1],field,ARGV[3])
  redis.call('HINCRBY',KEYS[1],'count:' .. ARGV[3],1)
else
  local now = tonumber(redis.call('TIME')[1])
  local field = 'm:' .. ARGV[2]
  local previous = tonumber(redis.call('HGET',KEYS[1],field) or '0')
  if now - previous < 2 then return 429 end
  local id = redis.call('HINCRBY',KEYS[1],'messageId',1)
  local comments = cjson.decode(redis.call('HGET',KEYS[1],'comments'))
  table.insert(comments,{id=id,text=ARGV[3]})
  if #comments > 20 then table.remove(comments,1) end
  redis.call('HSET',KEYS[1],field,now,'comments',cjson.encode(comments))
end
return 200`;

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.headers.origin && req.headers.origin !== origin) return res.status(403).json({});
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const body = req.body || {};
    if (req.method === 'POST' && body.action === 'create') {
      const id = randomUUID();
      await redis('EVAL', "redis.call('HSET',KEYS[1],'comments','[]'); return redis.call('EXPIRE',KEYS[1],ARGV[1])", 1, 'kahoot-workshop:' + id, lifetime);
      return res.json({ id });
    }
    const id = req.query.id;
    if (typeof id !== 'string' || !uuid.test(id)) return res.status(400).json({});
    const key = 'kahoot-workshop:' + id;
    if (req.method === 'GET') {
      const [comments, ...counts] = await redis('HMGET', key, 'comments', 'count:0', 'count:1', 'count:2', 'count:3');
      if (!comments) return res.status(404).json({});
      return res.json({ counts: counts.map(Number), comments: JSON.parse(comments) });
    }
    if (req.method !== 'POST') return res.status(405).json({});
    if (typeof body.client !== 'string' || !uuid.test(body.client)) return res.status(400).json({});
    if (Number.isInteger(body.choice) && body.choice >= 0 && body.choice <= 3) {
      const code = await redis('EVAL', write, 1, key, 'vote', body.client, body.choice);
      return res.status(code).json({ ok: code === 200 });
    }
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message || Array.from(message).length > 60) return res.status(400).json({});
    const code = await redis('EVAL', write, 1, key, 'message', body.client, message);
    return res.status(code).json({ ok: code === 200 });
  } catch {
    return res.status(503).json({ error: '互動服務暫時無法連線' });
  }
};
