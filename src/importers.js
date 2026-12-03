/**
 * 各家书签工具的导入器。
 *
 * 支持：
 * - Linkwarden  JSON 导出（带 collections）
 * - Karakeep    JSON 导出（带 lists / nested）
 * - linkding    HTML（标准 Netscape）与 JSON
 * - Raindrop.io JSON（浏览器插件导出）
 * - 浏览器原生 HTML（Netscape，由 netscape.js 处理）
 * - 通用 JSON：自动嗅探结构
 *
 * 原则：宁可保留未知字段，也不要因为一家格式变了就整个失败。
 * 每个导入器都返回统一的 { children } 树。
 */

'use strict';

const { makeBookmark, makeFolder, parseBookmarks } = require('./netscape');

/** 安全取字符串 */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** 从各种可能的字段名里猜 URL */
function pickUrl(o) {
  return str(o.url) || str(o.href) || str(o.link) || str(o.website) || str(o.source);
}

function pickTitle(o) {
  return str(o.title) || str(o.name) || str(o.label) || '';
}

function pickDate(o) {
  const v = o.createdAt || o.created_at || o.created || o.addDate || o.dateAdded || o.addedAt;
  if (!v) return undefined;
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  return isNaN(d) ? undefined : d;
}

function pickTags(o) {
  const t = o.tags || o.labels;
  if (Array.isArray(t)) {
    return t.map((x) => (typeof x === 'string' ? x : x && (x.name || x.label))).filter(Boolean);
  }
  if (typeof t === 'string') return t.split(',').map((s) => s.trim()).filter(Boolean);
  return undefined;
}

const looksLikeUrl = (s) => /^https?:\/\//i.test(String(s || ''));
const hasBookmarks = (o) =>
  o && (pickUrl(o) || (Array.isArray(o.children) && o.children.some(hasBookmarks)));

/**
 * Linkwarden：{ collections: [{ name, links: [...] }], links: [...] }
 * 也可能直接是数组。
 */
function importLinkwarden(data) {
  const collections = data.collections || [];
  const looseLinks = data.links || [];
  const root = makeFolder({ name: 'Bookmarks' });

  for (const c of collections) {
    const folder = makeFolder({ name: pickTitle(c) || '未命名收藏夹' });
    for (const l of c.links || []) {
      const url = pickUrl(l);
      if (!url) continue;
      folder.children.push(
        makeBookmark({
          url,
          title: pickTitle(l),
          addedAt: pickDate(l),
          description: str(l.description),
          tags: pickTags(l),
        })
      );
    }
    if (folder.children.length) root.children.push(folder);
  }

  if (looseLinks.length) {
    const f = makeFolder({ name: '未分类' });
    for (const l of looseLinks) {
      const url = pickUrl(l);
      if (!url) continue;
      f.children.push(
        makeBookmark({
          url,
          title: pickTitle(l),
          addedAt: pickDate(l),
          description: str(l.description),
          tags: pickTags(l),
        })
      );
    }
    if (f.children.length) root.children.push(f);
  }

  return root;
}

/**
 * Karakeep：{ bookmarks: [{ title, content: { type:'link', url }, tags:[{name}] }], lists: [...] }
 */
function importKarakeep(data) {
  const root = makeFolder({ name: 'Bookmarks' });
  const items = data.bookmarks || data.items || (Array.isArray(data) ? data : []);

  for (const it of items) {
    const content = it.content || {};
    const url =
      str(content.url) ||
      pickUrl(it) ||
      (Array.isArray(content) ? pickUrl(content[0] || {}) : '');
    if (!url) continue;

    const bm = makeBookmark({
      url,
      title: pickTitle(it) || str(it.title),
      addedAt: pickDate(it),
      description: str(it.note) || str(it.summary) || str(it.description),
      tags: pickTags(it),
    });

    // Karakeep 的 listId 可以映射成分组
    const listId = it.listId || it.list_id;
    if (listId) {
      let f = root.children.find((c) => c.children && c.__listId === listId);
      if (!f) {
        const meta = (data.lists || []).find((l) => l.id === listId);
        f = makeFolder({ name: meta ? pickTitle(meta) : String(listId) });
        f.__listId = listId;
        root.children.push(f);
      }
      f.children.push(bm);
    } else {
      root.children.push(bm);
    }
  }
  return root;
}

