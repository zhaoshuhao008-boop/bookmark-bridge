# bookmark-bridge

把你的书签从 Linkwarden / Karakeep / linkding / Raindrop 里**完整搬出来**，转成任何浏览器都认的格式，顺便扫一遍死链。

零依赖，一个 Node 脚本就能跑。

```bash
node src/cli.js convert linkwarden-export.json --out bookmarks.html
node src/cli.js check   bookmarks.html --out 体检报告.json
```

---

## 为什么需要它

- **Linkwarden 至今没有 HTML 导出**（[#587](https://github.com/linkwarden/linkwarden/issues/587)，2024-04 提出，54 个 +1，两年多未做），只能导出 JSON，迁到别家很痛苦。
- **Linkwarden 订阅过期后连导出都不给**（[#1595](https://github.com/linkwarden/linkwarden/issues/1595)）——数据是你的，取出来不该付费。
- **Karakeep 的 Netscape 导出会压平目录结构**（[#1981](https://github.com/karakeep-app/karakeep/issues/1981)），几百个文件夹全糊在一起。
- **linkding 有 40 个 +1 在要"链接体检"**（[#68](https://github.com/sissbruecker/linkding/issues/68)，2021 年提出至今没做）。

这些工具都很好，但它们各自锁在自己的格式里。`bookmark-bridge` 做的是那座桥。

---

## 支持格式

**输入**（自动识别，不用指定）

| 来源 | 格式 |
|---|---|
| Linkwarden | JSON 导出（`collections` + `links`） |
| Karakeep | JSON 导出（`bookmarks` + `lists`） |
| linkding | JSON / HTML |
| Raindrop.io | JSON |
| 浏览器 | Netscape Bookmark File（Chrome / Firefox / Safari / Edge） |
| 其它 | 任何含 URL 的 JSON（递归嗅探） |

**输出**：Netscape HTML（全浏览器通用）或扁平 JSON。

---

## 三个设计选择

**1. 认不出就兜底，绝不静默返回空**

对方改个字段名，专用解析器就可能一条都抓不到——而用户看到的只是"导入成功，0 条书签"。所以每个导入器跑完都检查：如果结果是 0 条但文件里明明有 URL，就退回通用递归嗅探再试一次，并在输出里标 `+fallback`。少字段好过零结果。

**2. "被挡住"不等于"已死亡"**

实测 `nodejs.org` 在部分网络环境下恒返回 403（Cloudflare 挡的是检测端的 IP，不是链接坏了）。这类链接会被标成 `blocked / 可能是平台拦截`，**不会**进入"确定失效"列表。

只有 **404 / 410 / 无效 URL** 才判死。超时、5xx、限流一律归为"需人工确认"。

判断错的代价是不对称的：漏判一条死链只是没清理干净，误判一条好链会让用户删掉自己的收藏。

**3. 保留一切能保留的**

文件夹层级、添加时间、标签、描述、HTML 实体全部往返保留。迁移工具最不该做的事就是"顺手帮你精简"。

---

## 命令

```bash
# 看看文件里有什么
node src/cli.js info backup.json

# 转成浏览器能导入的 HTML
node src/cli.js convert backup.json --out bookmarks.html

# 只输出扁平 JSON 列表
node src/cli.js convert backup.json --to json

# 体检死链
node src/cli.js check bookmarks.html --out report.json

# 只看确定失效的
node src/cli.js check bookmarks.html --dead-only

# 从标准输入读
cat backup.json | node src/cli.js convert - --out out.html
```

体检选项：`--concurrency N`（默认 6）、`--timeout MS`（默认 8000）。

---

## 结果怎么读

| 判定 | 含义 | 该做什么 |
|---|---|---|
| 正常 | 200 | 不用管 |
| 已跳转 | 301/302 到新地址 | 可以考虑更新 URL |
| **死链** | 404 / 410 | **可以放心删** |
| 域名不存在 | DNS 解析失败 | 可以删 |
| 拒绝访问 | 403/401 | **先手工确认**，常是平台拦截 |
| 超时 / 服务器错误 / 限流 | 对方的问题 | 过段时间再测 |

---

## 开发

```bash
node test/run.js
```

16 个用例，每个都对应一个真实踩过的坑（书签被静默丢弃、Raindrop 被误判、403 被当成死链等）。

模块：

- `src/netscape.js` — Netscape 格式读写
- `src/importers.js` — 各家导入器 + 嗅探 + 兜底
- `src/check.js` — 并发探测与判定
- `src/cli.js` — 命令行

---

## 许可

MIT
