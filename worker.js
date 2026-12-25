// ステラソラ翻訳Bot(ポーリング方式)
//
// Gateway常時接続は使わず、定期的にチャンネルの直近メッセージを
// REST APIで確認し、未翻訳のX投稿リンクだけ翻訳して返信する。
// 巡遊者名などの固有名詞は翻訳前にプレースホルダで保護する
// (辞書は names-data.js、生成は build-names.mjs)。
//
// 必要な環境変数(Secret):
//   DISCORD_TOKEN  Botトークン
//   CHANNEL_IDS    任意。未設定か * ならBotが見える全テキストチャンネルを対象にする。
//                  絞る場合はチャンネルIDをカンマ区切り
// 任意:
//   ONLY_HANDLES   デフォルト StellaSoraEN,StellaSoraKR。* で全アカウント
//   LOOKBACK_HOURS 拾う範囲(時間)。デフォルト24
//   RUN_KEY        設定すると GET /run?key=... で手動実行できる
//   DISCORD_PUBLIC_KEY  アプリコマンド(Interactions Endpoint)用
import { NAMES_EN, NAMES_KR, NAMES_ZH } from "./names-data.js";

const STATUS_RE =
  /https?:\/\/(?:www\.|mobile\.)?(?:x|twitter|fxtwitter|fixupx|vxtwitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)(\/[a-z]{2}(?:-[a-z]{2})?)?/gi;
const KEEP_RE = /https?:\/\/\S+|#\w+|@\w+/g;

// 機械翻訳の誤訳を直す置換表。必要になったらここに足す。
const GLOSSARY = {};

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileProtect(map, wordBoundary) {
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  const body = keys.map(escapeRe).join("|");
  return new RegExp(wordBoundary ? `(?<![A-Za-z])(?:${body})(?![A-Za-z])` : body, "g");
}


const PROTECT_EN_RE = compileProtect(NAMES_EN, true);
const PROTECT_KR_RE = compileProtect(NAMES_KR, false);
const PROTECT_ZH_RE = compileProtect(NAMES_ZH, false);
export { NAMES_EN, NAMES_KR, NAMES_ZH, PROTECT_EN_RE, PROTECT_KR_RE, PROTECT_ZH_RE };

// 日時ローカライズ: 原文の日時をDiscordタイムスタンプ <t:unix:f> に変換する。
// 見る人のタイムゾーンで表示されるので、表記の読み替えミスが起きにくい。
// タイムゾーン明記があればそれを優先し、なければ原文言語のデフォルト
// (EN公式=UTC / KR公式=KST / ZH公式=UTC+8)で解釈する。
// EN公式のデフォルトは流用元の設定(UTC)。実際のEN投稿の表記と合うか要確認。
const DEFAULT_TZ_OFFSET_MIN = { en: 0, ko: 540, "zh-TW": 480, ja: 540 };
const MONTH_NAMES = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const AMPM_SRC = String.raw`AM|PM|오전|오후|上午|下午|晚上|凌晨|午前|午後`;
const WEEKDAY_SRC = String.raw`\s*(?:\([^)]{1,12}\)|（[^）]{1,12}）)?`;
const TZ_SRC = String.raw`(?:\s*[\(（]?\s*(?<tz>(?:UTC|GMT)(?:\s*[+-]\s*\d{1,2}(?::?\d{2})?)?|KST|JST)\s*[\)）]?)?`;