/**
 * linkding JSON：[{ url, title, description, tag_names: [], date_added }]
 * 或 { bookmarks: [...] }
 */
function importLinkdingJSON(data) {
  const items = Array.isArray(data) ? data : data.bookmarks || data.results || [];
  const root = makeFolder({ name: 'Bookmarks' });
  for (const it of items) {
    const url = pickUrl(it);
    if (!url) continue;
    root.children.push(
      makeBookmark({
        url,
        title: pickTitle(it),
        addedAt: pickDate(it),
        description: str(it.description) || str(it.notes),
        tags: pickTags(it) || (Array.isArray(it.tag_names) ? it.tag_names : undefined),
      })
    );
  }
  return root;
}

/**
 * Raindrop.io：{ items: [{ title, link, created, collection: { $id }, tags }] }
 * 或数组。
 */
function importRaindrop(data) {
  const items = Array.isArray(data) ? data : data.items || [];
  const collections = Array.isArray(data.collections) ? data.collections : [];
  const byId = new Map(collections.map((c) => [String(c._id || c.id), c]));
  const root = makeFolder({ name: 'Bookmarks' });
  const folders = new Map();

  for (const it of items) {
    const url = pickUrl(it) || str(it.link);
    if (!url) continue;
    const bm = makeBookmark({
      url,
      title: pickTitle(it),
      addedAt: pickDate(it),
      description: str(it.excerpt) || str(it.note),
      tags: pickTags(it),
    });
    const cid = it.collection && String(it.collection.$id || it.collection);
    if (cid && cid !== '-1' && cid !== '0' && cid !== 'unsorted') {
      let f = folders.get(cid);
      if (!f) {
        const meta = byId.get(cid);
        f = makeFolder({ name: meta ? pickTitle(meta) : '收藏夹 ' + cid });
        folders.set(cid, f);
        root.children.push(f);
      }
      f.children.push(bm);
    } else {
      root.children.push(bm);
    }
  }
  return root;
}

/** 通用递归嗅探：找任何像书签的节点 */
function importGeneric(node, depth = 0) {
  if (depth > 12) return makeFolder({ name: 'Bookmarks' });

  if (Array.isArray(node)) {
    const f = makeFolder({ name: 'Bookmarks' });
    for (const item of node) {
      if (typeof item === 'string' && looksLikeUrl(item)) {
        f.children.push(makeBookmark({ url: item, title: item }));
      } else if (item && typeof item === 'object') {
        const sub = importGeneric(item, depth + 1);
        if (hasBookmarks(item) && !sub.children.length) {
          f.children.push(...sub.children);
        } else {
          f.children.push(...sub.children);
        }
      }
    }
    return f;
  }

  if (node && typeof node === 'object') {
    const url = pickUrl(node);
    if (url) {
      const f = makeFolder({ name: 'Bookmarks' });
      f.children.push(
        makeBookmark({
          url,
          title: pickTitle(node),
          addedAt: pickDate(node),
          description: str(node.description) || str(node.note),
          tags: pickTags(node),
        })
      );
      // 同时可能有 nested children
      const extra = node.children || node.bookmarks || node.links;
      if (extra) {
        const sub = importGeneric(extra, depth + 1);
        f.children.push(...sub.children);
      }
      return f;
    }

    // 容器类型：找第一个看起来是列表的字段
    const containerKeys = [
      'children',
      'bookmarks',
      'links',
      'items',
      'collections',
      'lists',
      'data',
      'results',
      'bookmark',
    ];
    for (const k of containerKeys) {
      if (node[k] !== undefined) {
        const f = makeFolder({ name: 'Bookmarks' });
        const sub = importGeneric(node[k], depth + 1);
        f.children.push(...sub.children);
        if (f.children.some(hasBookmarks)) return f;
      }
    }

    // 兜底：遍历所有字段
    const f = makeFolder({ name: 'Bookmarks' });
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') {
        const sub = importGeneric(v, depth + 1);
        if (sub.children.some(hasBookmarks)) f.children.push(...sub.children);
      }
    }
    return f;
  }

  return makeFolder({ name: 'Bookmarks' });
}

