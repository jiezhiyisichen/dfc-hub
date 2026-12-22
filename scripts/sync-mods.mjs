#!/usr/bin/env node
/**
 * sync-mods.mjs — 拉取「二创 Mod」的发行版，生成 assets/data/mods.json / mods.js
 *
 * 数据源写在 data/mods.json 里，每条支持：
 *   platform: "gitee" | "github"
 *   repo:     "owner/repo"
 *
 * 环境变量：
 *   GITHUB_TOKEN  可选，提高 GitHub API 额度（Actions 自动提供）
 *   GITEE_TOKEN   可选，提高 Gitee API 额度
 *   MODS_LIMIT    每个 mod 最多取多少个版本，默认 30
 *
 * 设计取舍：
 *   · 只收真实附件；Gitee 会自动挂上 "1.0.0.zip / .tar.gz" 这种源码包（URL 含 /archive/refs/），一律丢掉。
 *   · 单个 mod 拉取失败不影响其它 mod，失败信息写进数据里，页面会显示出来而不是白屏。
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectChannel,
  detectHotfix,
  detectMajor,
  detectUnstable,
  detectKind,
  stripV,
  compareVersion,
} from "./release-labels.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const CONFIG = resolve(ROOT, "data", "mods.json");
const OUT_DIR = resolve(ROOT, "assets", "data");
const OUT_JSON = resolve(OUT_DIR, "mods.json");
const OUT_JS = resolve(OUT_DIR, "mods.js");

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const GITEE_TOKEN = process.env.GITEE_TOKEN || "";
const LIMIT = Number(process.env.MODS_LIMIT || 30);

const API = {
  github: "https://api.github.com",
  gitee: "https://gitee.com/api/v5",
};

function log(msg) {
  console.log(`[mods] ${msg}`);
}

function warn(msg) {
  console.warn(`[mods][warn] ${msg}`);
}

/* ------------------------------------------------------------------ utils */

/* detectChannel 等标签判定统一放在 scripts/release-labels.mjs */

/* detectKind（附件归类）也统一放在 scripts/release-labels.mjs，
   浏览器的实时校对脚本用的是同一份规则生成出来的副本。 */

