// The 1080×1080 Facebook card, as one HTML page per card, rendered to PNG with Playwright.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Clubs whose logo could not be downloaded (shown as initials), for the issue's checks. */
export const missingLogos = new Set();

// Club logos are kept in assets/logos, named for a hash of their PlayHQ URL (a new logo is a new
// URL, so a new file). PlayHQ's image host has refused some logos to the GitHub runner while
// serving them anywhere else (R9's Pacific City came out as "PC" twice), so a logo is downloaded
// only the first time it is seen, and the workflow commits it.
const LOGO_DIR = fileURLToPath(new URL("../assets/logos/", import.meta.url));
const TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";
const logoKey = (url) => createHash("sha1").update(url).digest("hex").slice(0, 16);
const asUri = (type, buf) => `data:${type};base64,${buf.toString("base64")}`;

/** Downloads a club logo into assets/logos (if it is not there already); true if it is there. */
export async function saveLogo(url) {
  const key = logoKey(url);
  for (const ext of Object.keys(TYPES)) if (existsSync(path.join(LOGO_DIR, `${key}.${ext}`))) return true;
  let why = "";
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
      const ext = Object.keys(TYPES).find((e) => TYPES[e] === type);
      if (res.ok && ext) {
        await mkdir(LOGO_DIR, { recursive: true });
        await writeFile(path.join(LOGO_DIR, `${key}.${ext}`), Buffer.from(await res.arrayBuffer()));
        return true;
      }
      why = `HTTP ${res.status} ${type}`;
    } catch (e) {
      why = e.message;
    }
    await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  console.log(`Logo download failed (${why}): ${url}`);
  return false;
}

async function dataUri(url, club) {
  if (!url.startsWith("http")) {
    return readFile(url).then((b) => asUri("image/jpeg", b), () => null);
  }
  if (await saveLogo(url)) {
    const key = logoKey(url);
    for (const [ext, type] of Object.entries(TYPES)) {
      const file = path.join(LOGO_DIR, `${key}.${ext}`);
      if (existsSync(file)) return asUri(type, await readFile(file));
    }
  }
  if (club) missingLogos.add(club);
  return null;
}