/**
 * 入口：根据内容自动选择导入器。
 * @param {string} text 文件内容
 * @param {string} [hint] 'linkwarden' | 'karakeep' | 'linkding' | 'raindrop' | 'html'
 * @returns {{root:any, source:string, stats:{folders:number,bookmarks:number}}}
 */
function importAny(text, hint) {
  const trimmed = text.trimStart();
  let source = hint;

  if (!source) {
    if (/^<!DOCTYPE NETSCAPE|<DL>|<DT><H3/i.test(trimmed) || /<html/i.test(trimmed)) {
      source = 'html';
    } else {
      source = 'json';
    }
  }

  if (source === 'html') {
    const root = parseBookmarks(text);
    return { root, source: 'netscape-html', stats: countTree(root) };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error('这不是合法的 JSON：' + e.message);
  }

  // 嗅探 JSON 的来源。
  // 顺序很重要：判定条件要从"最独特"到"最宽泛"，否则会被前面的宽泛规则抢走。
  // 历史教训：Raindrop 的 {items, collections} 曾被 Linkwarden 的 {collections} 条件误吞，
  // 导入后 0 条书签且不报错 —— 静默丢数据是最坏的 bug。
  if (!hint || hint === 'json' || hint === 'generic') {
    if (Array.isArray(data) && data[0] && data[0].tag_names) {
      source = 'linkding';
    } else if (data.bookmarks && (data.lists || (data.bookmarks[0] && data.bookmarks[0].content))) {
      source = 'karakeep';
    } else if (
      Array.isArray(data.items) &&
      (data.collections || data.items[0] && (data.items[0].link || data.items[0].excerpt))
    ) {
      source = 'raindrop';
    } else if (Array.isArray(data.collections)) {
      source = 'linkwarden';
    } else if (Array.isArray(data.links)) {
      source = 'linkwarden';
    } else {
      source = 'generic';
    }
  }

  let root;
  switch (source) {
    case 'linkwarden':
      root = importLinkwarden(data);
      break;
    case 'karakeep':
      root = importKarakeep(data);
      break;
    case 'linkding':
      root = importLinkdingJSON(data);
      break;
    case 'raindrop':
      root = importRaindrop(data);
      break;
    default:
      root = importGeneric(data);
      source = 'generic';
  }

  // 保险：专用导入器可能因为对方格式改版而什么都没抓到。
  // 这时候不能静默返回空，退回通用嗅探再试一次 —— 少字段好过零结果。
  const stats = countTree(root);
  if (stats.bookmarks === 0 && containsUrls(data)) {
    const fallback = importGeneric(data);
    const fs2 = countTree(fallback);
    if (fs2.bookmarks > 0) {
      return { root: fallback, source: source + '+fallback', stats: fs2 };
    }
  }

  return { root, source, stats };
}

/** 数据里是否出现过任何 http(s) URL，用来判断"导入 0 条"是不是不该发生 */
function containsUrls(node, depth = 0) {
  if (depth > 8 || node == null) return false;
  if (typeof node === 'string') return looksLikeUrl(node);
  if (Array.isArray(node)) return node.some((n) => containsUrls(n, depth + 1));
  if (typeof node === 'object') {
    return Object.values(node).some((v) => containsUrls(v, depth + 1));
  }
  return false;
}

function countTree(root) {
  let folders = 0;
  let bookmarks = 0;
  const walk = (n) => {
    if (n.children) {
      for (const c of n.children) {
        if (c.children) {
          folders++;
          walk(c);
        } else bookmarks++;
      }
    }
  };
  walk(root);
  return { folders, bookmarks };
}

module.exports = {
  importAny,
  importLinkwarden,
  importKarakeep,
  importLinkdingJSON,
  importRaindrop,
  importGeneric,
  countTree,
  pickUrl,
};