function esc(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function mdToText(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_>#~]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, 1200);
}

function mdToHtml(md) {
  const src = String(md || "").slice(0, 4000);
  if (!src.trim()) return "";
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inList = false;

  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (inList) {
        out.push("</ul>");
        inList = false;
      }
      continue;
    }
    const li = line.match(/^[-*+]\s+(.*)$/);
    if (li) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push("<li>" + inline(li[1]) + "</li>");
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    const h = line.match(/^#{1,4}\s+(.*)$/);
    if (h) {
      out.push("<h4>" + inline(h[1]) + "</h4>");
      continue;
    }
    out.push("<p>" + inline(line) + "</p>");
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

async function fetchJson(url, headers) {
  const res = await fetch(url, {
    headers: Object.assign({ "User-Agent": "dfc-hub-sync", Accept: "application/json" }, headers || {}),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  const text = await res.text();
  // Gitee 在没内容时会返回字面量 null，这里统一兜成数组
  if (!text || text === "null") return [];
  return JSON.parse(text);
}

/* --------------------------------------------------------------- fetching */

async function fetchGithub(repo) {
  const headers = GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {};
  const url = `${API.github}/repos/${repo}/releases?per_page=${LIMIT}`;
  return fetchJson(url, headers);
}

/** 仓库里最新的 tag（不一定有对应的 Release）。
 *  有的作者会先打 tag、过几天才发 Release，中间这段时间 Releases 接口里查不到，
 *  站点就会一直显示上一版 —— 所以单独看一眼 tag，好在页面上说清楚。 */
async function fetchNewestTag(platform, repo) {
  try {
    if (platform === "gitee") {
      const q = new URLSearchParams({ per_page: "30" });
      if (GITEE_TOKEN) q.set("access_token", GITEE_TOKEN);
      const list = await fetchJson(`${API.gitee}/repos/${repo}/tags?${q.toString()}`);
      if (!Array.isArray(list) || !list.length) return null;
      return list
        .map((t) => t.name)
        .filter(Boolean)
        .sort((a, b) => compareVersion(b, a))[0] || null;
    }
    const headers = GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {};
    const list = await fetchJson(`${API.github}/repos/${repo}/tags?per_page=30`, headers);
    if (!Array.isArray(list) || !list.length) return null;
    return list
      .map((t) => t.name)
      .filter(Boolean)
      .sort((a, b) => compareVersion(b, a))[0] || null;
  } catch (err) {
    warn(`tag 列表读取失败（不影响版本列表）：${err.message || err}`);
    return null;
  }
}

/** Gitee 的 releases 接口默认按「最老 → 最新」升序返回（GitHub 恰好相反），
 *  只取第一页 = 永远只拿到最早的 N 个版本，站点上的「最新」会一直停在一个月前的版本。
 *  所以这里显式要 direction=desc，并按页累加兜底（万一哪天 direction 失效，
 *  也能把所有版本收齐，最后统一按发布时间倒序切 LIMIT）。 */
async function fetchGitee(repo) {
  const per = 100;
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const q = new URLSearchParams({
      per_page: String(per),
      page: String(page),
      direction: "desc",
    });
    if (GITEE_TOKEN) q.set("access_token", GITEE_TOKEN);
    const chunk = await fetchJson(`${API.gitee}/repos/${repo}/releases?${q.toString()}`);
    if (!Array.isArray(chunk) || chunk.length === 0) break;
    all.push(...chunk);
    if (chunk.length < per || all.length >= LIMIT) break;
  }
  return all;
}

/** 仓库元信息：开源许可、官网、默认分支。
 *  拿不到就算了，绝不能因为它让整个 mod 变成 error。 */
async function fetchRepoMeta(platform, repo) {
  try {
    if (platform === "gitee") {
      const d = await fetchJson(`${API.gitee}/repos/${repo}`);
      return {
        license: (d && d.license) || "",
        homepage: (d && d.homepage) || "",
        branch: (d && d.default_branch) || "master",
      };
    }
    const headers = GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {};
    const d = await fetchJson(`${API.github}/repos/${repo}`, headers);
    return {
      license: (d && d.license && (d.license.spdx_id || d.license.name)) || "",
      homepage: (d && d.homepage) || "",
      branch: (d && d.default_branch) || "master",
    };
  } catch (err) {
    warn(`仓库信息读取失败（不影响版本列表）：${err.message || err}`);
    return {};
  }
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": "dfc-hub-sync" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/* 平台不一定填了 license 字段（Gitee 经常是 null），所以还要读 LICENSE 正文自己认。
   顺序很重要：GPL 的正文里会同时出现 "Lesser"/"Affero" 字样，长名字要先判。 */
const LICENSE_SIGNS = [
  { id: "AGPL-3.0", re: /gnu\s+affero\s+general\s+public\s+license/i },
  { id: "LGPL-3.0", re: /gnu\s+(lesser|library)\s+general\s+public\s+license[\s\S]{0,120}?version\s*3/i },
  { id: "LGPL-2.1", re: /gnu\s+(lesser|library)\s+general\s+public\s+license[\s\S]{0,120}?version\s*2\.1/i },
  { id: "GPL-3.0", re: /gnu\s+general\s+public\s+license[\s\S]{0,120}?version\s*3/i },
  { id: "GPL-2.0", re: /gnu\s+general\s+public\s+license[\s\S]{0,120}?version\s*2/i },
  { id: "MPL-2.0", re: /mozilla\s+public\s+license[\s\S]{0,40}?2\.0|mozilla\s*公共许可协议\s*2\.0/i },
  { id: "Apache-2.0", re: /apache\s+license[\s\S]{0,80}?version\s*2\.0/i },
  { id: "CC-BY-4.0", re: /creative\s+commons\s+attribution[\s\S]{0,80}?4\.0/i },
  { id: "Unlicense", re: /free\s+and\s+unencumbered\s+software\s+released\s+into\s+the\s+public\s+domain/i },
  { id: "MIT", re: /mit\s+license|permission\s+is\s+hereby\s+granted,\s*free\s+of\s+charge/i },
  { id: "BSD-3-Clause", re: /neither\s+the\s+name\s+of/i },
  { id: "BSD-2-Clause", re: /redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms/i },
];

function detectLicense(text) {
  if (!text) return "";
  const head = text.slice(0, 6000);
  for (const s of LICENSE_SIGNS) {
    if (s.re.test(head)) return s.id;
  }
  /* 认不出来又确实是自定义协议：截一行标题当名字，比写「未知」有用 */
  const firstLine = head
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#\s*]+/, "").trim())
    .find((l) => l.length > 3);
  return firstLine ? firstLine.slice(0, 40) : "";
}

/** 读仓库里的 LICENSE 正文（Gitee / GitHub 都能读 raw） */
async function fetchLicenseText(platform, repo, branch) {
  const names = ["LICENSE", "LICENSE.md", "LICENSE.txt", "LICENCE", "COPYING", "COPYING.md"];
  for (const name of names) {
    const url =
      platform === "gitee"
        ? `https://gitee.com/${repo}/raw/${branch || "master"}/${name}`
        : `https://raw.githubusercontent.com/${repo}/${branch || "master"}/${name}`;
    try {
      const text = await fetchText(url);
      if (text && text.trim().length > 40 && !/^\s*404/i.test(text)) return text;
    } catch (err) {
      /* 该文件名不存在，试下一个 */
    }
  }
  return "";
}

/* -------------------------------------------------------------- normalize */

function normalizeRelease(raw, mod, ignoreRes) {
  const tag = raw.tag_name || raw.name || "unknown";
  const platform = mod.platform;
  const htmlUrl =
    raw.html_url ||
    (platform === "gitee"
      ? `https://gitee.com/${mod.repo}/releases/tag/${encodeURIComponent(tag)}`
      : `https://github.com/${mod.repo}/releases/tag/${encodeURIComponent(tag)}`);

  const assets = (raw.assets || [])
    .map((a) => {
      const kind = detectKind(a.name, a.browser_download_url);
      return {
        name: a.name,
        kind,
        size: a.size || 0,
        /* GitHub 给 download_count，Gitee 的接口压根没有这个字段 —— 用 null 表示「不知道」，
           别和「确实 0 次」混为一谈 */
        downloads: typeof a.download_count === "number" ? a.download_count : null,
        url: a.browser_download_url,
        /* 备用线路（另一平台的同名文件），结构同本体： [{ host, url }] */
        mirrors: null,
      };
    })
    .filter((a) => a.kind !== "other" && a.url && !ignoreRes.some((re) => re.test(a.name)));

  const body = raw.body || "";
  const counted = assets.filter((a) => typeof a.downloads === "number");
  const channel = detectChannel(tag, !!raw.prerelease, raw.name);

  return {
    id: `${mod.id}#${tag}`,
    modId: mod.id,
    platform,
    repo: mod.repo,
    tag,
    version: stripV(tag),
    channel,
    /* 四个标签和本体共用 scripts/release-labels.mjs 里的同一套规则 */
    hotfix: detectHotfix(tag, raw.name, body),
    major: detectMajor(tag, raw.name, body, channel),
    unstable: detectUnstable(tag, raw.name, body),
    name: raw.name || tag,
    publishedAt: raw.published_at || raw.created_at || null,
    url: htmlUrl,
    prerelease: !!raw.prerelease,
    draft: !!raw.draft,
    assets,
    /* 该版本合计下载：平台给了数字才算，全都没给就是 null */
    downloads: counted.length ? counted.reduce((n, a) => n + a.downloads, 0) : null,
    notesText: mdToText(body),
    notesHtml: mdToHtml(body),
  };
}

/** 备用线路：同一个模组在另一个平台上也有仓库（data/mods.json 里的 mirror 字段）。
 *  按「同 tag + 同文件名」把镜像附件挂到主源附件的 mirrors 上，
 *  前端「自动线路」就会优先走 Gitee；匹配不上不影响主源。 */
async function attachMirror(entry, mirrorCfg, ignoreRes) {
  if (!mirrorCfg || !mirrorCfg.repo || !mirrorCfg.platform) return;
  const host = mirrorCfg.platform;
  if (host === entry.platform) return;

  const rawList =
    host === "gitee" ? await fetchGitee(mirrorCfg.repo) : await fetchGithub(mirrorCfg.repo);
  if (!Array.isArray(rawList)) return;

  const byTag = new Map();
  rawList.forEach((r) => {
    const tag = r.tag_name || r.name;
    if (!tag) return;
    const pageUrl =
      r.html_url ||
      (host === "gitee"
        ? `https://gitee.com/${mirrorCfg.repo}/releases/tag/${encodeURIComponent(tag)}`
        : `https://github.com/${mirrorCfg.repo}/releases/tag/${encodeURIComponent(tag)}`);
    const assets = (r.assets || [])
      .map((a) => ({
        name: a.name,
        kind: detectKind(a.name, a.browser_download_url),
        url: a.browser_download_url,
      }))
      .filter((a) => a.kind !== "other" && a.url && !ignoreRes.some((re) => re.test(a.name)));
    byTag.set(tag, { url: pageUrl, assets });
  });

  let matched = 0;
  entry.releases.forEach((rel) => {
    const m = byTag.get(rel.tag);
    if (!m) return;
    rel.mirrorUrl = m.url;
    (rel.assets || []).forEach((a) => {
      const hit = m.assets.find((x) => x.name === a.name);
      if (hit) {
        a.mirrors = [{ host, url: hit.url }];
        matched++;
      }
    });
  });

  entry.mirror = { platform: host, repo: mirrorCfg.repo, matched };
  log(`  ${entry.name}: 备用线路 ${host} ${mirrorCfg.repo}，匹配 ${matched} 个文件`);
}

/** 汇总一个 mod 的下载次数：不把 null 当 0 加 */
function sumDownloads(list) {
  const nums = list.filter((n) => typeof n === "number");
  return nums.length ? nums.reduce((a, b) => a + b, 0) : null;
}

function pickLatest(releases) {
  const list = releases.filter((r) => !r.draft).slice();
  list.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
  return list[0] || null;
}

/* ------------------------------------------------------------------- main */

async function main() {
  if (!existsSync(CONFIG)) {
    warn("缺少 data/mods.json，跳过二创 Mod 同步");
    return;
  }

  const cfg = JSON.parse(await readFile(CONFIG, "utf8"));
  const mods = (cfg.mods || []).filter((m) => m && m.enabled !== false && m.repo);

  const out = [];

  for (const mod of mods) {
    const entry = {
      id: mod.id || mod.repo.replace(/[^\w]+/g, "-"),
      name: mod.name || mod.repo,
      /* 同作者系列（JDFTS）；社区二创留空 */
      series: mod.series || "",
      platform: mod.platform || "github",
      repo: mod.repo,
      repoUrl:
        mod.repoUrl ||
        (mod.platform === "gitee" ? `https://gitee.com/${mod.repo}` : `https://github.com/${mod.repo}`),
      author: mod.author || mod.repo.split("/")[0],
      desc: mod.desc || "",
      note: mod.note || "",
      /* 参数表（页面选项卡下方那张）：这些值都能在 data/mods.json 里覆盖，
         不写就走站点默认 —— MC 1.12.2 / Forge 14.23.5.2864。 */
      requiresJiezhimod: mod.requiresJiezhimod === true,
      requires: mod.requires || "",
      hint: mod.hint || "",
      minecraft: mod.minecraft || "1.12.2",
      loader: mod.loader || "Forge 14.23.5.2864",
      license: mod.license || "",
      homepage: mod.homepage || "",
      /* 附件过滤正则也带给前端：页面上的「实时校对」要用同一套规则 */
      ignore: Array.isArray(mod.ignore) ? mod.ignore.slice() : [],
      releases: [],
      latest: null,
      downloads: null,
      /* 另一个平台的同名仓库（备用线路）信息，没有就是 null */
      mirror: null,
      /* 仓库里已经有 tag、但还没发布 Release 时填这里 */
      pendingTag: null,
      error: null,
    };

    /* data/mods.json 里可选的 ignore：正则字符串数组，命中的附件直接丢掉 */
    const ignoreRes = (Array.isArray(mod.ignore) ? mod.ignore : []).map((src) => new RegExp(src, "i"));

    try {
      const raw = entry.platform === "gitee" ? await fetchGitee(mod.repo) : await fetchGithub(mod.repo);
      if (!Array.isArray(raw)) throw new Error("返回格式不是数组");

      entry.releases = raw
        .map((r) => normalizeRelease(r, entry, ignoreRes))
        .filter((r) => r.assets.length > 0 || r.notesHtml);
      entry.releases.sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
      /* 兜底分页可能拿回全部版本，这里按时间倒序只留 LIMIT 个最新的 */
      entry.releases = entry.releases.slice(0, LIMIT);
      entry.latest = pickLatest(entry.releases);

      /* 备用线路：失败只在日志里说一声，不让整个 mod 变成 error */
      try {
        await attachMirror(entry, mod.mirror, ignoreRes);
      } catch (err) {
        warn(`${entry.name} 备用线路读取失败（不影响主源）：${err.message || err}`);
      }

      /* tag 比最新的 Release 还新 = 作者打了 tag 但还没点 Publish，
         这时候 Releases 接口里根本没有那一版，页面上给条说明比默默停在旧版好。 */
      const newestTag = await fetchNewestTag(entry.platform, entry.repo);
      if (newestTag && entry.latest && compareVersion(newestTag, entry.latest.tag) > 0) {
        entry.pendingTag = {
          tag: newestTag,
          url:
            entry.platform === "gitee"
              ? `https://gitee.com/${entry.repo}/tags`
              : `https://github.com/${entry.repo}/releases/tag/${encodeURIComponent(newestTag)}`,
        };
        log(`  ${entry.name}: 仓库已有 ${newestTag} tag，但还没有对应的 Release`);
      }

      /* 开源许可：**以仓库为准**，data/mods.json 里写的只当离线兜底。
         上游会换协议（比如 RBMK 从 GPL-3.0 换成 MPL-2.0），手写值必然过期。
         顺序：平台 license 字段 → LICENSE 正文识别 → 手写值 → 未标注。 */
      const meta = await fetchRepoMeta(entry.platform, entry.repo);
      if (!entry.homepage) entry.homepage = meta.homepage || "";

      let lic = String(meta.license || "").trim();
      if (!lic) {
        const text = await fetchLicenseText(entry.platform, entry.repo, meta.branch);
        lic = detectLicense(text);
      }
      entry.license = lic || entry.license || "未标注";
      entry.licenseSource = lic ? "repo" : entry.license === "未标注" ? "none" : "manual";

      entry.downloads = sumDownloads(entry.releases.map((r) => r.downloads));

      const assetCount = entry.releases.reduce((n, r) => n + r.assets.length, 0);
      log(
        `${entry.name} (${entry.platform} ${entry.repo}): ${entry.releases.length} 个版本 · ${assetCount} 个文件` +
          (entry.latest ? ` · 最新 ${entry.latest.tag}` : "") +
          ` · ${entry.license}`
      );
    } catch (err) {
      entry.error = err.message || String(err);
      warn(`${entry.name} 拉取失败：${entry.error}`);
    }

    out.push(entry);
  }

  const data = {
    generatedAt: new Date().toISOString(),
    count: out.length,
    mods: out,
  };

  await mkdir(OUT_DIR, { recursive: true });
  const json = JSON.stringify(data, null, 2);
  await writeFile(OUT_JSON, json + "\n", "utf8");

  const safe = json.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  await writeFile(
    OUT_JS,
    "/* AUTO-GENERATED by scripts/sync-mods.mjs — do not edit by hand. */\n" +
      `window.__DFC_MODS__ = ${safe};\n`,
    "utf8"
  );

  log(`已写入 ${OUT_JSON}`);
  log(`已写入 ${OUT_JS}`);
  log(`共 ${out.length} 个二创 mod`);
}

main().catch((err) => {
  console.error("[mods][fatal]", err);
  process.exit(1);
});
