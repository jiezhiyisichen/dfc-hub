#!/usr/bin/env node
/**
 * smoke-downloads.mjs
 * ---------------------------------------------------------------------------
 * 给 assets/js/downloads.js 做一次"无浏览器"的冒烟测试。
 *
 * 为什么要它：下载页的线路切换（自动 / Gitee / GitHub）全在客户端算出来，
 * 静态检查看不出来；而 Cloudflare Pages 是**推送即上线**，脚本一旦在浏览器里
 * 抛异常，线上就直接白屏。这里用一个极小的 DOM 垫片把脚本真正跑一遍，
 * 断言三种线路下生成的 HTML 地址形态正确、且不会因为缺 mirrors 字段崩溃。
 *
 * 用法：node scripts/smoke-downloads.mjs
 *
 * 注意：本文件**不写反斜杠**（正则一律改成 includes 判断）。
 * Git Bash 在 heredoc 里做路径转换，会把反斜杠吃成斜杠，导致正则全废。
 * ---------------------------------------------------------------------------
 */
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detectHotfix, compareVersion } from "./release-labels.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/* --------------------------------------------------------------- DOM 垫片 */
function makeEl(attrs) {
  return {
    innerHTML: "",
    textContent: "",
    hidden: true,
    attrs: attrs || {},
    scrollHeight: 0,
    clientHeight: 0,
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    addEventListener() {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
  };
}

function buildEnv(search) {
  const els = new Map();
  const document = {
    readyState: "complete",
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl({ id }));
      return els.get(id);
    },
    querySelector(sel) {
      if (!els.has(sel)) els.set(sel, makeEl({ sel }));
      return els.get(sel);
    },
    querySelectorAll() { return []; },
    addEventListener() {},
  };
  const store = new Map();
  const win = {
    location: { search: search || "", pathname: "/downloads.html", hash: "" },
    history: { replaceState() {} },
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
    },
    open() {},
  };
  return { win, document, els };
}

const DATA_JS = readFileSync(resolve(ROOT, "assets/data/releases.js"), "utf8");
const LOCAL_JS = readFileSync(resolve(ROOT, "data/releases.js"), "utf8");
const MODS_JS = readFileSync(resolve(ROOT, "assets/data/mods.js"), "utf8");
const PAGE_JS = readFileSync(resolve(ROOT, "assets/js/downloads.js"), "utf8");

function boot(win, document) {
  new Function("window", DATA_JS + ";" + LOCAL_JS)(win);
  new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
    win, document, URLSearchParams, setTimeout, clearTimeout
  );
}

function run(search) {
  const { win, document, els } = buildEnv(search);
  boot(win, document);
  return els.get("releaseList").innerHTML || "";
}

let failures = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log("  PASS  " + name);
  } else {
    failures++;
    console.log("  FAIL  " + name + (extra ? "   [" + extra + "]" : ""));
  }
}
function section(t) {
  console.log("");
  console.log("[smoke] " + t);
}

const GITEE_JAR = 'href="https://gitee.com/yi-sichen-jiezhi/';
const GH_JAR = 'href="https://github.com/jiezhiyisichen/';

section("自动线路（有 Gitee 就走 Gitee）");
const auto = run("");
check("渲染出了版本卡片", auto.length > 2000, "len=" + auto.length);
check("默认主下载地址是 Gitee", auto.indexOf(GITEE_JAR) !== -1);
check("给了 GitHub 备用按钮", auto.indexOf("GitHub 备用") !== -1);
check("资产里标注了当前线路", auto.indexOf("线路 Gitee") !== -1);
check("发布页同时给 GitHub 与 Gitee", auto.indexOf("GitHub ↗") !== -1 && auto.indexOf("Gitee ↗") !== -1);

section("强制 Gitee 线路");
const g = run("?mirror=gitee");
check("主下载地址是 Gitee", g.indexOf(GITEE_JAR) !== -1);
check("备用按钮是 GitHub", g.indexOf("GitHub 备用") !== -1);