function dateSrc(p) {
  return String.raw`(?:(?<${p}y0>\d{4})\/(?<${p}m0>\d{1,2})\/(?<${p}d0>\d{1,2})|(?<${p}y1>\d{4})-(?<${p}m1>\d{1,2})-(?<${p}d1>\d{1,2})|(?<${p}m6>\d{1,2})\/(?<${p}d6>\d{1,2})\/(?<${p}y6>\d{4})|(?<${p}m2>\d{1,2})\/(?<${p}d2>\d{1,2})|(?<${p}y7>\d{4})年(?<${p}m7>\d{1,2})月(?<${p}d7>\d{1,2})日|(?<${p}m3>\d{1,2})月(?<${p}d3>\d{1,2})日|(?<${p}y8>\d{4})년\s*(?<${p}m8>\d{1,2})월\s*(?<${p}d8>\d{1,2})일|(?<${p}m4>\d{1,2})월\s*(?<${p}d4>\d{1,2})일|(?<${p}mon>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(?<${p}d5>\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(?<${p}y5>\d{4}))?)`;
}

function timeSrc(p) {
  return String.raw`(?:(?<${p}ap1>${AMPM_SRC})\s*)?(?:(?<${p}h1>\d{1,2}):(?<${p}min1>\d{2})|(?<${p}h2>\d{1,2})(?:時|시|點)(?:\s*(?<${p}min2>\d{1,2})\s*(?:分|분))?(?![間간])|(?<${p}h3>\d{1,2})\s*(?<${p}ap3>AM|PM))(?!\d)(?:\s*(?<${p}ap2>${AMPM_SRC}))?`;
}

