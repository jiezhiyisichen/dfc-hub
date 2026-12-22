/* ==========================================================================
   DFC HUB — shared site behaviour
   Vanilla JS, no dependencies. Loaded with defer on every page.
   ========================================================================== */
(function () {
  "use strict";

  var DATA = (typeof window !== "undefined" && window.__DFC_DATA__) || null;

  /* ---------------------------------------------------------------- utils */
  function $(sel, root) {
    return (root || document).querySelector(sel);
  }

  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function firstOfKind(release, kind) {
    var assets = (release && release.assets) || [];
    for (var i = 0; i < assets.length; i++) {
      if (assets[i].kind === kind) return assets[i];
    }
    return null;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 0) return "";
    var units = ["B", "KB", "MB", "GB"];
    var i = 0;
    var n = bytes;
    while (n >= 1024 && i < units.length - 1) {
      n = n / 1024;
      i++;
    }
    return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + " " + units[i];
  }

  function formatDate(iso, withTime) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "—";
    var pad = function (v) {
      return String(v).padStart(2, "0");
    };
    var s =
      d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    if (withTime) s += " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    return s;
  }

  function applyData() {
    if (!DATA) return;
    var latest = (DATA.latest && DATA.latest.release) || null;

    $$("[data-latest-version]").forEach(function (el) {
      el.textContent = latest ? latest.tag : "—";
    });

    /* 「重大更新」只可能在正式版上出现（sync-releases.mjs 里已强约束），
       这里只是把它在首页亮出来，数据里没有 major 就保持隐藏。 */
    var isMajor = !!(latest && latest.major);
    $$("[data-latest-major]").forEach(function (el) {
      if (isMajor) el.removeAttribute("hidden");
      else el.setAttribute("hidden", "");
    });

    $$("[data-latest-date]").forEach(function (el) {
      el.textContent = latest ? formatDate(latest.publishedAt) + " 发布" : "暂无正式版";
    });

    $$("[data-latest-name]").forEach(function (el) {
      el.textContent = (latest && latest.name) || "节枝特效工具";
    });

    $$("[data-release-count]").forEach(function (el) {
      el.textContent = String((DATA.releases || []).length);
    });

    $$("[data-sync-time]").forEach(function (el) {
      el.textContent = DATA.generatedAt ? formatDate(DATA.generatedAt, true) : "—";
    });

    $$("[data-sync-line]").forEach(function (el) {
      el.textContent =
        "DATA SYNC · " + (DATA.generatedAt ? formatDate(DATA.generatedAt, true) : "—");
    });

    /* home: tool download card */
    var toolAsset = latest ? firstOfKind(latest, "tool") : null;
    $$("[data-tool-download]").forEach(function (el) {
      if (toolAsset) {
        el.setAttribute("href", toolAsset.url);
        el.setAttribute("rel", "noopener noreferrer");
        el.removeAttribute("aria-disabled");
      } else if (latest) {
        el.setAttribute("href", latest.url);
      }
    });

    $$("[data-tool-file]").forEach(function (el) {
      if (toolAsset) {
        el.textContent = toolAsset.name + (toolAsset.size ? " · " + formatBytes(toolAsset.size) : "");
      }
    });

    $$("[data-year]").forEach(function (el) {
      el.textContent = String(new Date().getFullYear());
    });

    /* 手动刷新数据后，首页的收录一览也要跟着重画 */
    if (typeof window.__DFC_CATALOG_REFRESH__ === "function") window.__DFC_CATALOG_REFRESH__();
  }

  /* --------------------------------------------------------------- header */
  function initHeader() {
    var header = $("#siteHeader");
    var toggle = $("#navToggle");
    var nav = $("#primaryNav");

    if (header) {
      var onScroll = function () {
        header.classList.toggle("is-stuck", window.scrollY > 8);
      };
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
    }

    if (toggle && nav) {
      var setOpen = function (open) {
        document.body.classList.toggle("nav-open", open);
        document.body.classList.toggle("is-locked", open);
        toggle.setAttribute("aria-expanded", open ? "true" : "false");
        toggle.setAttribute("aria-label", open ? "关闭菜单" : "打开菜单");
      };

      toggle.addEventListener("click", function () {
        setOpen(!document.body.classList.contains("nav-open"));
      });

      nav.addEventListener("click", function (e) {
        if (e.target.closest("a")) setOpen(false);
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && document.body.classList.contains("nav-open")) {
          setOpen(false);
        }
      });

      window.addEventListener("resize", function () {
        if (window.innerWidth > 860) setOpen(false);
      });

      document.addEventListener("click", function (e) {
        if (
          document.body.classList.contains("nav-open") &&
          !e.target.closest("#primaryNav") &&
          !e.target.closest("#navToggle")
        ) {
          setOpen(false);
        }
      });
    }
  }

  /* --------------------------------------------------------------- reveal */
  function initReveal() {
    var items = $$(".reveal");
    if (!items.length) return;

    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      items.forEach(function (el) {
        el.classList.add("is-in");
      });
      return;
    }

    document.documentElement.classList.add("anim-ready");

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            io.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
    );

    items.forEach(function (el) {
      io.observe(el);
    });

    /* 安全网：任何已进入视口却因浏览器调度没触发回调的元素，1.5s 后强制显示 */
    window.setTimeout(function () {
      items.forEach(function (el) {
        if (el.classList.contains("is-in")) return;
        var rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight && rect.bottom > 0) {
          el.classList.add("is-in");
        }
      });
    }, 1500);
  }

  /* ------------------------------------------------------------- scrollspy */
  function initScrollSpy() {
    var links = $$('#primaryNav a[href^="#"], .wiki-toc a[href^="#"]');
    if (!links.length) return;

    var map = {};
    links.forEach(function (a) {
      var id = a.getAttribute("href").slice(1);
      var section = document.getElementById(id);
      if (section) map[id] = a;
    });

    var ids = Object.keys(map);
    if (!ids.length) return;

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          links.forEach(function (a) {
            a.classList.remove("is-active");
          });
          map[entry.target.id].classList.add("is-active");
        });
      },
      { rootMargin: "-45% 0px -50% 0px" }
    );

    ids.forEach(function (id) {
      io.observe(document.getElementById(id));
    });
  }

  /* --------------------------------------------------------------- video */
  function initVideoFacade() {
    /* 百科页：任意带 data-bvid 的按钮，点一下就换成播放器 */
    $$("[data-bvid]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var bvid = btn.getAttribute("data-bvid");
        if (!bvid) return;
        var embed = document.createElement("div");
        embed.className = "video-embed";
        var iframe = document.createElement("iframe");
        iframe.src =
          "https://player.bilibili.com/player.html?bvid=" +
          encodeURIComponent(bvid) +
          "&page=1&high_quality=1&danmaku=1&autoplay=1";
        iframe.title = btn.getAttribute("data-vtitle") || "B 站视频";
        iframe.setAttribute("frameborder", "0");
        iframe.setAttribute("scrolling", "no");
        iframe.setAttribute("allowfullscreen", "true");
        iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
        iframe.setAttribute("referrerpolicy", "no-referrer-when-downgrade");
        embed.appendChild(iframe);
        btn.replaceWith(embed);
      });
    });

    /* 旧写法（首页曾经的单视频门面）保留兼容 */
    var facade = $("#videoFacade");
    var frame = $("#videoFrame");
    if (!facade || !frame) return;

    facade.addEventListener("click", function () {
      var iframe = document.createElement("iframe");
      iframe.src =
        "https://player.bilibili.com/player.html?bvid=BV1upnG6BEtF&page=1&high_quality=1&danmaku=1&autoplay=1";
      iframe.title = "DFC 地图 × 节枝特效工具 · 实机演示";
      iframe.setAttribute("frameborder", "0");
      iframe.setAttribute("scrolling", "no");
      iframe.setAttribute("allowfullscreen", "true");
      iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
      iframe.setAttribute("referrerpolicy", "no-referrer-when-downgrade");
      frame.innerHTML = "";
      frame.appendChild(iframe);
    });
  }

  /* ------------------------------------------------------------- lightbox */
  /* ------------------------------------------------------- 首页收录一览
   * 一行一个 mod：名字 / 最新版本 / 累计下载。
   * 本体读 __DFC_DATA__，附属读 __DFC_MODS__，两边字段形状不同，各取各的。
   * 下载量拿不到时显示「平台未统计」，不把 null 当 0。
   * ---------------------------------------------------------------------- */
  var CHANNEL_LABEL = { release: "正式版", beta: "测试版", preview: "预览版" };

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sumDownloads(list) {
    var sum = 0;
    var has = false;
    (list || []).forEach(function (r) {
      if (typeof r.downloads === "number") {
        sum += r.downloads;
        has = true;
        return;
      }
      (r.assets || []).forEach(function (a) {
        if (typeof a.downloads === "number") {
          sum += a.downloads;
          has = true;
        }
      });
    });
    return has ? sum : null;
  }

  function fmtCount(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function miniBadges(release) {
    if (!release) return "";
    var out = "";
    if (release.hotfix) out += '<span class="badge badge--hotfix">紧急修复</span>';
    if (release.major) out += '<span class="badge badge--major">重大更新</span>';
    if (release.unstable) out += '<span class="badge badge--unstable">不稳定</span>';
    var ch = release.channel;
    if (ch) {
      var tone = ch === "release" ? "release" : ch === "beta" ? "beta" : "preview";
      out +=
        '<span class="badge badge--' + tone + '">' + (CHANNEL_LABEL[ch] || ch) + "</span>";
    }
    return out;
  }

  function catalogRow(o) {
    var dl =
      o.downloads === null
        ? '<span class="cat-unknown">平台未统计</span>'
        : "<b>" + fmtCount(o.downloads) + "</b> 次下载";
    return (
      '<a class="cat-row' +
      (o.star ? " cat-row--star" : "") +
      (o.error ? " cat-row--error" : "") +
      '" href="' +
      o.href +
      '">' +
      '<span class="cat-name">' +
      (o.star ? '<i class="cat-star" aria-hidden="true">★</i>' : "") +
      esc(o.name) +
      (o.kind ? "<em>" + esc(o.kind) + "</em>" : "") +
      "</span>" +
      '<span class="cat-ver"><b class="mono">' +
      esc(o.version) +
      "</b>" +
      (o.pending
        ? '<em class="cat-pending" title="上游已经打了 tag，但作者还没发布 Release">待发布 ' +
          esc(o.pending) +
          "</em>"
        : "") +
      miniBadges(o.release) +
      "</span>" +
      '<span class="cat-dl">' +
      dl +
      "</span>" +
      '<span class="cat-go" aria-hidden="true">→</span>' +
      "</a>"
    );
  }

  function initModBoard() {
    var board = $("[data-mod-board]");
    if (!board) return;

    function paint() {
      var base = DATA || window.__DFC_DATA__ || null;
      var mods = (window.__DFC_MODS__ && window.__DFC_MODS__.mods) || [];
      var rows = [];

      if (base) {
        var latest = (base.latest && base.latest.release) || null;
        rows.push(
          catalogRow({
            href: "downloads.html",
            name: "JDFTS-tools（原 Jiezhimod）",
            kind: "本体",
            star: true,
            version: latest ? latest.tag : "—",
            release: latest,
            downloads: sumDownloads(base.releases),
          })
        );
      }

      mods.forEach(function (m) {
        rows.push(
          catalogRow({
            href: "downloads.html?mod=" + encodeURIComponent(m.id),
            name: m.name,
            kind: m.error ? "读取失败" : m.series ? m.series + " 系列" : "附属",
            star: false,
            version: m.latest ? m.latest.tag : "—",
            release: m.latest,
            downloads: sumDownloads(m.releases),
            error: !!m.error,
            pending: m.pendingTag && m.pendingTag.tag ? m.pendingTag.tag : "",
          })
        );
      });

      board.innerHTML = rows.length
        ? rows.join("")
        : '<p class="catalog-empty">还没有收录任何 mod。</p>';

      $$("[data-mod-count]").forEach(function (el) {
        el.textContent = rows.length + " 个";
      });
    }

    paint();
    window.__DFC_CATALOG_REFRESH__ = paint;
  }

  function initLightbox() {
    var box = $("#lightbox");
    if (!box) return;

    var img = $("#lbImg");
    var cap = $("#lbCap");
    var shots = $$(".shot[data-full]");
    if (!shots.length) return;

    var current = 0;
    var lastFocus = null;

    function items() {
      return shots.filter(function (f) {
        return f.offsetParent !== null;
      });
    }

    function show(index) {
      var list = items();
      if (!list.length) return;
      current = (index + list.length) % list.length;
      var fig = list[current];
      var src = fig.getAttribute("data-full");
      var caption = fig.getAttribute("data-caption") || "";
      img.src = src;
      img.alt = caption;
      cap.textContent = caption + "  ·  " + (current + 1) + " / " + list.length;
      box.classList.toggle("is-single", list.length <= 1);
      box.classList.add("is-open");
      document.body.classList.add("is-locked");
    }

    function close() {
      box.classList.remove("is-open");
      document.body.classList.remove("is-locked");
      img.removeAttribute("src");
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }

    shots.forEach(function (fig, i) {
      fig.setAttribute("tabindex", "0");
      fig.addEventListener("click", function () {
        lastFocus = fig;
        show(i);
      });
      fig.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          lastFocus = fig;
          show(i);
        }
      });
    });

    $("#lbClose").addEventListener("click", close);
    $("#lbPrev").addEventListener("click", function (e) {
      e.stopPropagation();
      show(current - 1);
    });
    $("#lbNext").addEventListener("click", function (e) {
      e.stopPropagation();
      show(current + 1);
    });

    box.addEventListener("click", function (e) {
      if (e.target === box) close();
    });

    document.addEventListener("keydown", function (e) {
      if (!box.classList.contains("is-open")) return;
      if (e.key === "Escape") close();
      if (e.key === "ArrowLeft") show(current - 1);
      if (e.key === "ArrowRight") show(current + 1);
    });
  }

  /* --------------------------------------------------------- data refresh
     纯静态站没有后端，但访客可以自己把最新的版本清单拉一遍：
     带时间戳请求 releases.json（绕开任何缓存），就地重渲染，不用等下一次部署。 */
  function initDataRefresh() {
    var btns = $$("[data-refresh]");
    if (!btns.length) return;

    btns.forEach(function (btn) {
      var label = btn.querySelector("[data-refresh-label]") || btn;
      var idleText = label.textContent;
      var timer = null;

      function reset(text, delay) {
        clearTimeout(timer);
        timer = setTimeout(function () {
          label.textContent = idleText;
          btn.classList.remove("is-busy");
          btn.removeAttribute("disabled");
        }, delay);
        if (text) label.textContent = text;
      }

      btn.addEventListener("click", function () {
        if (btn.classList.contains("is-busy")) return;
        btn.classList.add("is-busy");
        btn.setAttribute("disabled", "");
        label.textContent = "同步中…";

        fetch("assets/data/releases.json?t=" + Date.now(), { cache: "no-store" })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (json) {
            /* 就地覆盖，不换对象：downloads.js / live-sync.js 抓的都是同一个引用，
               换对象的话它们手上的还是旧快照，点了「刷新」本体卡片也不会变。 */
            if (DATA && typeof DATA === "object") {
              Object.keys(DATA).forEach(function (k) {
                delete DATA[k];
              });
              Object.keys(json).forEach(function (k) {
                DATA[k] = json[k];
              });
            } else {
              DATA = json;
              window.__DFC_DATA__ = json;
            }
            applyData();
            /* 附属的版本清单也一起刷，否则点完按钮只有本体更新了 */
            return fetch("assets/data/mods.json?t=" + Date.now(), { cache: "no-store" })
              .then(function (res) {
                return res.ok ? res.json() : null;
              })
              .catch(function () {
                return null;
              })
              .then(function (mods) {
                /* 就地改，不换对象：downloads.js 加载时抓的是同一个引用 */
                if (mods && window.__DFC_MODS__) {
                  window.__DFC_MODS__.mods = mods.mods;
                  window.__DFC_MODS__.generatedAt = mods.generatedAt;
                } else if (mods) {
                  window.__DFC_MODS__ = mods;
                }
                if (typeof window.__DFC_RERENDER__ === "function") window.__DFC_RERENDER__();

                var tag = json && json.latest && json.latest.release ? json.latest.release.tag : "—";
                if (window.DFC_LIVE && typeof window.DFC_LIVE.sync === "function") {
                  /* 快照本身也可能是几小时前的，再问一次上游才算「手动刷新」 */
                  label.textContent = "和上游校对…";
                  window.DFC_LIVE.sync({ force: true }).then(function (info) {
                    if (info && info.added) reset("拉到 " + info.added + " 个新版本", 2600);
                    else reset("已是最新 " + tag, 2200);
                  });
                } else {
                  reset("已是最新 " + tag, 2200);
                }
              });
          })
          .catch(function () {
            reset("同步失败，稍后再试", 2400);
          });
      });
    });
  }

  /* ----------------------------------------------------------------- boot */
  function boot() {
    applyData();
    initModBoard();
    initHeader();
    initReveal();
    initScrollSpy();
    initVideoFacade();
    initLightbox();
    initDataRefresh();

    if (!DATA) {
      $$("[data-latest-version]").forEach(function (el) {
        if (!el.textContent.trim()) el.textContent = "—";
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  /* expose a couple of helpers for the downloads page */
  window.DFC = { formatBytes: formatBytes, formatDate: formatDate };
})();