section("强制 GitHub 线路");
const gh = run("?mirror=github");
check("主下载地址是 GitHub", gh.indexOf(GH_JAR) !== -1);
check("确实是 release 直链", gh.indexOf("/releases/download/") !== -1);
check("备用按钮是 Gitee", gh.indexOf("Gitee 备用") !== -1);

section("旧数据兼容（没有 mirrors 字段）");
{
  const { win, document, els } = buildEnv("");
  new Function("window", DATA_JS)(win);
  const bare = JSON.parse(JSON.stringify(win.__DFC_DATA__));
  bare.releases.forEach((r) => {
    delete r.mirrors;
    (r.assets || []).forEach((a) => delete a.mirrors);
  });
  win.__DFC_DATA__ = bare;
  new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
    win, document, URLSearchParams, setTimeout, clearTimeout
  );
  const html = els.get("releaseList").innerHTML || "";
  check("不报错且仍能渲染", html.length > 2000, "len=" + html.length);
  check("回落到 GitHub 地址", html.indexOf(GH_JAR) !== -1);
  check("不会凭空出现备用按钮", html.indexOf("Gitee 备用") === -1);
}

section("搜索与筛选");
const q = run("?q=3.8");
check("按关键词过滤有效", q.indexOf("v3.8") !== -1);
const beta = run("?channel=beta");
check("空通道不崩", typeof beta === "string");

/* 「重大更新」是叠加标记，但只允许挂在正式版上。
   数据不变式在这里验一次，前端徽章顺序也验一次。 */
section("重大更新标记（只能配正式版）");
const RAW = JSON.parse(
  readFileSync(resolve(ROOT, "assets/data/releases.json"), "utf8")
);
const majors = (RAW.releases || []).filter((r) => r.major);
check("至少识别出一个重大更新版本", majors.length > 0, "n=" + majors.length);
check(
  "所有重大更新版本都是正式版",
  majors.every((r) => r.channel === "release"),
  majors.filter((r) => r.channel !== "release").map((r) => r.tag).join(",")
);
/* 原来这里断言「最新正式版一定带 major」，前两版又放宽到「带 major 或是对 major 的 hotfix」。
   两种都不对：**major 是"某个版本是重大更新"的属性，不是"最新版必须继承的徽章"。**
   一次重大更新之后必然会有若干普通迭代（v5.8.0 → v5.8.7），它们不该因此被判红。
   现在只校验数据本身没问题：最新正式版能解析出来，并且仓库里确实认得出重大更新版本。 */
const latestRel = RAW.latest && RAW.latest.release ? RAW.latest.release : null;
check(
  "最新正式版可正常解析（major 属于各自版本，不要求落在最新版）",
  !!latestRel && latestRel.channel === "release" && majors.length > 0,
  latestRel ? latestRel.tag + " / majors=" + majors.length : "no latest"
);
const majorTag = majors.length ? majors[0].tag : "";
if (majorTag) {
  const html = run("?q=" + majorTag.replace(/^v/, ""));
  check("页面渲染出「重大更新」徽章", html.indexOf("badge--major") !== -1);
  check("徽章文案是重大更新", html.indexOf(">重大更新<") !== -1);
  const iMajor = html.indexOf("badge--major");
  const iChan = html.indexOf("badge--release");
  check("徽章排在通道徽章之前", iMajor !== -1 && iChan !== -1 && iMajor < iChan);
  const filtered = run("?nature=major");
  check(
    "按重大更新筛选只剩正式版",
    filtered.indexOf("badge--major") !== -1 && filtered.indexOf("badge--beta") === -1
  );
}

/* 「不稳定」是这次新加的叠加性质，真实数据里可能一个都没有，
   所以注入一个假版本，专门验徽章顺序与筛选。 */