function tzOffsetMinutes(label, sourceLang) {
  if (label) {
    const upper = label.toUpperCase().replace(/\s+/g, "");
    const m = upper.match(/^(?:UTC|GMT)([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (m) return (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + (+m[3] || 0));
    if (upper === "UTC" || upper === "GMT") return 0;
    if (upper === "KST" || upper === "JST") return 540;
  }
  return DEFAULT_TZ_OFFSET_MIN[sourceLang] ?? 0;
}

function parseDateGroups(g, p) {
  if (g[`${p}m0`]) return { year: +g[`${p}y0`], month: +g[`${p}m0`], day: +g[`${p}d0`] };
  if (g[`${p}m1`]) return { year: +g[`${p}y1`], month: +g[`${p}m1`], day: +g[`${p}d1`] };
  if (g[`${p}m6`]) return { year: +g[`${p}y6`], month: +g[`${p}m6`], day: +g[`${p}d6`] };
  if (g[`${p}m2`]) return { month: +g[`${p}m2`], day: +g[`${p}d2`] };
  if (g[`${p}m7`]) return { year: +g[`${p}y7`], month: +g[`${p}m7`], day: +g[`${p}d7`] };
  if (g[`${p}m3`]) return { month: +g[`${p}m3`], day: +g[`${p}d3`] };
  if (g[`${p}m8`]) return { year: +g[`${p}y8`], month: +g[`${p}m8`], day: +g[`${p}d8`] };
  if (g[`${p}m4`]) return { month: +g[`${p}m4`], day: +g[`${p}d4`] };
  if (g[`${p}mon`]) {
    return {
      year: g[`${p}y5`] ? +g[`${p}y5`] : undefined,
      month: MONTH_NAMES[g[`${p}mon`].toLowerCase()],
      day: +g[`${p}d5`],
    };
  }
  return null;
}

function parseTimeGroups(g, p) {
  const hour = g[`${p}h1`] ?? g[`${p}h2`] ?? g[`${p}h3`];
  if (hour === undefined) return null;
  return {
    hour: +hour,
    minute: +(g[`${p}min1`] ?? g[`${p}min2`] ?? 0),
    ampm: g[`${p}ap1`] || g[`${p}ap2`] || g[`${p}ap3`] || null,
  };
}

// 年が無い日時は、現在に最も近い年で解釈する(12月のお知らせの1月期限は翌年)。
function toUnix(date, time, offsetMin, now) {
  const { month, day } = date;
  let hour = time.hour;
  if (month < 1 || month > 12 || day < 1 || day > 31 || time.minute > 59) return null;
  if (time.ampm) {
    if (hour > 12) return null;
    const pm = /^(PM|오후|下午|晚上|午後)$/i.test(time.ampm);
    if (pm && hour !== 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
  } else if (hour > 24 || (hour === 24 && time.minute !== 0)) {
    return null;
  }
  const years = date.year
    ? [date.year]
    : [now.getUTCFullYear() - 1, now.getUTCFullYear(), now.getUTCFullYear() + 1];
  let best = null;
  for (const year of years) {
    const ms = Date.UTC(year, month - 1, day, hour, time.minute) - offsetMin * 60000;
    const check = new Date(ms + offsetMin * 60000);
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) continue;
    const unix = Math.floor(ms / 1000);
    if (date.year) return unix;
    if (best === null || Math.abs(ms - now.getTime()) < Math.abs(best * 1000 - now.getTime())) {
      best = unix;
    }
  }
  return best;
}

function replaceDatetimes(text, sourceLang, wrap, now = new Date()) {
  const sep = String.raw`(?:\s+at)?[\s,]*`;
  // 同日内の時間範囲: 12/15 (Tue) 6:00 AM – 9:00 AM (UTC)
  const rangeRe = new RegExp(
    String.raw`(?<![\d/])${dateSrc("a")}${WEEKDAY_SRC}${sep}${timeSrc("a")}\s*(?:[-–—~〜～]|\bto\b)\s*${timeSrc("b")}${TZ_SRC}`,
    "gi"
  );
  text = text.replace(rangeRe, (match, ...args) => {
    const g = args[args.length - 1];
    const date = parseDateGroups(g, "a");
    const offset = tzOffsetMinutes(g.tz, sourceLang);
    const start = toUnix(date, parseTimeGroups(g, "a"), offset, now);
    let end = toUnix(date, parseTimeGroups(g, "b"), offset, now);
    if (start === null || end === null) return match;
    if (end < start) end += 86400; // 日跨ぎの範囲
    return wrap(`<t:${start}:f> – <t:${end}:f>`);
  });
  const singleRe = new RegExp(
    String.raw`(?<![\d/])${dateSrc("a")}${WEEKDAY_SRC}${sep}${timeSrc("a")}${TZ_SRC}`,
    "gi"
  );
  text = text.replace(singleRe, (match, ...args) => {
    const g = args[args.length - 1];
    const unix = toUnix(
      parseDateGroups(g, "a"),
      parseTimeGroups(g, "a"),
      tzOffsetMinutes(g.tz, sourceLang),
      now
    );
    return unix === null ? match : wrap(`<t:${unix}:f>`);
  });
  return text;
}

export function localizeDatetimes(text, sourceLang = "en", now = new Date()) {
  return replaceDatetimes(text, sourceLang, (markup) => markup, now);
}

export function protectText(text, map, pattern, sourceLang = "en") {
  const restore = new Map();
  const stash = (value) => {
    const key = `XNAME${restore.size}X`;
    restore.set(key, value);
    return key;
  };
  text = text.replace(KEEP_RE, (m) => stash(m));
  // 日時は翻訳前にプレースホルダ化し、翻訳後に <t:...> として戻す
  text = replaceDatetimes(text, sourceLang, (markup) => stash(markup));
  pattern.lastIndex = 0;
  text = text.replace(pattern, (m) => stash(map[m]));
  return [text, restore];
}

export function restoreText(text, restore, sourceLang = null) {
  for (const [key, value] of restore) {
    if (value.startsWith("#") || value.startsWith("http")) {
      text = text.split(key).join(value);
    } else {
      text = text.replace(new RegExp(`\\s*${key}\\s*`, "g"), value);
    }
  }
  for (const [wrong, right] of Object.entries(GLOSSARY).sort(
    (a, b) => b[0].length - a[0].length
  )) {
    text = text.split(wrong).join(right);
  }
  // 翻訳済みテキストに残った日時(フォールバック翻訳など)もローカライズする
  if (sourceLang) text = replaceDatetimes(text, sourceLang, (markup) => markup);
  return text.trim();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function translateProtected(text, sourceLang = "en", map = NAMES_EN, pattern = PROTECT_EN_RE) {
  if (!text.trim()) return "";
  const [protectedText, restore] = protectText(text, map, pattern, sourceLang);
  // 非公式エンドポイントは共有IP(Netlify/GitHub Actions)から429を返しやすい。
  // clientを変えながら少し待って再試行する。全部ダメならnull。
  const clients = ["gtx", "dict-chrome-ex", "te_lib"];
  for (let attempt = 0; attempt < clients.length; attempt++) {
    if (attempt > 0) await sleep(attempt === 1 ? 500 : 1200);
    const url =
      "https://translate.googleapis.com/translate_a/single?" +
      new URLSearchParams({ client: clients[attempt], sl: sourceLang, tl: "ja", dt: "t", q: protectedText });
    let resp;
    try {
      resp = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    } catch {
      continue;
    }
    if (!resp.ok) continue;
    const data = await resp.json().catch(() => null);
    if (!data || !Array.isArray(data[0])) continue;
    const translated = data[0].map((seg) => (seg && seg[0]) || "").join("");
    if (translated.trim()) return restoreText(translated, restore, sourceLang);
  }
  return null;
}

export function extractMedia(status) {
  const media = status.media || (status.quote && status.quote.media) || {};
  const all =
    media.all && media.all.length
      ? media.all
      : [...(media.photos || []), ...(media.videos || [])];
  const images = [];
  const videos = [];
  for (const item of all) {
    if (!item || !item.url) continue;
    if (item.type === "photo") {
      images.push(item.url);
    } else if (item.type === "video" || item.type === "animated_gif") {
      videos.push({
        url: item.url,
        thumbnail: item.thumbnail_url || item.poster_url || item.preview_url || "",
      });
    }
  }
  return { images: images.slice(0, 4), videos };
}

async function fetchTweetTranslationFx(statusId) {
  const resp = await fetch(`https://api.fxtwitter.com/2/status/${statusId}?lang=ja`, {
    headers: { "User-Agent": "stella-sora-translator/1.0" },
  });
  if (!resp.ok) return null;
  const data = await resp.json().catch(() => null);
  const status = data && data.status;
  if (!status || status.lang === "ja") return null;
  const original = (status.text || "").trim();
  const [lang, map, pattern] =
    status.lang === "ko" || /[\uac00-\ud7a3]/.test(original)
      ? ["ko", NAMES_KR, PROTECT_KR_RE]
      : status.lang && status.lang.startsWith("zh")
        ? ["zh-TW", NAMES_ZH, PROTECT_ZH_RE]
        : ["en", NAMES_EN, PROTECT_EN_RE];
  let translation = await translateProtected(original, lang, map, pattern);
  if (!translation) {
    translation = restoreText(((status.translation || {}).text || "").trim(), new Map(), lang);
  }
  if (!translation || translation === original) return null;
  const quote = status.quote || {};
  let quoteTranslation = (await translateProtected((quote.text || "").trim(), lang, map, pattern)) || "";
  if (!quoteTranslation) {
    quoteTranslation = restoreText(((quote.translation || {}).text || "").trim(), new Map(), lang);
  }
  const handle = (status.author || {}).screen_name || "";
  return {
    id: String(statusId),
    handle,
    text: translation,
    quoteText: quoteTranslation,
    // urlが空だと重複防止の目印が無くなるので、必ず組み立てて入れる
    url: status.url || `https://x.com/${handle}/status/${statusId}`,
    media: extractMedia(status),
  };
}

// 公式oEmbed(publish.x.com)から本文だけを取り出す予備ルート。
// FxEmbedが落ちてもテキスト翻訳は続けられる。メディア・引用・投票は取れない。
export function parseOEmbed(data) {
  const html = (data && data.html) || "";
  const m =
    html.match(/<p\b[^>]*\blang="([^"]+)"[^>]*>([\s\S]*?)<\/p>/i) ||
    html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
  if (!m) return null;
  const lang = m.length === 3 ? m[1].toLowerCase() : "";
  const inner = m.length === 3 ? m[2] : m[1];
  const text = inner
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\bpic\.twitter\.com\/\S+/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
  if (!text) return null;
  const authorUrl = ((data && data.author_url) || "").replace(/\/+$/, "");
  const handle = authorUrl ? authorUrl.split("/").pop() : "";
  return { text, lang, handle, url: (data && data.url) || "" };
}

async function fetchTweetTranslationOEmbed(statusId, handleHint = "") {
  const target = `https://x.com/${handleHint || "i"}/status/${statusId}`;
  const resp = await fetch(
    `https://publish.x.com/oembed?omit_script=true&url=${encodeURIComponent(target)}`,
    { headers: { "User-Agent": "stella-sora-translator/1.0" } }
  );
  if (!resp.ok) return null;
  const parsed = parseOEmbed(await resp.json().catch(() => null));
  if (!parsed || parsed.lang === "ja") return null;
  const original = parsed.text;
  // URL・ハッシュタグ・メンションだけの投稿は訳すものがない
  if (!original.replace(KEEP_RE, "").replace(/[\s\p{P}\p{S}]/gu, "")) return null;
  const [lang, map, pattern] =
    parsed.lang === "ko" || /[\uac00-\ud7a3]/.test(original)
      ? ["ko", NAMES_KR, PROTECT_KR_RE]
      : parsed.lang.startsWith("zh")
        ? ["zh-TW", NAMES_ZH, PROTECT_ZH_RE]
        : ["en", NAMES_EN, PROTECT_EN_RE];
  const translation = await translateProtected(original, lang, map, pattern);
  if (!translation || translation === original) return null;
  const handle = parsed.handle || handleHint || "";
  return {
    id: String(statusId),
    handle,
    text: translation,
    quoteText: "",
    url: parsed.url || `https://x.com/${handle}/status/${statusId}`,
    media: { images: [], videos: [] },
  };
}

async function fetchTweetTranslation(statusId, handleHint = "") {
  // 通常はFxEmbed(メディア・引用・翻訳付き)。落ちたら公式oEmbedで本文だけでも訳す
  try {
    const result = await fetchTweetTranslationFx(statusId);
    if (result) return result;
  } catch {
    // 予備ルートへ
  }
  try {
    return await fetchTweetTranslationOEmbed(statusId, handleHint);
  } catch {
    return null;
  }
}

const DISCORD_API = "https://discord.com/api/v10";
let botUserId = null;

async function discordFetch(env, path, options = {}) {
  const isForm = typeof FormData !== "undefined" && options.body instanceof FormData;
  return fetch(`${DISCORD_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bot ${env.DISCORD_TOKEN}`,
      "User-Agent": "DiscordBot (stella-sora-translator, 1.0)",
      ...(isForm ? {} : { "Content-Type": "application/json" }),
      ...(options.headers || {}),
    },
  });
}

export function extractYouTubeUrls(text) {
  const urls =
    text.match(
      /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s)]+|shorts\/[\w-]+|live\/[\w-]+)|youtu\.be\/[\w-]+)(?:\?[^\s)]*)?/g
    ) || [];
  return [...new Set(urls.map((url) => url.replace(/[.,!?]+$/, "")))].slice(0, 2);
}

