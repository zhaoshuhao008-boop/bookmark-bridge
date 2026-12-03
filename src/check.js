/**
 * 链接体检：批量检测书签是否还活着。
 *
 * 设计要点（血泪经验，别随便改）：
 * 1. HEAD 请求很多站点不支持/返回错误码，失败必须回退到 GET，且 GET 只读头不读 body。
 * 2. 淘宝/知乎/微博等会对非常规 UA 返回 403 而不是真死，所以 UA 必须像真实浏览器。
 * 3. 301/302 要跟随，但限制跳转次数，防止死循环。
 * 4. 429/5xx 是"对方忙"，不是"链接死了"，重试后再定性。
 * 5. 逐个瞬时错误不要急着判死，要区分 soft-404（200 但页面是"找不到"）。
 */

'use strict';

const https = require('https');
const http = require('http');
const { URL } = require('url');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** 单个 URL 探测一次 */
function probeOnce(urlStr, opts) {
  const { timeout = 12000, method = 'HEAD', userAgent = DEFAULT_UA, maxRedirects = 5 } = opts;

  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(urlStr);
    } catch (e) {
      return resolve({ ok: false, status: 0, reason: 'invalid-url', error: e.message });
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return resolve({ ok: false, status: 0, reason: 'unsupported-protocol' });
    }

    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.request(
      target,
      {
        method,
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'Accept-Encoding': 'identity',
        },
        timeout,
      },
      (res) => {
        const status = res.statusCode;

        // 重定向
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) {
            return resolve({ ok: false, status, reason: 'too-many-redirects' });
          }
          const next = new URL(res.headers.location, target).toString();
          if (next === urlStr) {
            return resolve({ ok: false, status, reason: 'redirect-loop' });
          }
          return resolve(
            probeOnce(next, { ...opts, maxRedirects: maxRedirects - 1 }).then((r) => ({
              ...r,
              redirectedTo: next,
              finalUrl: r.finalUrl || next,
            }))
          );
        }

        // HEAD 被拒（很多站点 405/403/501），回退 GET
        if (method === 'HEAD' && [403, 405, 501, 400].includes(status)) {
          res.resume();
          return resolve(
            probeOnce(urlStr, { ...opts, method: 'GET' }).then((r) => ({ ...r, viaGet: true }))
          );
        }

        const result = {
          ok: status >= 200 && status < 400,
          status,
          finalUrl: target.toString(),
          contentType: res.headers['content-type'] || '',
        };
        res.resume(); // 丢弃 body
        resolve(result);
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, reason: 'timeout' });
    });
    req.on('error', (e) => {
      resolve({ ok: false, status: 0, reason: 'network-error', error: e.message });
    });
    req.end();
  });
}

/**
 * 带重试的探测。
 * - 5xx / 429 / 超时 / 网络错误 → 重试
 * - 4xx（除 429）→ 不重试，直接判
 * - 域名根本解析不了（ENOTFOUND）→ 不重试，重试也解析不了
 */
async function probe(url, opts = {}) {
  const { retries = 2, retryDelayMs = 600, ...rest } = opts;
  let last;
  for (let i = 0; i <= retries; i++) {
    last = await probeOnce(url, rest);
    const retryable =
      last.reason === 'timeout' ||
      last.reason === 'network-error' ||
      last.status === 429 ||
      (last.status >= 500 && last.status < 600);
    if (last.ok || !retryable) return last;

    // DNS 解析失败重试没有意义，只会浪费时间
    if (last.error && /ENOTFOUND|EAI_AGAIN|ERR_INVALID_URL/.test(last.error)) {
      return { ...last, reason: 'dns-fail' };
    }
    // 超时重试只给一次机会，避免总时长失控
    if (last.reason === 'timeout' && i >= 1) return last;

    if (i < retries) await new Promise((r) => setTimeout(r, retryDelayMs * (i + 1)));
  }
  return last;
}

/**
 * 并发池探测多条链接。
 * @param {Array<{url:string,title?:string,path?:string[]}>} items
 * @param {{concurrency?:number, onProgress?:Function} & object} opts
 */
async function checkLinks(items, opts = {}) {
  const { concurrency = 6, onProgress, ...probeOpts } = opts;
  const results = new Array(items.length);
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      const item = items[i];
      const r = await probe(item.url, probeOpts);
      results[i] = {
        ...item,
        ...r,
        verdict: classify(r),
      };
      done++;
      if (onProgress) onProgress(done, items.length, item.url, results[i]);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/**
 * 把探测结果归类成用户能看懂的状态
 *
 * 关键区分：「404 死链」和「被平台挡住」是两回事。
 * 403 可能是 Cloudflare 拦截了检测端的出口 IP（实测 nodejs.org 在本环境恒 403，
 * 但浏览器打开正常）。这种绝不能报成死链，否则用户会误删好链接。
 */
function classify(r) {
  if (r.ok) {
    if (r.redirectedTo && r.finalUrl !== r.url) return 'redirected';
    return 'alive';
  }
  if (r.reason === 'invalid-url') return 'invalid';
  if (r.reason === 'unsupported-protocol') return 'unsupported';
  if (r.status === 404 || r.status === 410) return 'dead';
  if (r.status === 401 || r.status === 403) return 'blocked';
  if (r.status === 429) return 'rate-limited';
  if (r.reason === 'dns-fail') return 'dns-fail';
  if (r.reason === 'timeout') return 'timeout';
  if (r.status >= 500) return 'server-error';
  if (r.reason) return 'network-error';
  return 'unknown';
}

/**
 * 「确定是坏的」，可以放心删。
 * dns-fail 也算：域名都解析不了，链接不可能还能打开。
 */
const DEFINITELY_BAD = new Set(['dead', 'dns-fail', 'invalid', 'unsupported']);
/** 「需要人看」，机器判断不了 */
const NEEDS_REVIEW = new Set([
  'blocked',
  'rate-limited',
  'timeout',
  'server-error',
  'network-error',
  'dns-fail',
  'unknown',
]);

const VERDICT_LABEL = {
  alive: '正常',
  redirected: '已跳转',
  dead: '死链',
  blocked: '拒绝访问(可能是平台拦截)',
  'rate-limited': '被限流',
  timeout: '超时',
  'server-error': '服务器错误',
  'network-error': '网络错误',
  'dns-fail': '域名不存在',
  invalid: 'URL 无效',
  unsupported: '不支持的协议',
  unknown: '未知',
};

/** 按状态汇总 */
function summarize(results) {
  const counts = {};
  for (const r of results) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  return counts;
}

module.exports = {
  probe,
  probeOnce,
  checkLinks,
  classify,
  summarize,
  VERDICT_LABEL,
  DEFINITELY_BAD,
  NEEDS_REVIEW,
  DEFAULT_UA,
};