section("不稳定标记（任何通道都能挂）");
{
  function runPatched(search) {
    const { win, document, els } = buildEnv(search);
    new Function("window", DATA_JS)(win);
    new Function("window", LOCAL_JS)(win);
    const patched = JSON.parse(JSON.stringify(win.__DFC_DATA__));
    const sample = JSON.parse(JSON.stringify(patched.releases[0]));
    sample.tag = "v9.9-beta-unstable";
    sample.version = "9.9-beta-unstable";
    sample.channel = "beta";
    sample.hotfix = false;
    sample.major = false;
    sample.unstable = true;
    sample.name = "v9.9 不稳定测试版";
    patched.releases.unshift(sample);
    patched.counts.unstable = (patched.counts.unstable || 0) + 1;
    win.__DFC_DATA__ = patched;
    new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
      win, document, URLSearchParams, setTimeout, clearTimeout
    );
    return els.get("releaseList").innerHTML || "";
  }

  const html = runPatched("");
  check("渲染出「不稳定」徽章", html.indexOf("badge--unstable") !== -1);
  check("徽章文案是不稳定", html.indexOf(">不稳定<") !== -1);
  const iUnst = html.indexOf("badge--unstable");
  const iBeta = html.indexOf("badge--beta");
  check("不稳定徽章排在通道徽章之前", iUnst !== -1 && iBeta !== -1 && iUnst < iBeta);

  const filtered = runPatched("?nature=unstable");
  check("按不稳定筛选能命中", filtered.indexOf("v9.9-beta-unstable") !== -1);
  check("按不稳定筛选只有这一张卡", (filtered.split("<article").length - 1) === 1);
  check("不稳定 + 测试版可以叠加", filtered.indexOf("badge--beta") !== -1);
}

/* 附属 mod 之前没有 hotfix / major 字段，导致切到附属时性质筛选永远是 0。
   这里把「每个版本都带三个布尔字段」当成不变式守住。 */
