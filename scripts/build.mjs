#!/usr/bin/env node
/**
 * President Site Build Script
 *
 * Fetches all posts from drthomasforpresident.com via WP REST API,
 * generates static HTML article pages + listing page + front page updates.
 * Output goes to dist/ ready for FTP deployment alongside WordPress.
 *
 * SAFETY: READ-ONLY from WordPress (GET requests only)
 */

import { writeFileSync, mkdirSync, copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, extname } from 'path';

const WP_BASE = 'https://drthomasforpresident.com/wp-json/wp/v2';
const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const ARTICLES_DIR = join(DIST, 'articles');
const PAGES_DIR = join(DIST, 'pages');
const ASSETS_DIR = join(DIST, 'assets');
const SITE_DIR = join(ROOT, 'site');        // static source pages
const SITE_ASSETS = join(ROOT, 'site-assets'); // images, logo, etc.
const GA_ID = 'G-KYBSTN5W3F';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- WP API helpers ---

async function fetchWithRetry(url, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      if (res.status === 400 || res.status === 404) return null;
      console.log(`  HTTP ${res.status}, retry ${i + 1}/${retries}`);
    } catch (err) {
      console.log(`  Network error, retry ${i + 1}/${retries}`);
    }
    await sleep(2000 * (i + 1));
  }
  return null;
}

async function fetchAllPosts() {
  const items = [];
  let page = 1;
  while (true) {
    const url = `${WP_BASE}/posts?per_page=100&page=${page}&_embed`;
    console.log(`  Fetching page ${page}...`);
    const res = await fetchWithRetry(url);
    if (!res) break;
    const data = await res.json();
    if (!data.length) break;
    items.push(...data);
    const totalPages = parseInt(res.headers.get('x-wp-totalpages') || '1');
    console.log(`  Got ${data.length} posts (page ${page}/${totalPages})`);
    if (page >= totalPages) break;
    page++;
    await sleep(300);
  }
  return items;
}

async function fetchCategories() {
  const cats = [];
  let page = 1;
  while (true) {
    const url = `${WP_BASE}/categories?per_page=100&page=${page}`;
    const res = await fetchWithRetry(url);
    if (!res) break;
    const data = await res.json();
    if (!data.length) break;
    cats.push(...data);
    const totalPages = parseInt(res.headers.get('x-wp-totalpages') || '1');
    if (page >= totalPages) break;
    page++;
    await sleep(300);
  }
  const map = {};
  for (const c of cats) map[c.id] = c;
  return map;
}

// --- HTML helpers ---

function decodeEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#8217;/g, "'").replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '\u201c').replace(/&#8221;/g, '\u201d')
    .replace(/&#8211;/g, '\u2013').replace(/&#8212;/g, '\u2014')
    .replace(/&#8230;/g, '\u2026')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ');
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function stripHtml(html) {
  return html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function shortDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short' });
}

// Map WP categories to our 10 topic buckets
const TOPIC_MAP = {
  'faith': 'faith-theology', 'theology': 'faith-theology', 'biblical_studies': 'faith-theology', 'biblical-studies': 'faith-theology', 'bible': 'faith-theology', 'christianity': 'faith-theology', 'religion': 'faith-theology',
  'constitution': 'constitution-founders', 'founders': 'constitution-founders', 'founding-fathers': 'constitution-founders', 'constitutional-law': 'constitution-founders',
  'politics': 'politics-elections', 'elections': 'politics-elections', 'campaign': 'politics-elections', 'government': 'politics-elections', 'drthomasforpresident': 'politics-elections',
  'economy': 'economy-money', 'economics': 'economy-money', 'money': 'economy-money', 'finance': 'economy-money', 'trade': 'economy-money',
  'life': 'life-family-morality', 'family': 'life-family-morality', 'morality': 'life-family-morality', 'abortion': 'life-family-morality', 'marriage': 'life-family-morality', 'ethics': 'life-family-morality',
  'defense': 'defense-foreign-policy', 'military': 'defense-foreign-policy', 'foreign-policy': 'defense-foreign-policy', 'war': 'defense-foreign-policy', 'iran': 'defense-foreign-policy', 'china': 'defense-foreign-policy',
  'justice': 'justice-crime-corruption', 'crime': 'justice-crime-corruption', 'corruption': 'justice-crime-corruption', 'law': 'justice-crime-corruption',
  'ai': 'ai-technology', 'technology': 'ai-technology', 'artificial-intelligence': 'ai-technology', 'superintelligence': 'ai-technology',
  'science': 'science-health-energy', 'health': 'science-health-energy', 'energy': 'science-health-energy', 'physics': 'science-health-energy', 'medicine': 'science-health-energy', 'nuclear': 'science-health-energy',
  'culture': 'culture-wisdom', 'wisdom': 'culture-wisdom', 'philosophy': 'culture-wisdom', 'psychology': 'culture-wisdom', 'education': 'culture-wisdom', 'history': 'culture-wisdom',
};

const TOPIC_LABELS = {
  'faith-theology': 'Faith & Theology',
  'constitution-founders': 'Constitution & Founders',
  'politics-elections': 'Politics & Elections',
  'economy-money': 'Economy & Money',
  'life-family-morality': 'Life, Family & Morality',
  'defense-foreign-policy': 'Defense & Foreign Policy',
  'justice-crime-corruption': 'Justice, Crime & Corruption',
  'ai-technology': 'AI & Technology',
  'science-health-energy': 'Science, Health & Energy',
  'culture-wisdom': 'Culture & Wisdom',
};

function categoriesToTopic(catNames) {
  for (const name of catNames) {
    const slug = name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
    if (TOPIC_MAP[slug]) return TOPIC_MAP[slug];
    // Try partial match
    for (const [key, val] of Object.entries(TOPIC_MAP)) {
      if (slug.includes(key)) return val;
    }
  }
  return 'culture-wisdom'; // default
}

function overviewShortTitle(fullTitle) {
  // "261204 - Life, Marriage, and Family - Overview 22" → "Life, Marriage, and Family"
  let t = fullTitle.replace(/^\d{6}\s*[-–—]\s*/, '');   // strip date prefix
  t = t.replace(/\s*[-–—]\s*Overview\s*\d+\s*$/i, ''); // strip "- Overview N"
  return t.trim() || fullTitle;
}

function getExcerpt(post, maxLen = 200) {
  let text = '';
  if (post.excerpt?.rendered) {
    text = stripHtml(decodeEntities(post.excerpt.rendered));
  }
  if (!text && post.content?.rendered) {
    text = stripHtml(decodeEntities(post.content.rendered));
  }
  if (text.length > maxLen) {
    text = text.substring(0, maxLen).replace(/\s+\S*$/, '') + '\u2026';
  }
  return text;
}

// --- Shared HTML components ---

const GA_SNIPPET = `<script src="//www.googletagmanager.com/gtag/js?id=${GA_ID}" async></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${GA_ID}');</script>`;

const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=Public+Sans:wght@400;500;600;700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&display=swap" rel="stylesheet">`;

const CSS_VARS = `:root{--bg:#f9f6ef;--bg-card:#fdfbf8;--bg-white:#fff;--ink:#101a2d;--ink-deep:#051027;--ink-fg:#f3ede3;--muted-fg:#4c5566;--muted-bg:#eee8de;--primary:#152950;--primary-fg:#f9f6ef;--accent:#b51d26;--accent-fg:#fbf9f6;--gold:#daa750;--gold-fg:#101a2d;--secondary:#f1eadc;--secondary-fg:#11203e;--border:#dad3c5;--border-light:#eee8de;--card-shadow:0 1px 2px rgba(5,16,39,.08),0 8px 24px -12px rgba(5,16,39,.25);--radius:6px;--max-w:1152px}`;

const BASE_CSS = `${CSS_VARS}
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}html{scroll-behavior:smooth}body{font-family:'Public Sans',system-ui,sans-serif;color:var(--ink);background:var(--bg);line-height:1.6;-webkit-font-smoothing:antialiased;font-size:16px}h1,h2,h3,h4{font-family:'Fraunces',Georgia,serif;font-weight:700;line-height:1.1;color:var(--primary)}img{max-width:100%;height:auto;display:block}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}.wrap{max-width:var(--max-w);margin:0 auto;padding:0 24px}.eyebrow{font-family:'Public Sans',sans-serif;font-size:.75rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase}.serif{font-family:'Source Serif 4',Georgia,serif}.stripe-rule{height:4px;background:linear-gradient(90deg,var(--accent) 0 33.3%,var(--bg) 33.3% 66.6%,var(--primary) 66.6% 100%)}.btn{display:inline-flex;align-items:center;gap:6px;font-family:'Public Sans',sans-serif;font-weight:600;font-size:.9rem;padding:12px 24px;border-radius:var(--radius);cursor:pointer;transition:all .15s;border:none;text-decoration:none!important}.btn-accent{background:var(--accent);color:var(--accent-fg)!important}.btn-accent:hover{opacity:.9}.mobile-toggle{display:none;background:none;border:none;font-size:1.5rem;cursor:pointer;color:var(--ink);padding:8px}`;

const HEADER_CSS = `.top-bar{background:var(--primary);color:rgba(255,255,255,.7);font-size:.75rem;text-align:center;padding:8px 24px;letter-spacing:.03em}
.header{position:sticky;top:0;z-index:100;background:var(--bg-white);border-bottom:1px solid var(--border)}.header .wrap{display:flex;align-items:center;justify-content:space-between;height:64px}.logo{font-family:'Fraunces',serif;font-weight:700;font-size:1.15rem;color:var(--primary)}.logo span{color:var(--gold)}.nav{display:flex;align-items:center;gap:4px}.nav a{font-size:.85rem;font-weight:500;color:var(--ink);padding:8px 12px;border-radius:var(--radius);transition:background .15s}.nav a:hover{background:rgba(30,41,68,.05);text-decoration:none}.nav .btn{margin-left:8px}`;

const FOOTER_CSS = `.footer{background:var(--ink-deep);color:rgba(255,255,255,.6);padding:48px 0 28px}.footer-grid{display:grid;grid-template-columns:1fr 1fr 1fr;gap:40px;margin-bottom:40px}.footer h4{font-family:'Public Sans',sans-serif;font-size:.7rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:rgba(255,255,255,.35);margin-bottom:14px}.footer a{color:rgba(255,255,255,.6);font-size:.85rem;display:block;padding:3px 0}.footer a:hover{color:#fff;text-decoration:none}.footer-bottom{border-top:1px solid rgba(255,255,255,.08);padding-top:20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}.footer-bottom p{font-size:.75rem;color:rgba(255,255,255,.3)}.footer .tagline{font-family:'Fraunces',serif;font-style:italic;color:var(--gold);font-size:.85rem}`;

const RESPONSIVE_CSS = `@media(max-width:640px){.nav{display:none;position:fixed;top:64px;left:0;right:0;background:var(--bg-white);flex-direction:column;padding:16px 24px 24px;border-bottom:1px solid var(--border);box-shadow:0 8px 24px rgba(0,0,0,.1);z-index:99}.nav.open{display:flex}.nav a{padding:12px 0;border-bottom:1px solid var(--border-light);width:100%;color:var(--ink)}.nav .btn{margin-top:8px;margin-left:0;justify-content:center}.mobile-toggle{display:block}.footer-grid{grid-template-columns:1fr}.footer-bottom{flex-direction:column;text-align:center}}`;

function headerHtml(pathToRoot) {
  const p = pathToRoot;
  return `<div class="top-bar">Dr Thomas Lee Abshier \u2013 US President 2028 &middot; A New ERA Vision</div>
<header class="header"><div class="wrap"><a href="${p}/index.html" class="logo" style="text-decoration:none">Dr Thomas <span>2028</span></a><nav class="nav" id="nav"><a href="${p}/pages/about.html">Meet Dr. Thomas</a><a href="${p}/pages/platform.html">Platform</a><a href="${p}/pages/articles.html">Articles</a><a href="${p}/pages/mind-map.html">Mind Map</a><a href="#contact">Contact</a><a href="mailto:drthomas007@protonmail.com" class="btn btn-accent">Join the Coalition</a></nav><button class="mobile-toggle" id="menu-btn" aria-label="Menu">&#9776;</button></div></header>`;
}

function footerHtml() {
  return `<footer class="footer" id="contact"><div class="wrap"><div class="footer-grid"><div><h4>Campaign</h4><a href="/pages/about.html">Meet Dr. Thomas</a><a href="/pages/platform.html">Platform</a><a href="mailto:drthomas007@protonmail.com">Join the Coalition</a><a href="mailto:drthomas007@protonmail.com">Contact</a></div><div><h4>Topics</h4><a href="/pages/articles.html">Faith & Theology</a><a href="/pages/articles.html">Constitution & Founders</a><a href="/pages/articles.html">Politics & Elections</a><a href="/pages/articles.html">Economy & Money</a><a href="/pages/articles.html">Life, Family & Morality</a></div><div><h4>More Topics</h4><a href="/pages/articles.html">Defense & Foreign Policy</a><a href="/pages/articles.html">Justice, Crime & Corruption</a><a href="/pages/articles.html">AI & Technology</a><a href="/pages/articles.html">Science, Health & Energy</a><a href="/pages/articles.html">Culture & Wisdom</a></div></div><div class="footer-bottom"><p>Paid for by Dr. Thomas for President 2028 &middot; Copyright \u00a9 2028 &middot; drthomas007@protonmail.com</p><div class="tagline">No King but King Jesus</div></div></div></footer>`;
}

const MENU_JS = `<script>
document.getElementById('menu-btn').addEventListener('click',function(){document.getElementById('nav').classList.toggle('open')});
document.querySelectorAll('.nav a').forEach(function(a){a.addEventListener('click',function(){document.getElementById('nav').classList.remove('open')})});
</script>`;

// --- Article page generator ---

function generateArticlePage(post, catNames, topic, prevOverview, nextOverview) {
  const title = decodeEntities(post.title?.rendered || 'Untitled');
  const date = formatDate(post.date);
  const content = post.content?.rendered || '';
  const topicLabel = TOPIC_LABELS[topic] || 'Article';
  const wpLink = post.link || '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)} \u2013 Dr Thomas for President 2028</title>
<meta name="description" content="${escapeHtml(getExcerpt(post, 160))}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:type" content="article">
${wpLink ? `<link rel="canonical" href="${wpLink}">` : ''}
${FONTS}
${GA_SNIPPET}
<style>
${BASE_CSS}
${HEADER_CSS}
${FOOTER_CSS}
.article-hero{background:var(--primary);color:var(--primary-fg);padding:48px 0 56px}
.article-hero .eyebrow{color:var(--gold)}
.article-hero h1{font-size:clamp(1.8rem,3.5vw,2.8rem);color:#fff;margin-top:12px;max-width:800px}
.article-hero .meta{font-size:.85rem;opacity:.7;margin-top:16px}
.article-body{padding:48px 0 64px}
.article-body .wrap{max-width:780px}
.article-content{font-family:'Source Serif 4',Georgia,serif;font-size:1.05rem;line-height:1.8;color:var(--ink)}
.article-content p{margin-bottom:1.4em}
.article-content h2{font-size:1.5rem;margin:2em 0 .8em;color:var(--primary)}
.article-content h3{font-size:1.25rem;margin:1.8em 0 .6em;color:var(--primary)}
.article-content h4{font-size:1.1rem;margin:1.5em 0 .5em}
.article-content blockquote{border-left:3px solid var(--accent);padding-left:20px;margin:1.5em 0;color:var(--muted-fg);font-style:italic}
.article-content ul,.article-content ol{margin:1em 0;padding-left:1.5em}
.article-content li{margin-bottom:.5em}
.article-content img{border-radius:var(--radius);margin:1.5em 0}
.article-content a{color:var(--accent)}
.article-content a:hover{text-decoration:underline}
.article-nav{padding:32px 0;border-top:1px solid var(--border)}
.article-nav .wrap{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px}
.back-link{font-weight:600;font-size:.9rem;color:var(--accent)}
.wp-link{font-size:.8rem;color:var(--muted-fg)}
.nav-prev,.nav-next{display:flex;flex-direction:column;gap:4px;text-decoration:none!important;max-width:45%}
.nav-prev{align-items:flex-start}.nav-next{align-items:flex-end;text-align:right}
.nav-label{font-size:.75rem;color:var(--muted-fg);font-weight:600;text-transform:uppercase;letter-spacing:.05em}
.nav-title{font-weight:600;font-size:.9rem;color:var(--accent)}.nav-title:hover{text-decoration:underline}
${RESPONSIVE_CSS}
</style>
</head>
<body>

${headerHtml('..')}

<section class="article-hero">
  <div class="wrap">
    <p class="eyebrow">${escapeHtml(topicLabel)}</p>
    <h1>${escapeHtml(title)}</h1>
    <p class="meta">${date}${catNames.length ? ' &middot; ' + catNames.map(c => escapeHtml(c)).join(', ') : ''}</p>
  </div>
  <div class="stripe-rule"></div>
</section>

<main class="article-body">
  <div class="wrap">
    <div class="article-content">
      ${content}
    </div>
  </div>
</main>

${prevOverview || nextOverview ? `<div class="article-nav">
  <div class="wrap">
    ${prevOverview ? `<a href="/articles/${prevOverview.slug}.html" class="nav-prev">
      <span class="nav-label">&larr; Previous position</span>
      <span class="nav-title">${escapeHtml(overviewShortTitle(decodeEntities(prevOverview.title?.rendered || '')))}</span>
    </a>` : `<a href="/pages/articles.html" class="back-link">&larr; All Articles</a>`}
    ${nextOverview ? `<a href="/articles/${nextOverview.slug}.html" class="nav-next">
      <span class="nav-label">Next position &rarr;</span>
      <span class="nav-title">${escapeHtml(overviewShortTitle(decodeEntities(nextOverview.title?.rendered || '')))}</span>
    </a>` : ''}
  </div>
</div>` : `<div class="article-nav">
  <div class="wrap">
    <a href="/pages/articles.html" class="back-link">&larr; All Articles</a>
    ${wpLink ? `<a href="${wpLink}" class="wp-link" target="_blank">View on WordPress</a>` : ''}
  </div>
</div>`}

${footerHtml()}
${MENU_JS}
</body>
</html>`;
}

// --- Articles listing page ---

function generateArticlesPage(posts, catMap) {
  const articleItems = posts.map(post => {
    const title = decodeEntities(post.title?.rendered || 'Untitled');
    const catNames = (post.categories || []).map(id => catMap[id]?.name).filter(Boolean);
    const topic = categoriesToTopic(catNames);
    const topicLabel = TOPIC_LABELS[topic] || 'Article';
    const excerpt = getExcerpt(post);
    const date = shortDate(post.date);
    const slug = post.slug || `post-${post.id}`;

    return `  <div class="article-item" data-topic="${topic}">
    <div class="article-meta">
      <span class="eyebrow">${escapeHtml(topicLabel)}</span>
      <span class="dot">&middot;</span>
      <span class="type">${date}</span>
    </div>
    <h3><a href="/articles/${slug}.html">${escapeHtml(title)}</a></h3>
    <p class="excerpt">${escapeHtml(excerpt)}</p>
    <div class="article-date">${formatDate(post.date)}</div>
  </div>`;
  }).join('\n\n');

  // Count topics
  const topicCounts = {};
  for (const post of posts) {
    const catNames = (post.categories || []).map(id => catMap[id]?.name).filter(Boolean);
    const topic = categoriesToTopic(catNames);
    topicCounts[topic] = (topicCounts[topic] || 0) + 1;
  }

  const topicOptions = Object.entries(TOPIC_LABELS)
    .map(([val, label]) => `        <option value="${val}">${label} (${topicCounts[val] || 0})</option>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Articles \u2013 Dr Thomas for President 2028</title>
<meta name="description" content="Browse all articles by Dr. Thomas Lee Abshier, organized by topic.">
${FONTS}
${GA_SNIPPET}
<style>
${BASE_CSS}
${HEADER_CSS}
${FOOTER_CSS}
.page-hero{background:var(--primary);color:var(--primary-fg);padding:48px 0 56px}.page-hero .eyebrow{color:var(--gold)}.page-hero h1{font-size:clamp(2rem,4vw,3rem);color:#fff;margin-top:12px}.page-hero .sub{font-family:'Source Serif 4',serif;font-size:1.1rem;opacity:.85;margin-top:12px}
.filters{background:var(--bg-white);border-bottom:1px solid var(--border);padding:16px 0}
.filter-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.filter-row select{font-family:'Public Sans',sans-serif;font-size:.85rem;padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-white);color:var(--ink);cursor:pointer}
.filter-row .count{font-size:.85rem;color:var(--muted-fg);margin-left:auto}
.article-list{padding:48px 0}
.article-item{background:var(--bg-card);border:1px solid var(--border);border-radius:var(--radius);padding:20px 24px;box-shadow:var(--card-shadow);margin-bottom:16px;transition:border-color .15s}
.article-item:hover{border-color:rgba(181,29,38,.4)}
.article-meta{display:flex;align-items:center;gap:8px;font-size:.75rem}
.article-meta .eyebrow{color:var(--accent)}
.article-meta .dot{color:var(--muted-fg)}
.article-meta .type{color:var(--muted-fg)}
.article-item h3{font-size:1.2rem;margin-top:8px}
.article-item h3 a{color:var(--primary)}.article-item h3 a:hover{color:var(--accent);text-decoration:none}
.article-item .excerpt{font-family:'Source Serif 4',serif;font-size:.95rem;line-height:1.6;margin-top:8px;color:var(--muted-fg);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.article-date{font-size:.75rem;color:var(--muted-fg);margin-top:12px}
.empty-state{text-align:center;padding:64px 0;color:var(--muted-fg)}
${RESPONSIVE_CSS}
@media(max-width:640px){.filter-row{flex-direction:column}}
</style>
</head>
<body>

${headerHtml('..')}

<section class="page-hero">
  <div class="wrap">
    <p class="eyebrow">Library</p>
    <h1>Articles</h1>
    <p class="sub">Browse all ${posts.length} articles by Dr. Thomas, organized by topic.</p>
  </div>
  <div class="stripe-rule"></div>
</section>

<div class="filters">
  <div class="wrap">
    <div class="filter-row">
      <select id="topic-filter">
        <option value="">All topics (${posts.length})</option>
${topicOptions}
      </select>
      <input type="search" id="search-filter" placeholder="Search articles\u2026" style="font-family:'Public Sans',sans-serif;font-size:.85rem;padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-white);color:var(--ink);min-width:200px">
      <span class="count" id="visible-count">${posts.length} articles</span>
    </div>
  </div>
</div>

<main class="article-list">
<div class="wrap" id="article-container">

${articleItems}

</div>
</main>

${footerHtml()}
${MENU_JS}
<script>
var topicFilter = document.getElementById('topic-filter');
var searchFilter = document.getElementById('search-filter');
var countEl = document.getElementById('visible-count');
function filterArticles() {
  var topic = topicFilter.value;
  var query = searchFilter.value.toLowerCase();
  var items = document.querySelectorAll('.article-item');
  var visible = 0;
  items.forEach(function(item) {
    var show = true;
    if (topic && item.dataset.topic !== topic) show = false;
    if (query && item.textContent.toLowerCase().indexOf(query) === -1) show = false;
    item.style.display = show ? '' : 'none';
    if (show) visible++;
  });
  countEl.textContent = visible + ' article' + (visible !== 1 ? 's' : '');
}
topicFilter.addEventListener('change', filterArticles);
searchFilter.addEventListener('input', filterArticles);
</script>
</body>
</html>`;
}

// --- Copy static assets & existing pages ---

function copyDirSync(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    const srcPath = join(src, entry);
    const destPath = join(dest, entry);
    if (statSync(srcPath).isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      copyFileSync(srcPath, destPath);
    }
  }
}

// --- Main ---

async function main() {
  console.log('Building president site...\n');

  // Create output dirs
  mkdirSync(ARTICLES_DIR, { recursive: true });
  mkdirSync(PAGES_DIR, { recursive: true });
  mkdirSync(ASSETS_DIR, { recursive: true });

  // Copy assets
  if (existsSync(SITE_ASSETS)) {
    copyDirSync(SITE_ASSETS, ASSETS_DIR);
    console.log('Copied site-assets/');
  }

  // Copy existing static pages (about, platform)
  for (const page of ['about.html', 'platform.html', 'mind-map.html']) {
    const src = join(SITE_DIR, 'pages', page);
    if (existsSync(src)) {
      copyFileSync(src, join(PAGES_DIR, page));
      console.log(`Copied pages/${page}`);
    }
  }

  // Fetch data from WordPress
  console.log('\nFetching categories...');
  const catMap = await fetchCategories();
  console.log(`  ${Object.keys(catMap).length} categories\n`);

  console.log('Fetching posts...');
  const allPosts = await fetchAllPosts();
  console.log(`\n  Total: ${allPosts.length} posts\n`);

  // Filter to published, non-protected posts, sorted newest first
  const posts = allPosts
    .filter(p => p.status === 'publish' && !p.content?.protected)
    .sort((a, b) => new Date(b.date) - new Date(a.date));

  console.log(`  ${posts.length} publishable posts\n`);

  // Generate individual article pages
  console.log('Generating article pages...');
  for (const post of posts) {
    const slug = post.slug || `post-${post.id}`;
    const catNames = (post.categories || []).map(id => catMap[id]?.name).filter(Boolean);
    const topic = categoriesToTopic(catNames);
    const html = generateArticlePage(post, catNames, topic);
    writeFileSync(join(ARTICLES_DIR, `${slug}.html`), html);
  }
  console.log(`  Generated ${posts.length} article pages\n`);

  // Re-generate overview pages with prev/next navigation
  const overviewPosts = posts
    .filter(p => /overview-\d+$/.test(p.slug))
    .map(p => {
      const num = parseInt(p.slug.match(/overview-(\d+)$/)?.[1] || '0');
      return { ...p, overviewNum: num };
    })
    .sort((a, b) => a.overviewNum - b.overviewNum);

  if (overviewPosts.length > 1) {
    console.log(`Adding prev/next nav to ${overviewPosts.length} overview pages...`);
    for (let i = 0; i < overviewPosts.length; i++) {
      const post = overviewPosts[i];
      const prev = overviewPosts[(i - 1 + overviewPosts.length) % overviewPosts.length];
      const next = overviewPosts[(i + 1) % overviewPosts.length];
      const slug = post.slug || `post-${post.id}`;
      const catNames = (post.categories || []).map(id => catMap[id]?.name).filter(Boolean);
      const topic = categoriesToTopic(catNames);
      const html = generateArticlePage(post, catNames, topic, prev, next);
      writeFileSync(join(ARTICLES_DIR, `${slug}.html`), html);
    }
    console.log(`  Done\n`);
  }

  // Generate articles listing page
  console.log('Generating articles listing page...');
  const articlesHtml = generateArticlesPage(posts, catMap);
  writeFileSync(join(PAGES_DIR, 'articles.html'), articlesHtml);
  console.log('  Done\n');

  // Copy the front page (index.html) as-is for now, we'll update it next
  const indexSrc = join(SITE_DIR, 'index.html');
  if (existsSync(indexSrc)) {
    // Read the existing index and inject latest articles
    let indexHtml = readFileSync(indexSrc, 'utf-8');

    // Replace the hardcoded article cards with real data
    const latestPosts = posts.slice(0, 6);
    const featuredPost = latestPosts[0];
    const sidePosts = latestPosts.slice(1, 4);

    if (featuredPost) {
      const featuredCatNames = (featuredPost.categories || []).map(id => catMap[id]?.name).filter(Boolean);
      const featuredTopic = categoriesToTopic(featuredCatNames);
      const featuredSlug = featuredPost.slug || `post-${featuredPost.id}`;

      const featuredCard = `<a href="/articles/${featuredSlug}.html" class="article-card" style="text-decoration:none">
        <div class="article-meta">
          <span class="eyebrow">${escapeHtml(TOPIC_LABELS[featuredTopic] || 'Article')}</span>
          <span class="dot">&middot;</span>
          <span class="type">${shortDate(featuredPost.date)}</span>
        </div>
        <h3>${escapeHtml(decodeEntities(featuredPost.title?.rendered || ''))}</h3>
        <p class="excerpt">${escapeHtml(getExcerpt(featuredPost))}</p>
        <div class="article-date">${formatDate(featuredPost.date)}</div>
      </a>`;

      const sideCards = sidePosts.map(p => {
        const cn = (p.categories || []).map(id => catMap[id]?.name).filter(Boolean);
        const t = categoriesToTopic(cn);
        const s = p.slug || `post-${p.id}`;
        return `<a href="/articles/${s}.html" class="article-card" style="text-decoration:none">
          <div class="article-meta">
            <span class="eyebrow">${escapeHtml(TOPIC_LABELS[t] || 'Article')}</span>
            <span class="dot">&middot;</span>
            <span class="type">${shortDate(p.date)}</span>
          </div>
          <h3>${escapeHtml(decodeEntities(p.title?.rendered || ''))}</h3>
        </a>`;
      }).join('\n        ');

      const newArticleGrid = `<div class="article-grid">
      <!-- Featured article -->
      ${featuredCard}
      <!-- Side articles -->
      <div class="article-side">
        ${sideCards}
      </div>
    </div>`;

      // Replace the existing article-grid block
      indexHtml = indexHtml.replace(
        /<div class="article-grid">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*<\/section>/,
        `${newArticleGrid}
    </div>
  </div>
</section>`
      );

      // Update "All articles" link
      indexHtml = indexHtml.replace(
        /href="\/latest-articles\/"/g,
        'href="/pages/articles.html"'
      );

      // Update topic counts
      const topicCounts = {};
      for (const post of posts) {
        const cn = (post.categories || []).map(id => catMap[id]?.name).filter(Boolean);
        const t = categoriesToTopic(cn);
        topicCounts[t] = (topicCounts[t] || 0) + 1;
      }
      for (const [topic, label] of Object.entries(TOPIC_LABELS)) {
        const count = topicCounts[topic] || 0;
        const escapedLabel = label.replace(/[&<>"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m]));
        indexHtml = indexHtml.replace(
          new RegExp(`(<h3>${escapedLabel.replace(/&amp;/g, '&(?:amp;)?')}</h3>\\s*<span class="count">)\\d+ articles`),
          `$1${count} articles`
        );
      }
    }

    writeFileSync(join(DIST, 'index.html'), indexHtml);
    console.log('Generated index.html with latest articles\n');
  }

  // Write build manifest
  const manifest = {
    built: new Date().toISOString(),
    totalPosts: posts.length,
    categories: Object.keys(catMap).length,
  };
  writeFileSync(join(DIST, 'build-manifest.json'), JSON.stringify(manifest, null, 2));

  console.log(`Build complete!`);
  console.log(`  ${posts.length} article pages in dist/articles/`);
  console.log(`  Articles listing at dist/pages/articles.html`);
  console.log(`  Front page at dist/index.html`);
  console.log(`  Output: ${DIST}`);
}

main().catch(err => { console.error(err); process.exit(1); });