async function postReply(env, channelId, messageId, embed, attachment = null, content = "") {
  const payload = {
    ...(content ? { content } : {}),
    embeds: Array.isArray(embed) ? embed : [embed],
    message_reference: { message_id: messageId },
    allowed_mentions: { parse: [] },
  };
  let body;
  if (attachment) {
    body = new FormData();
    body.append(
      "payload_json",
      JSON.stringify({ ...payload, attachments: [{ id: 0, filename: attachment.filename }] })
    );
    body.append("files[0]", attachment.blob, attachment.filename);
  } else {
    body = JSON.stringify(payload);
  }
  const resp = await discordFetch(env, `/channels/${channelId}/messages`, {
    method: "POST",
    body,
  });
  return resp.ok;
}

async function fetchVideoAttachment(video) {
  // 動画を添付ファイルとして送ると、サムネイルを押してその場で再生できる。
  // Discordの添付上限(無課金サーバーで25MB)を超える場合はリンク表示にフォールバック。
  try {
    const resp = await fetch(video.url, {
      headers: { "User-Agent": "stella-sora-translator/1.0" },
    });
    if (!resp.ok) return null;
    const length = Number(resp.headers.get("content-length") || 0);
    if (length > 24 * 1024 * 1024) return null;
    const blob = await resp.blob();
    if (!blob.size || blob.size > 24 * 1024 * 1024) return null;
    return { blob, filename: "video.mp4" };
  } catch {
    return null;
  }
}