section("附属 mod 的性质字段");
{
  const MODS = JSON.parse(readFileSync(resolve(ROOT, "assets/data/mods.json"), "utf8"));
  check("有收录的附属 mod", (MODS.mods || []).length > 0);
  const missing = [];
  (MODS.mods || []).forEach((m) => {
    (m.releases || []).forEach((r) => {
      if (
        typeof r.hotfix !== "boolean" ||
        typeof r.major !== "boolean" ||
        typeof r.unstable !== "boolean"
      ) {
        missing.push(m.id + "#" + r.tag);
      }
    });
  });
  check("每个附属版本都有 hotfix/major/unstable", missing.length === 0, missing.slice(0, 3).join(","));

  /* 数据里只留最新 N 个版本，某个 mod 可能刚好没有紧急修复版，
     所以「至少有一个 hotfix」不能拿线上数据当断言 —— 真正的契约是判定规则本身。
     这里直接喂 tag / 标题给分类器，避免哪天数据窗口一变测试就红。 */
  check("分类器认得 -hotfix 后缀", detectHotfix("14.1-hotfix-beta", "", "") === true);
  check("分类器认得标题里的紧急修复", detectHotfix("9.9", "9.9 紧急修复版", "") === true);
  check("普通版本不会被误判成紧急修复", detectHotfix("18.7.1", "18.7.1 常规更新", "") === false);
  check(
    "附属数据里出现 hotfix tag 就一定被标记",
    (MODS.mods || []).every((m) =>
      (m.releases || []).every((r) => !/(^|[^a-z])hot[-_]?fix([^a-z]|$)/i.test(r.tag) || r.hotfix === true)
    )
  );

  /* 每个 mod 的 latest 必须就是发布时间最晚的那一版（防排序回退） */
  const latestOk = (MODS.mods || []).every((m) => {
    const rel = (m.releases || []).filter((r) => !r.draft);
    if (!rel.length || !m.latest) return true;
    const newest = rel.reduce((a, b) =>
      new Date(b.publishedAt || 0) > new Date(a.publishedAt || 0) ? b : a
    );
    return newest.tag === m.latest.tag;
  });
  check("每个 mod 的最新版本都是发布时间最晚的那一版", latestOk);

  /* 「有 tag 没 Release」的提示只该在 tag 比最新 Release 更新时出现 */
  const pendingBad = (MODS.mods || []).filter((m) => {
    if (!m.pendingTag || !m.pendingTag.tag) return false;
    if (!m.latest || !m.latest.tag) return true;
    return compareVersion(m.pendingTag.tag, m.latest.tag) <= 0;
  });
  check(
    "pendingTag 一定比最新 Release 新",
    pendingBad.length === 0,
    pendingBad.map((m) => m.id + ":" + m.pendingTag.tag + " vs " + m.latest.tag).join(",")
  );
  check(
    "pendingTag 带仓库链接",
    (MODS.mods || []).every((m) => !m.pendingTag || /^https:\/\//.test(m.pendingTag.url || ""))
  );

  /* 回归守卫：Gitee 的 releases 接口默认「最老 → 最新」，
     不带 direction=desc 就又只拿到最早的 N 个版本（RBMK 曾因此卡在 15.3）。 */
  const syncSrc = readFileSync(resolve(ROOT, "scripts/sync-mods.mjs"), "utf8");
  check("Gitee 拉取显式要求最新在前（direction=desc）", syncSrc.includes('direction: "desc"'));
}

/* 页面上的「打开即与上游校对」：规则必须来自同一份源码，不能各写一套 */
section("实时校对的接线");
{
  const labelsSrc = readFileSync(resolve(ROOT, "scripts/release-labels.mjs"), "utf8");
  check("标签模块导出了 detectKind（浏览器端要用）", /export function detectKind/.test(labelsSrc));

  ["index.html", "downloads.html"].forEach((page) => {
    const html = readFileSync(resolve(ROOT, page), "utf8");
    const iLabels = html.indexOf("assets/js/release-labels.js");
    const iLive = html.indexOf("assets/js/live-sync.js");
    check(`${page} 引了 release-labels.js`, iLabels !== -1);
    check(`${page} 引了 live-sync.js`, iLive !== -1);
    check(`${page} 先加载规则再跑校对`, iLabels !== -1 && iLive !== -1 && iLabels < iLive);
  });

  const buildSrc = readFileSync(resolve(ROOT, "scripts/build.mjs"), "utf8");
  check("构建时生成浏览器版规则副本", buildSrc.includes("emitBrowserLabels"));

  /* 有 dist 就顺带验一下生成出来的副本确实能用（没构建就跳过） */
  const genPath = resolve(ROOT, "dist/assets/js/release-labels.js");
  if (existsSync(genPath)) {
    const gen = readFileSync(genPath, "utf8");
    check("生成文件挂了 window.__DFC_LABELS__", gen.includes("window.__DFC_LABELS__"));
    check("生成文件里没有残留 export", !/^export\s/m.test(gen));
  } else {
    console.log("  SKIP  还没构建，跳过生成副本检查");
  }
}

/* 上游只打 tag、没发 Release 时，页面上要明说，而不是让人觉得站点没同步 */
section("「有 tag 没 Release」的提示");
{
  const { win, document, els } = buildEnv("?mod=hbmzz");
  new Function("window", DATA_JS + ";" + LOCAL_JS + ";" + MODS_JS)(win);
  new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
    win,
    document,
    URLSearchParams,
    setTimeout,
    clearTimeout
  );

  const mod = ((win.__DFC_MODS__ && win.__DFC_MODS__.mods) || []).find((m) => m.id === "hbmzz");
  const pend = els.get("modPending");
  const html = (pend && pend.innerHTML) || "";

  if (mod && mod.pendingTag && mod.pendingTag.tag) {
    check("有 pendingTag 时提示条可见", pend.hidden === false);
    check("提示文案点名 tag", html.indexOf("上游已打") !== -1 && html.indexOf(mod.pendingTag.tag) !== -1);
    check("提示里有仓库链接", html.indexOf(mod.pendingTag.url) !== -1);
  } else {
    console.log("  SKIP  当前数据里没有 pendingTag");
  }

  /* 没有 pendingTag 的 mod 不应该冒出提示条 */
  const other = buildEnv("?mod=rbmk-monitor");
  new Function("window", DATA_JS + ";" + LOCAL_JS + ";" + MODS_JS)(other.win);
  new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
    other.win,
    other.document,
    URLSearchParams,
    setTimeout,
    clearTimeout
  );
  const pend2 = other.els.get("modPending");
  const mod2 = ((other.win.__DFC_MODS__ && other.win.__DFC_MODS__.mods) || []).find(
    (m) => m.id === "rbmk-monitor"
  );
  if (!mod2 || !mod2.pendingTag) {
    check("没有 pendingTag 时提示条隐藏", !pend2 || pend2.hidden !== false);
  }
}

