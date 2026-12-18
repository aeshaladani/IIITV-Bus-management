const { Redis } = require('@upstash/redis');

const enabled = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN;
const client = enabled
  ? new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN
    })
  : null;

const safe = (fn, fallback) => async (...args) => {
  if (!client) return fallback;
  try {
    return await client[fn](...args);
  } catch (e) {
    console.error(`Redis ${fn} failed:`, e.message);
    return fallback;
  }
};

module.exports = {
  get: safe('get', null),
  set: safe('set', null),
  del: safe('del', 0)
};