async function discoverChannelIds(env) {
  // Botが参加している全サーバーのテキスト/アナウンスチャンネルを列挙する。
  // 見えないチャンネルはメッセージ取得で403になってスキップされる。
  const guildsResp = await discordFetch(env, "/users/@me/guilds");
  if (!guildsResp.ok) return [];
  const guilds = await guildsResp.json().catch(() => []);
  const ids = [];
  for (const guild of guilds) {
    const resp = await discordFetch(env, `/guilds/${guild.id}/channels`);
    if (!resp.ok) continue;
    const channels = await resp.json().catch(() => []);
    for (const ch of channels) {
      if (ch.type === 0 || ch.type === 5) ids.push(ch.id);
    }
    const threadsResp = await discordFetch(env, `/guilds/${guild.id}/threads/active`);
    if (threadsResp.ok) {
      const threads = await threadsResp.json().catch(() => ({}));
      for (const th of threads.threads || []) ids.push(th.id);
    }
  }
  return ids.slice(0, 100);
}

// 翻訳済みの目印を集める。自動返信もアプリコマンドの応答も、BotのEmbedに
// 元投稿URLとフッターのIDが入るので、どちらで翻訳しても二重投稿にならない。
export function collectDoneIds(messages, botId) {
  const ids = new Set();
  const messageIds = new Set();
  for (const m of messages || []) {
    if (!m.author || m.author.id !== botId) continue;
    if (m.message_reference && m.message_reference.message_id) {
      messageIds.add(m.message_reference.message_id);
    }
    for (const embed of m.embeds || []) {
      const footer = (embed.footer && embed.footer.text) || "";
      const fm = footer.match(/ステラソラ翻訳\s*·\s*(\d+)/);
      if (fm) ids.add(fm[1]);
      if (embed.url) {
        for (const mm of embed.url.matchAll(STATUS_RE)) ids.add(mm[2]);
        // URL中の数字列も目印にする(投稿IDは長い数字列)
        for (const n of embed.url.match(/\d{6,}/g) || []) ids.add(n);
      }
    }
  }
  return { ids, messageIds };
}