/* 2026-12：本体改名 JDFTS-tools（原 Jiezhimod），JDFTS 变成系列名，新增同系列 JDFTS-GameFix */
section("JDFTS 系列：本体改名 + JDFTS-GameFix");
{
  function bootWithMods(search) {
    const { win, document, els } = buildEnv(search);
    new Function("window", DATA_JS + ";" + LOCAL_JS + ";" + MODS_JS)(win);
    new Function("window", "document", "URLSearchParams", "setTimeout", "clearTimeout", PAGE_JS)(
      win,
      document,
      URLSearchParams,
      setTimeout,
      clearTimeout
    );
    return { win, document, els };
  }

  const base = bootWithMods("");
  const tabs = (base.els.get("modTabs") && base.els.get("modTabs").innerHTML) || "";
  check("本体选项卡叫 JDFTS-tools（原 Jiezhimod）", tabs.indexOf("JDFTS-tools（原 Jiezhimod）") !== -1);
  check("本体选项卡仍带星标", tabs.indexOf("mod-tab--star") !== -1 && tabs.indexOf("★") !== -1);
  check("选项卡里不再有裸的 JiezhiMod", !/>JiezhiMod</.test(tabs));

  const gf = bootWithMods("?mod=jdfts-gamefix");
  const gfTabs = (gf.els.get("modTabs") && gf.els.get("modTabs").innerHTML) || "";
  const gfList = (gf.els.get("releaseList") && gf.els.get("releaseList").innerHTML) || "";
  check("GameFix 出现在选项卡", gfTabs.indexOf("JDFTS-GameFix") !== -1);
  check("系列 mod 在选项卡上标「系列」", gfTabs.indexOf(">系列<") !== -1);
  check("GameFix 渲染出了版本卡片", gfList.length > 300, "len=" + gfList.length);
  check(
    "自动线路优先走 Gitee 镜像",
    gfList.indexOf('href="https://gitee.com/jiezhi-bililbli/jdfts-game-fix/') !== -1
  );
  check("给了 GitHub 备用按钮", gfList.indexOf("GitHub 备用") !== -1);
  check(
    "发布页同时给 GitHub 和 Gitee",
    gfList.indexOf("GitHub 发布页") !== -1 && gfList.indexOf("Gitee 发布页") !== -1
  );

  const gfGh = bootWithMods("?mod=jdfts-gamefix&mirror=github");
  const gfGhList = (gfGh.els.get("releaseList") && gfGh.els.get("releaseList").innerHTML) || "";
  check(
    "强制 GitHub 时主链走 GitHub",
    gfGhList.indexOf('href="https://github.com/jiezhiyisichen/JDFTS-GameFix/releases/download/') !== -1
  );

  const MODS2 = JSON.parse(readFileSync(resolve(ROOT, "assets/data/mods.json"), "utf8"));
  const g2 = (MODS2.mods || []).find((m) => m.id === "jdfts-gamefix");
  check("GameFix 标了 JDFTS 系列", !!(g2 && g2.series === "JDFTS"));
  check("GameFix 带 gitee 备用线路配置", !!(g2 && g2.mirror && g2.mirror.platform === "gitee"));
  const mirrorAssets = ((g2 && g2.releases && g2.releases[0] && g2.releases[0].assets) || []).filter(
    (a) => a.mirrors && a.mirrors.length
  );
  check("GameFix 最新版的 jar 挂了 Gitee 镜像地址", mirrorAssets.length > 0);
  check(
    "镜像地址指向 gitee 同名 jar",
    mirrorAssets.every((a) => a.mirrors.some((m) => m.host === "gitee" && m.url.indexOf("gitee.com/jiezhi-bililbli/jdfts-game-fix/") !== -1))
  );
}

console.log("");
console.log(failures ? "RESULT: FAILED (" + failures + ")" : "RESULT: ALL GREEN");
process.exit(failures ? 1 : 0);
