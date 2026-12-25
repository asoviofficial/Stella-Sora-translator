// 固有名詞辞書(names-data.js)を Miraheze Stella Sora Wiki から生成する。
// 使い方: node build-names.mjs
// キャラページの TrekkerData / NPCData テンプレートにある
// jp_name / kr_name / cn_name と、英語ページ名を対応付ける。
// 用語は LanguageTable のあるページだけを対象にする(推測で訳語を作らない)。
import { writeFileSync } from "node:fs";

const API = "https://stellasora.miraheze.org/w/api.php";
const UA = "stella-sora-translator-dict/1.0 (personal Discord bot dictionary)";

// LanguageTable で日韓中英の表記が確認できる用語ページ
const TERM_PAGES = ["Stella Sora", "Tyrant", "Monolith", "Philae", "Nova", "Emor"];
// 英語名と日本語公式用語の対応が確実なものだけ手で足す
const EXTRA_EN = {
  Trekker: "巡遊者",
  Trekkers: "巡遊者",
};

async function api(params) {
  const resp = await fetch(`${API}?${new URLSearchParams({ format: "json", formatversion: "2", ...params })}`, {
    headers: { "User-Agent": UA },
  });
  if (!resp.ok) throw new Error(`API ${resp.status}`);
  return resp.json();
}

async function categoryTitles(category) {
  const titles = [];
  let cont = {};
  for (;;) {
    const data = await api({
      action: "query",
      list: "categorymembers",
      cmtitle: category,
      cmtype: "page",
      cmlimit: "500",
      ...cont,
    });
    titles.push(...data.query.categorymembers.map((m) => m.title));
    if (!data.continue) break;
    cont = data.continue;
  }
  return titles;
}

async function fetchWikitexts(titles) {
  const pages = new Map();
  for (let i = 0; i < titles.length; i += 40) {
    const batch = titles.slice(i, i + 40);
    const data = await api({
      action: "query",
      prop: "revisions",
      rvprop: "content",
      rvslots: "main",
      titles: batch.join("|"),
    });
    for (const page of data.query.pages) {
      const text = page.revisions?.[0]?.slots?.main?.content || "";
      pages.set(page.title, text);
    }
  }
  return pages;
}

function field(wikitext, name) {
  const m = wikitext.match(new RegExp(`^\\|\\s*${name}\\s*=\\s*(.+?)\\s*$`, "m"));
  return m ? m[1].trim() : "";
}

const maps = { en: {}, kr: {}, zh: {} };
const conflicts = [];
function add(lang, key, jp, variant = false) {
  key = (key || "").trim();
  jp = (jp || "").trim();
  if (!key || !jp || (lang === "en" && key === jp)) return;
  if (maps[lang][key] && maps[lang][key] !== jp) {
    conflicts.push(`${lang}: ${key} = ${maps[lang][key]} / ${jp}`);
    return;
  }
  maps[lang][key] = jp;
  // 括弧前の空白の有無が投稿で揺れるので両方登録する
  if (!variant && key.includes("(")) {
    add(lang, key.replace(/\s*\(/, " ("), jp, true);
    add(lang, key.replace(/\s*\(/, "("), jp, true);
  }
}

const trekkerTitles = await categoryTitles("Category:Trekkers");
const npcTitles = await categoryTitles("Category:NPC");
const pages = await fetchWikitexts([...trekkerTitles, ...npcTitles, ...TERM_PAGES]);

let trekkerCount = 0;
let npcWithNames = 0;
let npcSkipped = 0;
for (const title of trekkerTitles) {
  const text = pages.get(title) || "";
  const jp = field(text, "jp_name");
  if (!jp) continue;
  trekkerCount++;
  add("en", title, jp);
  add("kr", field(text, "kr_name"), jp);
  add("zh", field(text, "cn_name"), jp);
}
for (const title of npcTitles) {
  const text = pages.get(title) || "";
  const jp = field(text, "jp_name");
  if (!jp) {
    npcSkipped++;
    continue;
  }
  npcWithNames++;
  add("en", title, jp);
  add("kr", field(text, "kr_name"), jp);
  add("zh", field(text, "cn_name"), jp);
}

let termCount = 0;
for (const title of TERM_PAGES) {
  const text = pages.get(title) || "";
  const table = text.match(/\{\{LanguageTable[\s\S]*?\n\}\}/);
  if (!table) continue;
  const f = {};
  for (const m of table[0].matchAll(/\|\s*(en|ja|ko|zh-hans|zh-hant)\s*=\s*([^\n|]+)/g)) {
    f[m[1]] = m[2].trim();
  }
  if (!f.ja) continue;
  termCount++;
  add("en", f.en || title, f.ja);
  add("kr", f.ko, f.ja);
  add("zh", f["zh-hans"], f.ja);
  add("zh", f["zh-hant"], f.ja);
}
for (const [key, jp] of Object.entries(EXTRA_EN)) add("en", key, jp);

function sorted(map) {
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}
const counts = {
  en: Object.keys(maps.en).length,
  kr: Object.keys(maps.kr).length,
  zh: Object.keys(maps.zh).length,
};
const header = [
  "// 固有名詞辞書: 英語名/韓国語名/中国語名 -> 日本語名",
  "// Miraheze Stella Sora Wiki のキャラページと用語ページから build-names.mjs で生成。",
  `// 巡遊者 ${trekkerCount} 名、NPC ${npcWithNames} 名(名前データなし ${npcSkipped} 名は除外)、用語 ${termCount} 件。`,
  `// 登録数: EN ${counts.en} / KR ${counts.kr} / ZH ${counts.zh}`,
  "",
].join("\n");
const body =
  header +
  `export const NAMES_EN = ${JSON.stringify(sorted(maps.en), null, 1)};\n` +
  `export const NAMES_KR = ${JSON.stringify(sorted(maps.kr), null, 1)};\n` +
  `export const NAMES_ZH = ${JSON.stringify(sorted(maps.zh), null, 1)};\n`;
writeFileSync(new URL("./names-data.js", import.meta.url), body);
console.log(
  JSON.stringify({ trekkers: trekkerCount, npcWithNames, npcSkipped, terms: termCount, counts, conflicts })
);