export async function buildTweetMessage(result) {
  let description = result.text.slice(0, 4000);
  if (result.quoteText) description += `\n\n> ${result.quoteText.slice(0, 500)}`;
  const media = result.media || { images: [], videos: [] };
  const attachment = media.videos[0] ? await fetchVideoAttachment(media.videos[0]) : null;
  if (!attachment) {
    for (const video of media.videos) {
      description += `\n\n🎬 [動画を見る](${video.url})`;
    }
  }
  const mainImage =
    media.images[0] || (!attachment && media.videos[0] && media.videos[0].thumbnail) || "";
  const embeds = [
    {
      title: `🇯🇵 @${result.handle} の日本語訳`,
      description: description.slice(0, 4096),
      url: result.url || undefined,
      color: 0x1d9bf0,
      ...(result.id ? { footer: { text: `ステラソラ翻訳 · ${result.id}` } } : {}),
      ...(mainImage ? { image: { url: mainImage } } : {}),
    },
    ...media.images.slice(1).map((url) => ({
      url: result.url || undefined,
      image: { url },
    })),
  ];
  // YouTubeリンクは本文に生URLで入れるとDiscordが再生可能な埋め込みに展開する。
  const content = extractYouTubeUrls(`${result.text}\n${result.quoteText || ""}`).join("\n");
  return { embeds, attachment, content };
}