const initials = (club) =>
  club
    .replace(/\(.*?\)/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

/**
 * @param card { title: [plain, red], watermark, eyebrow, dateLine, rows, footnote }
 *   rows: { rank, big, small, names: (string | [name, score])[], club, match, logo }
 */
export async function cardHtml(card, ncuLogoPath) {
  const ncu = await dataUri(ncuLogoPath);
  const logos = new Map();
  for (const r of card.rows) if (r.logo && !r.members && !logos.has(r.logo)) logos.set(r.logo, await dataUri(r.logo, r.club));
  const highlightFirst = card.rows.length > 0 && !card.rows[0].rank.startsWith("=");
  const nameText = (n) => (Array.isArray(n) ? n[0] : n);
  const rows = card.rows
    .map((r, i) => {
      if (r.members) {
        // Everyone level with fifth, in one row: name, then club, grade and their own figures.
        const entries = r.members
          .map((m) => {
            const own = [m.big !== r.big && m.big, m.small !== r.small && (m.detail ?? m.small), m.badge && m.badge.toLowerCase()]
              .filter(Boolean)
              .join(" · ");
            return `<div class="ge"><div class="gn">${esc(m.names.map(nameText).join(" & "))}</div>
<div class="gs"><b>${esc(m.club)}</b> · ${esc(m.match.split(" v ")[0])}${own ? ` · ${esc(own)}` : ""}</div></div>`;
          })
          .join("");
        const grow = Math.max(1, r.members.length * 0.35);
        return `<div class="row group" style="flex:${grow}">
  <div class="rk">${esc(r.rank)}</div>
  <div class="rn"><div class="big">${esc(r.big)}</div>${r.small ? `<div class="sm">${esc(r.small)}</div>` : ""}
  <div class="sm">${r.members.length} level</div></div>
  <div class="gl">${entries}</div>
</div>`;
      }
      const logo = r.logo && logos.get(r.logo);
      const tag = r.badge ? ` <span class="tag">${esc(r.badge)}</span>` : "";
      const names = r.names
        .map((n, k) =>
          Array.isArray(n)
            ? `<div class="nm">${esc(n[0])} <span class="sc">${esc(n[1])}</span>${k === 0 ? tag : ""}</div>`
            : `<div class="nm">${esc(n)}${k === 0 ? tag : ""}</div>`,
        )
        .join("");
      return `<div class="row${i === 0 && highlightFirst ? " top" : ""}">
  <div class="rk">${esc(r.rank)}</div>
  <div class="rn"><div class="big">${esc(r.big)}</div>${r.small ? `<div class="sm">${esc(r.small)}</div>` : ""}</div>
  <div class="lg">${logo ? `<img src="${logo}">` : `<span>${esc(initials(r.club))}</span>`}</div>
  <div class="tx">${names}<div class="sub"><b>${esc(r.club)}</b> · ${esc(r.match)}</div></div>
</div>`;
    })
    .join("\n");

  return `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Inter:wght@500;600;700;800&display=swap" rel="stylesheet">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1080px;overflow:hidden;font-family:Inter,sans-serif;color:#fff;position:relative;
 background:radial-gradient(1200px 800px at 85% 10%,#1f3a8a 0%,#16245e 45%,#121a4a 100%)}
.bar{position:absolute;top:0;left:0;right:0;height:14px;background:#d0312d}
.wm{position:absolute;right:-30px;top:70px;font-family:'Bebas Neue';font-size:300px;line-height:.85;
 color:rgba(255,255,255,.045);writing-mode:vertical-rl;letter-spacing:4px}
.crest{position:absolute;left:64px;top:76px;width:150px;height:150px;border-radius:50%;background:#fff;
 display:flex;align-items:center;justify-content:center;overflow:hidden}
.crest img{width:132px}
.ht{position:absolute;left:224px;top:62px;white-space:nowrap}
.eb{font-size:21px;font-weight:700;letter-spacing:5px;color:#a9b4dc}
h1{font-family:'Bebas Neue';font-weight:400;font-size:102px;line-height:.95;margin-top:2px}
h1 span{color:#d0312d}
.dt{font-size:21px;font-weight:600;color:#a9b4dc;margin-top:6px}
.list{position:absolute;left:64px;right:64px;top:258px;bottom:108px;display:flex;flex-direction:column;gap:12px}
.row{flex:1;min-height:104px;border-radius:12px;background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.1);
 display:flex;align-items:center;padding:0 24px 0 30px}
.row.top{background:linear-gradient(90deg,#c22f2f,#a52a35);border-color:rgba(255,255,255,.18)}
.rk{flex:none;font-family:'Bebas Neue';font-size:50px;width:70px;color:#a9b4dc}
.top .rk{color:#fff}
.rn{flex:none;width:196px}
.big{font-family:'Bebas Neue';font-size:80px;line-height:.9}
.sm{font-size:14px;font-weight:700;letter-spacing:2.5px;text-transform:uppercase;color:#a9b4dc;margin-top:4px}
.top .sm{color:#ffd9d6}
.lg{width:90px;height:90px;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;
 overflow:hidden;flex:none;margin-right:26px;color:#16245e;font-family:'Bebas Neue';font-size:36px}
.lg img{width:78px;height:78px;object-fit:contain}
.tx{min-width:0}
.nm{font-size:28px;font-weight:800;line-height:1.18}
.sc{font-weight:600;color:#c3cbea;margin-left:4px}
.top .sc{color:#ffe1de}
.sub{font-size:19px;font-weight:600;color:#a9b4dc;margin-top:6px;line-height:1.25}
.sub b{color:#fff;font-weight:700}
.tag{display:inline-block;vertical-align:middle;margin-left:10px;padding:5px 10px 4px;border-radius:6px;
 background:#d0312d;color:#fff;font-size:14px;font-weight:800;letter-spacing:2px;text-transform:uppercase;line-height:1}
.row.top .tag{background:#fff;color:#c22f2f}
.top .sub{color:#ffe1de}
.ft{position:absolute;left:64px;right:64px;bottom:38px;display:flex;justify-content:space-between;align-items:baseline}
.ft .o{font-size:18px;font-weight:800;letter-spacing:3.5px}
.ft .s{font-size:18px;font-weight:600;color:#a9b4dc}
.group{padding:14px 24px 14px 30px;align-items:center}
.gl{--g:22px;flex:1;min-width:0;align-self:stretch;display:grid;
 column-gap:28px;row-gap:calc(var(--g)*.45);align-content:center;overflow:hidden}
.ge{min-width:0}
.gn{font-size:var(--g);font-weight:800;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gs{font-size:calc(var(--g)*.7);font-weight:600;color:#a9b4dc;line-height:1.25;margin-top:2px;
 white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gs b{color:#fff;font-weight:700}
.pair .nm{font-size:25px}
.pair .sub{font-size:17px;margin-top:4px}
</style></head><body class="${card.rows.some((r) => !r.members && r.names.length > 1) ? "pair" : ""}">
<div class="bar"></div><div class="wm">${esc(card.watermark)}</div>
<div class="crest">${ncu ? `<img src="${ncu}">` : ""}</div>
<div class="ht"><div class="eb">${esc(card.eyebrow)}</div>
<h1>${esc(card.title[0])} <span>${esc(card.title[1])}</span></h1>
<div class="dt">${esc(card.dateLine)}</div></div>
<div class="list">${rows}</div>
<div class="ft"><div class="o">NORTHERN CRICKET UNION</div><div class="s">${esc(card.footnote)}</div></div>
<script>
// Sizes each shared row's names: one, two or three columns, whichever fits the largest type.
// Returns true if even three columns at the smallest size do not fit.
window.fitGroups = () => {
  let crowded = false;
  for (const gl of document.querySelectorAll(".gl")) {
    const over = () => gl.scrollHeight > gl.clientHeight + 1 || [...gl.querySelectorAll(".gn,.gs")].some((e) => e.scrollWidth > e.clientWidth + 1);
    const set = (cols, size) => {
      gl.style.gridTemplateColumns = "repeat(" + cols + ",minmax(0,1fr))";
      gl.style.setProperty("--g", size + "px");
    };
    let best = null;
    for (const cols of [1, 2, 3]) {
      for (let size = 30; size >= 11; size--) {
        set(cols, size);
        if (!over()) {
          if (!best || size > best.size) best = { cols, size };
          break;
        }
      }
    }
    if (best) set(best.cols, best.size);
    else {
      set(3, 11);
      crowded = true;
    }
  }
  return crowded;
};
</script>
</body></html>`;
}

/** Renders each { file, html } to a PNG at `file`; returns the files whose shared row was too crowded. */
export async function renderPngs(pages) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const crowded = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1080 } });
    for (const { file, html } of pages) {
      await page.setContent(html, { waitUntil: "networkidle" });
      await page.evaluate(() => document.fonts.ready);
      if (await page.evaluate(() => window.fitGroups())) crowded.push(file);
      await page.screenshot({ path: file });
    }
  } finally {
    await browser.close();
  }
  return crowded;
}
