#!/usr/bin/env node
/**
 * bookmark-bridge — 书签迁移与链接体检
 *
 * 用法：
 *   node src/cli.js convert <输入> [--out 输出] [--to html|json]
 *   node src/cli.js check   <输入> [--out 报告.json] [--concurrency 6] [--timeout 8000]
 *   node src/cli.js info    <输入>
 *
 * 输入可以是 .html / .json 文件；--stdin 从标准输入读。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { importAny } = require('./importers');
const { serializeBookmarks, flatten } = require('./netscape');
const { checkLinks, summarize, VERDICT_LABEL, DEFINITELY_BAD } = require('./check');

function readInput(file) {
  if (!file || file === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  if (!fs.existsSync(file)) {
    fail(`找不到文件：${file}`);
  }
  return fs.readFileSync(file, 'utf8');
}

function fail(msg) {
  console.error('✖ ' + msg);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function load(file) {
  const text = readInput(file);
  if (!text.trim()) fail('输入是空的');
  try {
    return importAny(text);
  } catch (e) {
    fail(e.message);
  }
}

const CMD = process.argv[2];
const args = parseArgs(process.argv.slice(3));
const inputFile = args._[0];

if (!CMD || ['-h', '--help', 'help'].includes(CMD)) {
  console.log(`bookmark-bridge — 书签迁移与链接体检

命令：
  info    <输入>                  看看识别出什么、有多少条
  convert <输入> --out <输出>     转换格式（默认输出 Netscape HTML）
  check   <输入> --out <报告>     批量检测死链

选项：
  --to html|json     convert 的输出格式（默认 html）
  --concurrency N    并发数（默认 6）
  --timeout MS       单条超时（默认 8000）
  --dead-only         只输出确定死掉的链接

输入 '-' 表示从标准输入读。

例：
  node src/cli.js convert linkwarden-export.json --out bookmarks.html
  node src/cli.js check bookmarks.html --out 体检报告.json
`);
  process.exit(0);
}

if (CMD === 'info') {
  if (!inputFile) fail('请给出输入文件');
  const { root, source, stats } = load(inputFile);
  console.log('来源识别：' + source);
  console.log('文件夹：' + stats.folders + ' 个');
  console.log('书签：  ' + stats.bookmarks + ' 条');
  const all = flatten(root, { withPath: true });
  const hosts = {};
  for (const b of all) {
    try {
      hosts[new URL(b.url).hostname] = (hosts[new URL(b.url).hostname] || 0) + 1;
    } catch (_) {}
  }
  const top = Object.entries(hosts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);
  if (top.length) {
    console.log('\n最常出现的域名：');
    for (const [h, n] of top) console.log('  ' + String(n).padStart(4) + '  ' + h);
  }
  process.exit(0);
}

if (CMD === 'convert') {
  if (!inputFile) fail('请给出输入文件');
  const { root, source, stats } = load(inputFile);
  const to = args.to || 'html';
  let output;

  if (to === 'html' || to === 'netscape') {
    output = serializeBookmarks(root);
  } else if (to === 'json') {
    output = JSON.stringify(flatten(root, { withPath: true }), null, 2);
  } else {
    fail('不支持的输出格式：' + to);
  }

  const outPath = args.out;
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, output);
    console.log(`✔ ${source} → ${to}`);
    console.log(`  ${stats.bookmarks} 条书签，${stats.folders} 个文件夹`);
    console.log('  已写入 ' + outPath);
  } else {
    process.stdout.write(output);
  }
  process.exit(0);
}

if (CMD === 'check') {
  if (!inputFile) fail('请给出输入文件');
  const { root, source, stats } = load(inputFile);
  const items = flatten(root, { withPath: true });
  if (!items.length) fail('没有可检测的链接');

  const concurrency = parseInt(args.concurrency, 10) || 6;
  const timeout = parseInt(args.timeout, 10) || 8000;
  const started = Date.now();

  console.log(`检测 ${items.length} 条链接（并发 ${concurrency}，超时 ${timeout}ms）…\n`);

  let lastLine = 0;
  checkLinks(items, {
    concurrency,
    timeout,
    retries: 1,
    onProgress(done, total, url, r) {
      const now = Date.now();
      if (now - lastLine > 120 || done === total || !r.ok) {
        lastLine = now;
        const pct = Math.round((done / total) * 100);
        process.stdout.write(
          `\r${String(pct).padStart(3)}% [${done}/${total}] ${(VERDICT_LABEL[r.verdict] || r.verdict).padEnd(20)}`.slice(
            0,
            78
          )
        );
      }
    },
  }).then((results) => {
    process.stdout.write('\n\n');

    const deadOnly = !!args['dead-only'];
    const out = deadOnly ? results.filter((r) => DEFINITELY_BAD.has(r.verdict)) : results;

    const s = summarize(results);

    if (deadOnly) {
      // --dead-only 时屏幕上只留死链，别把正常链接也铺出来让人以为没生效
      console.log(`确定失效：${out.length} 条（共检测 ${results.length} 条）`);
    } else {
      console.log('结果：');
      for (const [k, v] of Object.entries(s).sort((a, b) => b[1] - a[1])) {
        const label = VERDICT_LABEL[k] || k;
        const mark = DEFINITELY_BAD.has(k) ? '✖' : k === 'alive' || k === 'redirected' ? '✔' : '?';
        console.log(`  ${mark} ${label.padEnd(22)} ${v}`);
      }
    }

    const dead = out;
    if (dead.length) {
      console.log(deadOnly ? '\n失效链接：' : '\n确定失效的链接：');
      for (const d of dead.slice(0, 50)) {
        console.log('  ' + (d.title || '').slice(0, 40).padEnd(42) + d.url);
      }
      if (dead.length > 50) console.log(`  …还有 ${dead.length - 50} 条`);
    } else if (deadOnly) {
      console.log('\n没有发现失效链接 🎉');
    }

    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`\n耗时 ${secs}s`);

    if (args.out) {
      const report = {
        generatedAt: new Date().toISOString(),
        source,
        total: results.length,
        summary: s,
        results: out.map((r) => ({
          url: r.url,
          title: r.title,
          path: r.path,
          verdict: r.verdict,
          status: r.status,
          reason: r.reason,
          finalUrl: r.finalUrl !== r.url ? r.finalUrl : undefined,
        })),
      };
      fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
      fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
      console.log('报告已写入 ' + args.out);
    }
    process.exit(0);
  });
  return;
}

fail('未知命令：' + CMD + '（试试 --help）');