export async function translateTextToMessage(text) {
  const tweet = [...text.matchAll(STATUS_RE)].filter((m) => !m[3])[0];
  if (tweet) {
    const result = await fetchTweetTranslation(tweet[2], tweet[1]);
    if (result) return buildTweetMessage(result);
    return {
      content: "投稿は見つけたけど翻訳できなかったよ（日本語の投稿か、取得に失敗したかも）",
      attachment: null,
      embeds: [],
    };
  }
  return null;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytes;
}

async function verifyDiscordSignature(request, bodyText, publicKeyHex) {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  if (!signature || !timestamp || !publicKeyHex) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signature),
      new TextEncoder().encode(timestamp + bodyText)
    );
  } catch {
    return false;
  }
}

// アプリコマンド(スラッシュ/メッセージ右クリック)用。Interactions Endpointとして使う。
// 必要な環境変数: DISCORD_PUBLIC_KEY(Developer PortalのGeneral Information)
export async function handleInteraction(request, env, ctx) {
  const bodyText = await request.text();
  if (!(await verifyDiscordSignature(request, bodyText, env.DISCORD_PUBLIC_KEY))) {
    return new Response("invalid signature", { status: 401 });
  }
  const interaction = JSON.parse(bodyText);
  if (interaction.type === 1) return Response.json({ type: 1 }); // PING
  if (interaction.type !== 2 && interaction.type !== 3) {
    return Response.json({ type: 4, data: { content: "未対応のコマンドです" } });
  }
  const data = interaction.data || {};
  let text = "";
  if (data.resolved && data.resolved.messages) {
    const messages = Object.values(data.resolved.messages);
    if (messages[0]) {
      // 本文が空でEmbedにだけリンクがある投稿(Webhook等)も拾う
      const embedUrls = (messages[0].embeds || []).map((e) => e.url || "").join("\n");
      text = `${messages[0].content || ""}\n${embedUrls}`;
    }
  }
  if (!text && data.options) {
    const option = data.options.find((o) => o.name === "url");
    if (option) text = String(option.value || "");
  }
  const followUp = (async () => {
    let built = null;
    try {
      built = text.trim() ? await translateTextToMessage(text) : null;
    } catch {
      built = {
        content: "翻訳の途中でエラーが起きたよ。少し待ってからもう一度試してね",
        attachment: null,
        embeds: [],
      };
    }
    const payload = built
      ? {
          ...(built.content ? { content: built.content } : {}),
          embeds: built.embeds,
          allowed_mentions: { parse: [] },
        }
      : { content: "翻訳できるEN/KR公式投稿のリンクが見つからなかったよ" };
    const url = `${DISCORD_API}/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
    if (built && built.attachment) {
      const form = new FormData();
      form.append(
        "payload_json",
        JSON.stringify({
          ...payload,
          attachments: [{ id: 0, filename: built.attachment.filename }],
        })
      );
      form.append("files[0]", built.attachment.blob, built.attachment.filename);
      await fetch(url, { method: "PATCH", body: form });
    } else {
      await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(followUp);
  else followUp.catch(() => {});
  return Response.json({ type: 5 }); // deferred: 「考え中…」を即表示
}

export async function runOnce(env) {
  if (!env.DISCORD_TOKEN) {
    return { error: "DISCORD_TOKEN が未設定" };
  }
  if (!botUserId) {
    const me = await discordFetch(env, "/users/@me");
    if (!me.ok) return { error: `Discord認証失敗: ${me.status}` };
    botUserId = (await me.json()).id;
  }
  const rawChannelIds = (env.CHANNEL_IDS || "").trim();
  const channelIds =
    rawChannelIds === "" || rawChannelIds === "*"
      ? await discoverChannelIds(env)
      : rawChannelIds.split(",").map((s) => s.trim()).filter(Boolean);
  if (channelIds.length === 0) {
    return { error: "監視できるチャンネルが見つからない(Botをサーバーに招待したか確認)" };
  }
  const onlyHandlesRaw = (env.ONLY_HANDLES || "StellaSoraEN,StellaSoraKR").trim();
  const onlyHandles =
    onlyHandlesRaw === "*"
      ? null
      : new Set(onlyHandlesRaw.split(",").map((s) => s.trim().toLowerCase().replace(/^@/, "")));
  const lookbackMs = (parseFloat(env.LOOKBACK_HOURS || "24") || 24) * 3600 * 1000;
  const cutoff = Date.now() - lookbackMs;
  let handled = 0;

  for (const channelId of channelIds) {
    const resp = await discordFetch(env, `/channels/${channelId}/messages?limit=100`);
    if (!resp.ok) continue;
    const messages = await resp.json().catch(() => []);
    const { ids: doneIds, messageIds: doneMessageIds } = collectDoneIds(messages, botUserId);
    for (const message of [...messages].reverse()) {
      if (handled >= 5) return { handled };
      if (!message.author || message.author.bot || !message.content) continue;
      if (new Date(message.timestamp).getTime() < cutoff) continue;

      const tweetLinks = [...message.content.matchAll(STATUS_RE)]
        .filter((m) => !m[3]) // /ja 付きは翻訳済み
        .filter((m) => !onlyHandles || onlyHandles.has(m[1].toLowerCase()))
        .slice(0, 3);
      const ids = new Set(tweetLinks.map((m) => m[2]));
      if (ids.size === 0 || [...ids].some((id) => doneIds.has(id))) continue;
      if (doneMessageIds.has(message.id)) continue;

      // 投稿直前に再確認する。取得後にアプリコマンドや別の実行が
      // 先に翻訳していたら、二重投稿せずに済む
      const recheck = await discordFetch(env, `/channels/${channelId}/messages?limit=30`);
      if (recheck.ok) {
        const latest = collectDoneIds(await recheck.json().catch(() => []), botUserId);
        for (const id of latest.ids) doneIds.add(id);
        for (const id of latest.messageIds) doneMessageIds.add(id);
        if ([...ids].some((id) => doneIds.has(id)) || doneMessageIds.has(message.id)) continue;
      }

      let replied = false;
      for (const [, handle, statusId] of tweetLinks) {
        const result = await fetchTweetTranslation(statusId, handle);
        if (!result) continue;
        if (onlyHandles && !onlyHandles.has(result.handle.toLowerCase())) continue;
        const built = await buildTweetMessage(result);
        replied =
          (await postReply(
            env,
            channelId,
            message.id,
            built.embeds,
            built.attachment,
            built.content
          )) || replied;
      }
      if (replied) {
        handled += 1;
        // 同じ実行の中で同じリンクがもう一度出てきても再翻訳しない
        for (const id of ids) doneIds.add(id);
        doneMessageIds.add(message.id);
      }
    }
  }
  return { handled };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runOnce(env));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/interactions") && request.method === "POST") {
      return handleInteraction(request, env, ctx);
    }
    if (url.pathname === "/run" && env.RUN_KEY && url.searchParams.get("key") === env.RUN_KEY) {
      const result = await runOnce(env);
      return Response.json(result);
    }
    return new Response("stella-sora-translator: cronで動作中", { status: 200 });
  },
};
