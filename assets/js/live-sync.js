/* ==========================================================================
   HBM-DFC 圈下载站 — 打开页面就和上游校对一次

   为什么要有这个文件：
   GitHub Actions 的定时任务（cron）只是「尽力而为」。仓库近期只有机器人提交时，
   实际触发频率会被压到几个小时一次，页面上「数据同步」的时间就会停住不动。
   与其等下一次部署，不如访客打开页面时直接问一次上游 —— 只拉每个仓库最近几个版本，
   有新版本就插进清单里就地重画，拿不到就安静地用快照（绝不影响页面可用性）。

   规则不重复写：通道 / 紧急修复 / 重大更新 / 不稳定 / 附件归类的判定，
   全部来自 window.__DFC_LABELS__（构建时由 scripts/release-labels.mjs 生成）。
   ========================================================================== */
(function () {
  "use strict";

  var L = window.__DFC_LABELS__;
  if (!L || typeof L.detectKind !== "function") return; // 规则副本缺失：只用快照

  var DATA = window.__DFC_DATA__ || null;
  var MODS = window.__DFC_MODS__ || null;
  if (!DATA && !MODS) return;

  var API_GITHUB = "https://api.github.com";
  var API_GITEE = "https://gitee.com/api/v5";
  var PER_PAGE = 8;
  var TIMEOUT_MS = 8000;
  var CACHE_KEY = "dfc-hub:live-check";
  var TTL_MS = 10 * 60 * 1000; // 10 分钟内重复打开不再打扰上游
  var BASE_REPO =
    (DATA && DATA.source && DATA.source.tool) || "jiezhiyisichen/DFC-Map-Creation-Tool";

  /* ------------------------------------------------------------- 小工具 */
  function fmtTime(ms) {
    var d = new Date(ms);
    var p = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    return p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ttlOk(at) {
    return typeof at === "number" && Date.now() - at < TTL_MS;
  }

  function readCache() {
    try {
      return JSON.parse(window.localStorage.getItem(CACHE_KEY) || "null");
    } catch (e) {
      return null;
    }
  }

  function writeCache(at, hasNew) {
    try {
      window.localStorage.setItem(CACHE_KEY, JSON.stringify({ at: at, hasNew: !!hasNew }));
    } catch (e) {
      /* 隐私模式，忽略 */
    }
  }

  function fetchJson(url) {
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    var opts = { cache: "no-store", headers: { Accept: "application/json" } };
    if (ctrl) {
      opts.signal = ctrl.signal;
      timer = window.setTimeout(function () {
        ctrl.abort();
      }, TIMEOUT_MS);
    }
    return window
      .fetch(url, opts)
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.text();
      })
      .then(function (text) {
        // Gitee 没有内容时返回字面量 null
        if (!text || text === "null") return [];
        return JSON.parse(text);
      })
      .then(function (json) {
        if (!Array.isArray(json)) throw new Error("不是版本数组");
        return json;
      })
      .finally(function () {
        if (timer) window.clearTimeout(timer);
      });
  }

  /* ------------------------------------------------------- 版本归一化 */
  /* 只做「卡片能画出来」所需要的那部分：附件、标签、标题、时间、下载次数。
     说明正文不在这里做完整 Markdown 渲染，截前 600 字转成纯段落即可。 */
  function normalize(raw, ctx) {
    var tag = raw.tag_name || raw.name || "unknown";
    var platform = ctx.platform;
    var body = raw.body || "";

    var assets = (raw.assets || [])
      .map(function (a) {
        var kind = L.detectKind(a.name, a.browser_download_url);
        if (ctx.isBase && kind === "mod") kind = "tool";
        if (ctx.isBase && kind === "pack") kind = "map";
        return {
          name: a.name,
          kind: kind,
          size: a.size || 0,
          downloads: typeof a.download_count === "number" ? a.download_count : null,
          url: a.browser_download_url,
          mirror: null,
        };
      })
      .filter(function (a) {
        if (a.kind === "other" || !a.url) return false;
        return !(ctx.ignore || []).some(function (re) {
          try {
            return re.test(a.name);
          } catch (e) {
            return false;
          }
        });
      });

    var counted = assets.filter(function (a) {
      return typeof a.downloads === "number";
    });

    var channel = L.detectChannel(tag, !!raw.prerelease, raw.name);
    var release = {
      id: ctx.id + "#" + tag,
      tag: tag,
      version: String(tag).replace(/^v/i, "").trim(),
      channel: channel,
      hotfix: L.detectHotfix(tag, raw.name || "", body),
      major: L.detectMajor(tag, raw.name || "", body, channel),
      unstable: L.detectUnstable(tag, raw.name || "", body),
      name: raw.name || tag,
      publishedAt: raw.published_at || raw.created_at || null,
      url:
        raw.html_url ||
        (platform === "gitee"
          ? "https://gitee.com/" + ctx.repo + "/releases/tag/" + encodeURIComponent(tag)
          : "https://github.com/" + ctx.repo + "/releases/tag/" + encodeURIComponent(tag)),
      prerelease: !!raw.prerelease,
      draft: !!raw.draft,
      assets: assets,
      downloads: counted.length
        ? counted.reduce(function (n, a) {
            return n + a.downloads;
          }, 0)
        : null,
      notesText: body.replace(/[`*_>#~]/g, "").slice(0, 600),
      notesHtml: body ? "<p>" + esc(body.replace(/[`*_>#~]/g, "").slice(0, 600)) + "</p>" : "",
    };

    if (ctx.isBase) {
      release.repo = ctx.repo;
    } else {
      release.modId = ctx.id;
      release.platform = platform;
      release.repo = ctx.repo;
    }
    return release;
  }

  function byDateDesc(a, b) {
    return new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0);
  }

  function sumDownloads(list) {
    var nums = list.filter(function (n) {
      return typeof n === "number";
    });
    return nums.length
      ? nums.reduce(function (a, b) {
          return a + b;
        }, 0)
      : null;
  }

  /* --------------------------------------------------------- 合并进快照 */
  /* 就地改对象：downloads.js 在加载时抓的是同一个引用，改完重画就能看到新数据。 */
  function mergeInto(list, fresh) {
    var have = {};
    (list || []).forEach(function (r) {
      have[r.tag] = r;
    });

    var added = 0;
    var touched = 0;

    fresh.forEach(function (r) {
      if (r.draft) return;
      var old = have[r.tag];
      if (!old) {
        list.push(r);
        added++;
        return;
      }
      /* 已有版本：把变化的下载次数带过去（Gitee 没有这个字段，保持 null） */
      if (typeof r.downloads === "number" && r.downloads !== old.downloads) {
        old.downloads = r.downloads;
        touched++;
      }
    });

    if (added || touched) list.sort(byDateDesc);
    return { added: added, touched: touched };
  }

  function mergeMods(freshByMod) {
    var added = 0;
    (MODS.mods || []).forEach(function (mod) {
      var fresh = freshByMod[mod.id];
      if (!fresh || !fresh.length) return;
      var res = mergeInto(mod.releases || (mod.releases = []), fresh);
      added += res.added;
      if (!res.added && !res.touched) return;

      var pool = (mod.releases || []).filter(function (r) {
        return !r.draft;
      });
      if (pool.length) mod.latest = pool[0];
      mod.downloads = sumDownloads(
        (mod.releases || []).map(function (r) {
          return r.downloads;
        })
      );
    });
    return added;
  }

  function mergeBase(fresh) {
    if (!DATA || !Array.isArray(DATA.releases) || !fresh.length) return 0;
    var res = mergeInto(DATA.releases, fresh);
    if (!res.added && !res.touched) return 0;

    var live = DATA.releases.filter(function (r) {
      return !r.draft;
    });
    DATA.counts = DATA.counts || {};
    DATA.counts.all = live.length;
    ["release", "beta", "preview"].forEach(function (ch) {
      DATA.counts[ch] = live.filter(function (r) {
        return r.channel === ch;
      }).length;
    });

    DATA.latest = DATA.latest || {};
    /* 只在「更新的正式版」出现时替换，绝不把 header 上的版本往回退 */
    fresh.forEach(function (r) {
      if (r.draft || r.channel !== "release") return;
      var cur = DATA.latest.release;
      if (!cur || new Date(r.publishedAt || 0) > new Date(cur.publishedAt || 0)) {
        DATA.latest.release = r;
      }
      var curTool = DATA.latest.tool;
      var hasTool = (r.assets || []).some(function (a) {
        return a.kind === "tool";
      });
      if (hasTool && (!curTool || new Date(r.publishedAt || 0) > new Date(curTool.publishedAt || 0))) {
        DATA.latest.tool = r;
      }
    });
    return res.added;
  }

  /* ------------------------------------------------------------- 拉上游 */
  function urlFor(platform, repo) {
    if (platform === "gitee") {
      return (
        API_GITEE +
        "/repos/" +
        repo +
        "/releases?per_page=" +
        PER_PAGE +
        "&direction=desc&page=1"
      );
    }
    return API_GITHUB + "/repos/" + repo + "/releases?per_page=" + PER_PAGE;
  }

  function platformsOf(mods) {
    var tasks = [];
    if (BASE_REPO) {
      tasks.push({
        key: "__base__",
        ctx: { id: "jiezhimod", platform: "github", repo: BASE_REPO, isBase: true, ignore: [] },
      });
    }
    (mods || []).forEach(function (m) {
      if (!m || !m.repo || !m.platform) return;
      tasks.push({
        key: m.id,
        ctx: {
          id: m.id,
          platform: m.platform,
          repo: m.repo,
          isBase: false,
          ignore: (m.ignore || []).map(function (src) {
            try {
              return new RegExp(src, "i");
            } catch (e) {
              return /$^/;
            }
          }),
        },
      });
    });
    return tasks;
  }

  /* ------------------------------------------------------------ 画校时 */
  /* 整行重写而不是往后追加：手动刷新时 site.js 会把这一行按快照重置，
     追加式写法会被抹掉、还留个「已标记」的坑。 */
  function stampLive(at, added) {
    var snap = DATA && DATA.generatedAt ? DATA.generatedAt : null;
    var d = snap ? new Date(snap) : null;
    var pad = function (n) {
      return n < 10 ? "0" + n : String(n);
    };
    var snapText =
      d && !isNaN(d.getTime())
        ? d.getFullYear() +
          "-" +
          pad(d.getMonth() + 1) +
          "-" +
          pad(d.getDate()) +
          " " +
          pad(d.getHours()) +
          ":" +
          pad(d.getMinutes())
        : "—";

    var tail = " · 已校对 " + fmtTime(at) + (added ? "（+ " + added + " 版）" : "");
    document.querySelectorAll("[data-sync-line]").forEach(function (el) {
      el.textContent = "DATA SYNC · " + snapText + tail;
    });

    var timeEl = document.querySelector("[data-sync-time]");
    if (timeEl) {
      var note =
        timeEl.parentNode && timeEl.parentNode.parentNode
          ? timeEl.parentNode.parentNode.querySelector(".vb-note")
          : null;
      if (note) {
        note.textContent = "快照 " + snapText + " · 已和上游校对 " + fmtTime(at);
      }
    }
  }

  function repaint(added) {
    if (!added) return;
    if (typeof window.__DFC_RERENDER__ === "function") window.__DFC_RERENDER__();
    if (typeof window.__DFC_CATALOG_REFRESH__ === "function") window.__DFC_CATALOG_REFRESH__();
  }

  /* ---------------------------------------------------------------- 主流程 */
  var running = null;

  function sync(options) {
    if (running) return running;
    var force = !!(options && options.force);

    var tasks = platformsOf(MODS && MODS.mods);
    if (!tasks.length) return Promise.resolve({ added: 0, latestTag: null });

    running = Promise.all(
      tasks.map(function (task) {
        return fetchJson(urlFor(task.ctx.platform, task.ctx.repo))
          .then(function (raw) {
            return {
              key: task.key,
              list: raw.map(function (r) {
                return normalize(r, task.ctx);
              }),
            };
          })
          .catch(function () {
            return { key: task.key, list: [] }; // 单个仓库失败不影响其它
          });
      })
    )
      .then(function (results) {
        var freshByMod = {};
        var baseList = [];
        results.forEach(function (r) {
          if (r.key === "__base__") baseList = r.list;
          else freshByMod[r.key] = r.list;
        });

        var added = mergeBase(baseList) + mergeMods(freshByMod);
        var at = Date.now();
        writeCache(at, added > 0);
        stampLive(at, added);
        repaint(added);

        var tag =
          (DATA && DATA.latest && DATA.latest.release && DATA.latest.release.tag) || null;
        return { added: added, latestTag: tag };
      })
      .catch(function () {
        return { added: 0, latestTag: null };
      })
      .finally(function () {
        running = null;
      });

    return running;
  }

  window.DFC_LIVE = { sync: sync, lastAt: null };

  /* 自动跑一次：10 分钟内校对过、或快照本身还很新，就不打扰上游 */
  function boot() {
    var cache = readCache();
    if (cache && ttlOk(cache.at)) {
      stampLive(cache.at, 0);
      return;
    }
    var snapAt = DATA && DATA.generatedAt ? new Date(DATA.generatedAt).getTime() : 0;
    if (snapAt && Date.now() - snapAt < TTL_MS) {
      stampLive(snapAt, 0);
      return;
    }
    window.setTimeout(function () {
      sync();
    }, 300);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
