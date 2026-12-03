/**
 * Netscape Bookmark File 读写
 *
 * 这是所有浏览器通用的书签交换格式（Chrome / Firefox / Safari / Edge / linkding /
 * Linkwarden / Karakeep 都认）。规范参考 Chromium 的 bookmark_html_writer.cc。
 *
 * 只依赖 Node 内置模块，无第三方依赖。
 */

'use strict';

/** 一条书签 */
function makeBookmark({ url, title, addedAt, description, icon, tags, private: priv }) {
  const b = { url, title: title || url };
  if (addedAt) b.addedAt = addedAt instanceof Date ? addedAt : new Date(addedAt);
  if (description) b.description = description;
  if (icon) b.icon = icon;
  if (tags) b.tags = tags;
  if (priv !== undefined) b.private = priv;
  return b;
}

/** 一个文件夹（可嵌套） */
function makeFolder({ name, children = [], addedAt }) {
  const f = { name: name || 'Untitled', children };
  if (addedAt) f.addedAt = addedAt instanceof Date ? addedAt : new Date(addedAt);
  return f;
}

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unesc(s) {
  return String(s).replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (m, dec, hex, named) => {
      if (dec) return String.fromCodePoint(parseInt(dec, 10));
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[named];
    }
  );
}

const toUnix = (d) => (d ? Math.floor(new Date(d).getTime() / 1000) : 0);

/**
 * 序列化为 Netscape Bookmark File 格式。
 * @param {{title?:string, children:Array}} root
 * @returns {string}
 */
function serializeBookmarks(root) {
  const out = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- This is an automatically generated file.',
    '     It will be read and overwritten.',
    '     DO NOT EDIT! -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '',
    '<DL><p>',
  ];

  for (const child of root.children || []) walk(child, 1);
  out.push('</DL><p>', '');
  return out.join('\n');

  function walk(node, depth) {
    const pad = '    '.repeat(depth);
    if (node.children) {
      const attrs = node.addedAt ? ` ADD_DATE="${toUnix(node.addedAt)}"` : '';
      out.push(`${pad}<DT><H3${attrs}>${esc(node.name)}</H3>`);
      out.push(`${pad}<DL><p>`);
      for (const c of node.children) walk(c, depth + 1);
      out.push(`${pad}</DL><p>`);
    } else {
      let a = `HREF="${esc(node.url)}"`;
      if (node.addedAt) a += ` ADD_DATE="${toUnix(node.addedAt)}"`;
      if (node.icon) a += ` ICON="${esc(node.icon)}"`;
      if (node.tags && node.tags.length) a += ` TAGS="${esc(node.tags.join(','))}"`;
      out.push(`${pad}<DT><A ${a}>${esc(node.title)}</A>`);
      if (node.description) out.push(`${pad}<DD>${esc(node.description)}`);
    }
  }
}

function readAttrs(s) {
  const attrs = {};
  const re = /([A-Za-z_][\w-]*)\s*=\s*"([^"]*)"/g;
  let a;
  while ((a = re.exec(s))) attrs[a[1].toUpperCase()] = unesc(a[2]);
  return attrs;
}

/**
 * 解析 Netscape Bookmark File 格式。
 *
 * 结构：<DT><H3>Folder</H3> 之后跟一个 <DL> ... </DL>，DL 里是它的内容。
 * 所以正确的做法是：H3 建文件夹并挂到当前父级，DL 只负责"进入"这个文件夹。
 *
 * 容忍各种脏数据：多余空白、大小写、未闭合标签、<DT> 缺失、裸 <A>。
 *
 * @param {string} html
 * @returns {{children: Array}}
 */
function parseBookmarks(html) {
  const root = makeFolder({ name: 'Bookmarks' });
  /** 当前打开的所有文件夹，最后一个就是容器 */
  const stack = [root];
  /** 刚创建的、还在等自己 <DL> 的文件夹 */
  let pendingFolder = null;
  let pendingDesc = null;

  const current = () => stack[stack.length - 1];

  const flushDesc = () => {
    if (pendingDesc !== null) {
      const cur = current();
      const last = cur.children[cur.children.length - 1];
      if (last && !last.children) last.description = pendingDesc.trim();
      pendingDesc = null;
    }
  };

  const tokenRe = new RegExp(
    [
      '<DT>\\s*<H3([^>]*)>([\\s\\S]*?)<\\/H3>',
      '<H3([^>]*)>([\\s\\S]*?)<\\/H3>',
      '<DT>\\s*<A\\s+([^>]*)>([\\s\\S]*?)<\\/A>',
      '<A\\s+([^>]*)>([\\s\\S]*?)<\\/A>',
      '<DD>([\\s\\S]*?)(?=<DT>|<DL>|<\\/DL>|$)',
      '<DL[^>]*>',
      '<\\/DL>',
    ].join('|'),
    'gi'
  );

  let m;
  while ((m = tokenRe.exec(html))) {
    const [full, h3a, h3t, h3a2, h3t2, aa, at, aa2, at2, dd] = m;

    if (h3a !== undefined || h3a2 !== undefined) {
      flushDesc();
      const attrs = readAttrs(h3a !== undefined ? h3a : h3a2);
      const folder = makeFolder({
        name: unesc(h3t !== undefined ? h3t : h3t2).trim() || 'Untitled',
        addedAt: attrs.ADD_DATE ? new Date(parseInt(attrs.ADD_DATE, 10) * 1000) : undefined,
      });
      current().children.push(folder);
      pendingFolder = folder;
      continue;
    }

    if (aa !== undefined || aa2 !== undefined) {
      flushDesc();
      const attrs = readAttrs(aa !== undefined ? aa : aa2);
      if (!attrs.HREF) continue;
      const bm = makeBookmark({
        url: attrs.HREF,
        title: unesc(at !== undefined ? at : at2).trim(),
        addedAt: attrs.ADD_DATE ? new Date(parseInt(attrs.ADD_DATE, 10) * 1000) : undefined,
        icon: attrs.ICON,
      });
      if (attrs.TAGS) {
        bm.tags = attrs.TAGS.split(',').map((t) => t.trim()).filter(Boolean);
      }
      if (attrs.PRIVATE !== undefined) {
        bm.private = attrs.PRIVATE === '1' || attrs.PRIVATE.toLowerCase() === 'true';
      }
      current().children.push(bm);
      continue;
    }

    if (full.toUpperCase() === '<DL>') {
      // 进入最近一个尚未展开的文件夹；没有就原地不动
      if (pendingFolder) {
        stack.push(pendingFolder);
        pendingFolder = null;
      } else {
        stack.push(current());
      }
      continue;
    }

    if (full.toUpperCase() === '</DL>') {
      flushDesc();
      if (stack.length > 1) stack.pop();
      continue;
    }

    if (full.toUpperCase().startsWith('<DD')) {
      flushDesc();
      pendingDesc = dd || '';
      continue;
    }
  }
  flushDesc();

  return root;
}

/** 扁平化：把所有书签抽成一维数组，可选带上所在文件夹路径 */
function flatten(root, opts = {}) {
  const out = [];
  const walk = (node, path) => {
    if (node.children) {
      for (const c of node.children) walk(c, c.children ? [...path, c.name] : path);
    } else {
      out.push(opts.withPath ? { ...node, path } : node);
    }
  };
  for (const c of root.children || []) {
    if (c.children) walk(c, [c.name]);
    else out.push(opts.withPath ? { ...c, path: [] } : c);
  }
  return out;
}

module.exports = {
  makeBookmark,
  makeFolder,
  serializeBookmarks,
  parseBookmarks,
  flatten,
  esc,
  unesc,
};
