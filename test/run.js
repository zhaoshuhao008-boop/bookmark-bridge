/**
 * 回归测试。每个用例都对应一个真实踩过的坑。
 * 用最简单的方式跑，不引入测试框架。
 */

'use strict';

const assert = require('assert');
const {
  parseBookmarks,
  serializeBookmarks,
  flatten,
  makeFolder,
  makeBookmark,
} = require('../src/netscape');
const { importAny } = require('../src/importers');
const { classify, DEFINITELY_BAD } = require('../src/check');

let pass = 0;
let fail = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✔ ' + name);
  } catch (e) {
    fail++;
    failures.push({ name, error: e });
    console.log('  ✖ ' + name);
    console.log('    ' + e.message);
  }
}

console.log('\nNetscape 格式');

test('解析嵌套文件夹', () => {
  const html = `<DL><p>
    <DT><H3>工作</H3>
    <DL><p>
      <DT><A HREF="https://github.com">GitHub</A>
      <DT><H3>子分类</H3>
      <DL><p>
        <DT><A HREF="https://nodejs.org">Node</A>
      </DL><p>
    </DL><p>
  </DL><p>`;
  const r = parseBookmarks(html);
  const all = flatten(r, { withPath: true });
  assert.strictEqual(all.length, 2, '应解析出 2 条书签');
  assert.deepStrictEqual(all[1].path, ['工作', '子分类'], '嵌套路径应正确');
});

// 回归：曾经因为判断 full.startsWith('<A')，而 token 实际是 '<DT><A ...'，
// 导致所有书签被静默丢弃。往返测试必须非空才有意义。
test('往返一致且不为空（防书签被静默丢弃）', () => {
  const root = makeFolder({
    name: 'Bookmarks',
    children: [
      makeFolder({
        name: 'F',
        children: [makeBookmark({ url: 'https://a.com', title: 'A & B' })],
      }),
    ],
  });
  const out = serializeBookmarks(root);
  const back = parseBookmarks(out);
  const a = flatten(root);
  const b = flatten(back);
  assert.strictEqual(a.length, 1, '原始应有 1 条');
  assert.strictEqual(b.length, 1, '往返后应有 1 条');
  assert.strictEqual(b[0].title, 'A & B', 'HTML 实体应正确还原');
});

test('容忍无 <DT> 前缀的裸标签', () => {
  const r = parseBookmarks('<DL><p><H3>X</H3><DL><p><A HREF="https://x.com">X</A></DL><p></DL>');
  assert.strictEqual(flatten(r).length, 1);
});

test('容忍未闭合的 DL', () => {
  const r = parseBookmarks('<DL><p><DT><H3>X</H3><DL><p><DT><A HREF="https://x.com">X</A>');
  assert.strictEqual(flatten(r).length, 1);
});

test('空输入不炸', () => {
  const r = parseBookmarks('');
  assert.strictEqual(flatten(r).length, 0);
});

console.log('\n导入器');

test('Linkwarden 按 collections 分组', () => {
  const { root, source, stats } = importAny(
    JSON.stringify({
      collections: [
        { name: 'A', links: [{ name: 'x', url: 'https://x.com' }] },
        { name: 'B', links: [{ name: 'y', url: 'https://y.com' }] },
      ],
    })
  );
  assert.strictEqual(source, 'linkwarden');
  assert.strictEqual(stats.bookmarks, 2);
});

test('Karakeep 从 content.url 取链接', () => {
  const { stats } = importAny(
    JSON.stringify({
      bookmarks: [{ title: 'n', content: { type: 'link', url: 'https://n.com' } }],
    })
  );
  assert.strictEqual(stats.bookmarks, 1);
});

// 回归：Raindrop 的 {items, collections} 曾被 Linkwarden 分支误吞，
// 导入 0 条且不报错 —— 静默丢数据是最坏的情况。
test('Raindrop 不被误判为 Linkwarden（防静默丢数据）', () => {
  const { source, stats } = importAny(
    JSON.stringify({
      items: [{ title: 'm', link: 'https://m.com', collection: { $id: 1 } }],
      collections: [{ $id: 1, title: 'C' }],
    })
  );
  assert.strictEqual(source, 'raindrop', '来源应识别为 raindrop');
  assert.strictEqual(stats.bookmarks, 1, '必须导入到 1 条');
});

// 回归：对方改了字段名时，专用导入器抓不到，必须靠兜底救回来。
test('格式改版时兜底恢复（防静默丢数据）', () => {
  const { stats, source } = importAny(
    JSON.stringify({
      collections: [{ name: 'A', entries: [{ source: 'https://new.com', label: 'N' }] }],
    })
  );
  assert.ok(stats.bookmarks >= 1, '应靠兜底抓回至少 1 条');
  assert.ok(source.includes('fallback'), '应标明用了兜底');
});

test('坏 JSON 给出可读错误', () => {
  assert.throws(() => importAny('{坏'), /JSON/);
});

console.log('\n链接判定');

// 回归：Cloudflare 会拦截检测端 IP，nodejs.org 实测恒 403 但链接是好的。
// 这种必须归为 blocked，绝不能归为 dead，否则用户会误删好链接。
test('403 判为 blocked 而非 dead', () => {
  assert.strictEqual(classify({ ok: false, status: 403 }), 'blocked');
});

test('404 判为 dead', () => {
  assert.strictEqual(classify({ ok: false, status: 404 }), 'dead');
});

test('410 判为 dead', () => {
  assert.strictEqual(classify({ ok: false, status: 410 }), 'dead');
});

test('5xx 判为 server-error 而非 dead', () => {
  assert.strictEqual(classify({ ok: false, status: 503 }), 'server-error');
});

test('超时判为 timeout 而非 dead', () => {
  assert.strictEqual(classify({ ok: false, status: 0, reason: 'timeout' }), 'timeout');
});

test('域名不存在单列', () => {
  assert.strictEqual(classify({ ok: false, status: 0, reason: 'dns-fail' }), 'dns-fail');
});

// 回归：--dead-only 曾经只过滤报告文件，屏幕上仍打印全部汇总，
// 用户看到一堆正常链接会以为选项没生效。
test('DEFINITELY_BAD 只含真正该删的', () => {
  assert.ok(DEFINITELY_BAD.has('dead'));
  assert.ok(DEFINITELY_BAD.has('dns-fail'));
  assert.ok(!DEFINITELY_BAD.has('blocked'), 'blocked 不能被判死');
  assert.ok(!DEFINITELY_BAD.has('timeout'), 'timeout 不能被判死');
  assert.ok(!DEFINITELY_BAD.has('alive'));
});

console.log(`\n${pass} 通过，${fail} 失败\n`);
if (fail > 0) process.exit(1);
