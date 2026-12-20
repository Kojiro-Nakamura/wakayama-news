// 和歌山デイリーニュース 静的サイト (GitHub Pages対応) フロントエンドJS

(() => {
  'use strict';

let currentDate = null;
let currentCategory = 'all';
let currentSortMode = 'featured';
let searchQuery = '';
let availableDates = [];
let dateArticlesCache = {};
let allArticlesSearchCache = null;

// DOM要素
const dateListEl = document.getElementById('dateList');
const datePickerInput = document.getElementById('datePickerInput');
const articlesContainerEl = document.getElementById('articlesContainer');
const currentDisplayDateEl = document.getElementById('currentDisplayDate');
const currentCountBadgeEl = document.getElementById('currentCountBadge');
const statArticlesEl = document.getElementById('statArticles');
const statDaysEl = document.getElementById('statDays');
const statUpdatedEl = document.getElementById('statUpdated');
const searchInput = document.getElementById('searchInput');
const searchClearBtn = document.getElementById('searchClearBtn');
const categoryFilterEl = document.getElementById('categoryFilter');

// 日付ナビゲーション ＆ モバイルアコーディオン要素
const dateArchiveToggleBtn = document.getElementById('dateArchiveToggleBtn');
const dateArchiveContent = document.getElementById('dateArchiveContent');
const dateArchiveToggleLabel = document.getElementById('dateArchiveToggleLabel');
const dateArchiveChevron = document.getElementById('dateArchiveChevron');
const prevDateBtn = document.getElementById('prevDateBtn');
const nextDateBtn = document.getElementById('nextDateBtn');
const bottomPrevDateBtn = document.getElementById('bottomPrevDateBtn');
const bottomNextDateBtn = document.getElementById('bottomNextDateBtn');
const bottomPrevDateLabel = document.getElementById('bottomPrevDateLabel');
const bottomNextDateLabel = document.getElementById('bottomNextDateLabel');
const dateNavControls = document.getElementById('dateNavControls');
const bottomDateNav = document.getElementById('bottomDateNav');

// カテゴリ色マッピング
const categoryBadgeClasses = {
  '観光・文化': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  '社会・事件': 'bg-rose-50 text-rose-700 border-rose-200',
  '政治・行政': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  'スポーツ': 'bg-blue-50 text-blue-700 border-blue-200',
  '経済・産業': 'bg-amber-50 text-amber-700 border-amber-200',
  '地域・一般': 'bg-slate-100 text-slate-700 border-slate-200'
};

// 初期化
document.addEventListener('DOMContentLoaded', async () => {
  if (window.lucide) lucide.createIcons();
  setupEventListeners();
  setupSnsEventListeners();
  await loadInitialData();
  preloadSnsSummaryCount();
});

// ==================== 県政・首長・県議会議員SNSフィード機能 ====================

let currentMainMode = 'news'; // 'news' | 'sns'
let snsAccountsData = [];
let snsPostsData = [];
let snsLoaded = false;
let currentSnsCategory = 'all'; // 'all' | 'pref' | 'mayor' | 'assembly'
let currentSnsRegion = 'all';   // 'all' | '紀北' | '紀中' | '紀南'
let currentSnsPlatform = 'all'; // 'all' | 'x' | 'instagram' | 'facebook' | 'youtube' | 'blog' | 'web'
let currentSnsAccountId = null;
let snsSearchQuery = '';
let twitterScriptLoaded = false;

async function switchMainMode(mode) {
  currentMainMode = mode;
  const newsView = document.getElementById('newsViewContainer');
  const snsView = document.getElementById('snsViewContainer');
  const tabBtnNews = document.getElementById('tabBtnNews');
  const tabBtnSns = document.getElementById('tabBtnSns');

  if (mode === 'sns') {
    if (newsView) newsView.classList.add('hidden');
    if (snsView) snsView.classList.remove('hidden');
    if (tabBtnNews) {
      tabBtnNews.classList.remove('bg-white', 'text-orange-700', 'shadow-sm', 'active');
      tabBtnNews.classList.add('text-slate-600');
    }
    if (tabBtnSns) {
      tabBtnSns.classList.remove('text-slate-600');
      tabBtnSns.classList.add('bg-white', 'text-orange-700', 'shadow-sm', 'active');
    }
    await ensureSnsDataLoaded();
    ensureTwitterWidgetScript();
  } else {
    if (snsView) snsView.classList.add('hidden');
    if (newsView) newsView.classList.remove('hidden');
    if (tabBtnSns) {
      tabBtnSns.classList.remove('bg-white', 'text-orange-700', 'shadow-sm', 'active');
      tabBtnSns.classList.add('text-slate-600');
    }
    if (tabBtnNews) {
      tabBtnNews.classList.remove('text-slate-600');
      tabBtnNews.classList.add('bg-white', 'text-orange-700', 'shadow-sm', 'active');
    }
  }
  if (window.lucide) lucide.createIcons();
};

async function preloadSnsSummaryCount() {
  try {
    const [accRes, feedRes] = await Promise.all([
      fetch('./data/sns_accounts.json?v=' + Date.now()),
      fetch('./data/sns_feeds.json?v=' + Date.now())
    ]);
    if (accRes.ok) {
      const accJson = await accRes.json();
      snsAccountsData = accJson.accounts || [];
      const badge = document.getElementById('snsAccountCountBadge');
      if (badge) badge.textContent = String(snsAccountsData.length);
    }
    if (feedRes.ok) {
      const feedJson = await feedRes.json();
      snsPostsData = feedJson.posts || [];
      const statSnsEl = document.getElementById('statSnsFeeds');
      if (statSnsEl) {
        statSnsEl.textContent = `公式SNS・議員発信: ${snsAccountsData.length}機関 / 新着${snsPostsData.length}件`;
      }
      const updatedEl = document.getElementById('snsFeedLastUpdated');
      if (updatedEl && feedJson.updated_at) {
        const d = new Date(feedJson.updated_at);
        updatedEl.textContent = `更新: ${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
      }
    }
    snsLoaded = snsAccountsData.length > 0;
  } catch (e) {
    console.warn('SNS preload warning:', e);
  }
}

async function ensureSnsDataLoaded() {
  if (!snsLoaded) {
    await preloadSnsSummaryCount();
  }
  renderSnsView();
}

function setupSnsEventListeners() {
  // メインモード切替タブ
  const mainModeTabs = document.getElementById('mainModeTabs');
  if (mainModeTabs) {
    mainModeTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-tab-btn');
      if (!btn) return;
      switchMainMode(btn.dataset.mode);
    });
  }

  // SNSカテゴリタブ
  const snsCategoryTabs = document.getElementById('snsCategoryTabs');
  if (snsCategoryTabs) {
    snsCategoryTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.sns-cat-btn');
      if (!btn) return;
      document.querySelectorAll('.sns-cat-btn').forEach(b => {
        b.classList.remove('bg-slate-900', 'text-white', 'active');
        b.classList.add('bg-slate-100', 'text-slate-600');
      });
      btn.classList.remove('bg-slate-100', 'text-slate-600');
      btn.classList.add('bg-slate-900', 'text-white', 'active');
      currentSnsCategory = btn.dataset.snsCat;
      currentSnsAccountId = null;
      renderSnsView();
    });
  }

  // SNS地域フィルター
  const snsRegionFilter = document.getElementById('snsRegionFilter');
  if (snsRegionFilter) {
    snsRegionFilter.addEventListener('click', (e) => {
      const btn = e.target.closest('.sns-region-btn');
      if (!btn) return;
      document.querySelectorAll('.sns-region-btn').forEach(b => {
        b.classList.remove('bg-white', 'text-slate-900', 'font-bold', 'shadow-2xs', 'active');
        b.classList.add('text-slate-600', 'font-medium');
      });
      btn.classList.remove('text-slate-600', 'font-medium');
      btn.classList.add('bg-white', 'text-slate-900', 'font-bold', 'shadow-2xs', 'active');
      currentSnsRegion = btn.dataset.snsRegion;
      currentSnsAccountId = null;
      renderSnsView();
    });
  }

  // プラットフォームセレクト
  const snsPlatformFilter = document.getElementById('snsPlatformFilter');
  if (snsPlatformFilter) {
    snsPlatformFilter.addEventListener('change', (e) => {
      currentSnsPlatform = e.target.value;
      renderSnsView();
    });
  }

  // SNS検索ボックス
  const snsSearchInput = document.getElementById('snsSearchInput');
  if (snsSearchInput) {
    let t = null;
    snsSearchInput.addEventListener('input', (e) => {
      snsSearchQuery = e.target.value.trim();
      clearTimeout(t);
      t = setTimeout(() => {
        renderSnsView();
      }, 150);
    });
  }

  // 特定アカウント絞り込み解除ボタン
  const resetAccBtn = document.getElementById('snsResetAccountFilterBtn');
  if (resetAccBtn) {
    resetAccBtn.addEventListener('click', () => {
      currentSnsAccountId = null;
      renderSnsView();
    });
  }

  // サイドバーのSNSショートカットボタン
  const snsBannerOpenBtn = document.getElementById('snsBannerOpenBtn');
  if (snsBannerOpenBtn) {
    snsBannerOpenBtn.addEventListener('click', () => {
      switchMainMode('sns');
    });
  }

  // 公式アカウント名鑑のアカウント絞り込みボタン（イベント委譲・インラインonclick排除）
  const directoryContainer = document.getElementById('snsAccountsDirectoryContainer');
  if (directoryContainer) {
    directoryContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.sns-account-filter-btn');
      if (!btn) return;
      filterSnsByAccount(btn.dataset.accountId || '', btn.dataset.xHandle || '');
    });
  }

  // Xタイムライン埋め込みアカウント選択
  const xSelect = document.getElementById('xTimelineAccountSelect');
  if (xSelect) {
    xSelect.addEventListener('change', (e) => {
      updateXTimelineEmbed(e.target.value);
    });
  }
}

function ensureTwitterWidgetScript() {
  if (twitterScriptLoaded) return;
  twitterScriptLoaded = true;
  const s = document.createElement('script');
  s.src = 'https://platform.twitter.com/widgets.js';
  s.async = true;
  s.charset = 'utf-8';
  s.referrerPolicy = 'no-referrer';
  document.body.appendChild(s);
}

function updateXTimelineEmbed(handle) {
  if (!handle || typeof handle !== 'string') return;
  const cleanHandle = handle.replace(/[^A-Za-z0-9_]/g, '').slice(0, 15);
  if (!cleanHandle) return;
  const box = document.getElementById('xTimelineWidgetBox');
  const directLink = document.getElementById('xEmbedDirectLink');
  const selectEl = document.getElementById('xTimelineAccountSelect');
  if (selectEl && selectEl.value !== cleanHandle) {
    // 選択肢にあれば同期、なければ動的追加
    const exists = [...selectEl.options].some(o => o.value === cleanHandle);
    if (!exists) {
      const opt = document.createElement('option');
      opt.value = cleanHandle;
      opt.textContent = `@${cleanHandle}`;
      selectEl.appendChild(opt);
    }
    selectEl.value = cleanHandle;
  }
  if (directLink) {
    directLink.href = `https://x.com/${cleanHandle}`;
  }
  if (box) {
    const anchor = document.createElement('a');
    anchor.className = 'twitter-timeline';
    anchor.dataset.lang = 'ja';
    anchor.dataset.height = '380';
    anchor.dataset.theme = 'light';
    anchor.rel = 'noopener noreferrer';
    anchor.href = `https://twitter.com/${cleanHandle}?ref_src=twsrc%5Etfw`;
    anchor.textContent = `@${cleanHandle} のXタイムラインを読み込み中...（表示されない場合は右上の「Xで開く」をクリックしてください）`;
    box.replaceChildren(anchor);
    ensureTwitterWidgetScript();
    if (window.twttr && window.twttr.widgets) {
      window.twttr.widgets.load(box);
    }
  }
}

function filterSnsByAccount(accountId, xHandle) {
  if (currentSnsAccountId === accountId) {
    currentSnsAccountId = null;
  } else {
    currentSnsAccountId = accountId;
    if (xHandle) {
      updateXTimelineEmbed(xHandle);
    }
  }
  renderSnsView();
}

function renderSnsView() {
  const timelineEl = document.getElementById('snsTimelineContainer');
  const directoryEl = document.getElementById('snsAccountsDirectoryContainer');
  const feedCountBadge = document.getElementById('snsFeedCountBadge');
  const dirCountBadge = document.getElementById('snsDirectoryCountBadge');
  const resetAccBtn = document.getElementById('snsResetAccountFilterBtn');

  if (!timelineEl || !directoryEl) return;

  if (resetAccBtn) {
    resetAccBtn.classList.toggle('hidden', !currentSnsAccountId);
  }

  // 1. アカウント名鑑のフィルタリング
  let filteredAccounts = [...snsAccountsData];
  if (currentSnsCategory !== 'all') {
    filteredAccounts = filteredAccounts.filter(a => a.category === currentSnsCategory);
  }
  if (currentSnsRegion !== 'all') {
    filteredAccounts = filteredAccounts.filter(a => a.region_group === currentSnsRegion || a.region_group === '県全域');
  }
  if (currentSnsPlatform !== 'all') {
    filteredAccounts = filteredAccounts.filter(a => {
      const links = a.links || {};
      const feeds = a.feeds || [];
      if (currentSnsPlatform === 'x') return Boolean(links.x);
      if (currentSnsPlatform === 'instagram') return Boolean(links.instagram);
      if (currentSnsPlatform === 'facebook') return Boolean(links.facebook);
      if (currentSnsPlatform === 'youtube') return Boolean(links.youtube) || feeds.some(f => f.platform === 'youtube');
      if (currentSnsPlatform === 'blog') return Boolean(links.blog || links.note || links.personal_site) || feeds.some(f => f.platform === 'blog' || f.platform === 'note');
      if (currentSnsPlatform === 'web') return Boolean(links.website) || feeds.some(f => f.platform === 'web');
      return true;
    });
  }
  if (snsSearchQuery) {
    const q = snsSearchQuery.toLowerCase();
    filteredAccounts = filteredAccounts.filter(a =>
      (a.name && a.name.toLowerCase().includes(q)) ||
      (a.reading && a.reading.toLowerCase().includes(q)) ||
      (a.area && a.area.toLowerCase().includes(q)) ||
      (a.role && a.role.toLowerCase().includes(q)) ||
      (a.party && a.party.toLowerCase().includes(q)) ||
      (a.description && a.description.toLowerCase().includes(q))
    );
  }

  // SNSアカウントやフィードを持っているアカウントを上位に表示
  filteredAccounts.sort((a, b) => {
    const aScore = (Array.isArray(a.feeds) ? a.feeds.length * 3 : 0) + Object.keys(a.links || {}).length;
    const bScore = (Array.isArray(b.feeds) ? b.feeds.length * 3 : 0) + Object.keys(b.links || {}).length;
    if (a.category !== b.category) {
      const order = { pref: 1, mayor: 2, assembly: 3 };
      return (order[a.category] || 9) - (order[b.category] || 9);
    }
    return bScore - aScore;
  });

  if (dirCountBadge) {
    dirCountBadge.textContent = `${filteredAccounts.length} 名/機関`;
  }

  if (filteredAccounts.length === 0) {
    directoryEl.innerHTML = `
      <div class="p-6 text-center text-xs text-slate-400">
        条件に一致するアカウントが見つかりませんでした。
      </div>
    `;
  } else {
    directoryEl.innerHTML = filteredAccounts.map(renderSnsAccountCard).join('');
  }

  // 2. フィード投稿タイムラインのフィルタリング
  let filteredPosts = [...snsPostsData];
  if (currentSnsAccountId) {
    filteredPosts = filteredPosts.filter(p => p.account_id === currentSnsAccountId);
  } else {
    if (currentSnsCategory !== 'all') {
      filteredPosts = filteredPosts.filter(p => p.category === currentSnsCategory);
    }
    if (currentSnsRegion !== 'all') {
      filteredPosts = filteredPosts.filter(p => p.region_group === currentSnsRegion || p.region_group === '県全域');
    }
    if (currentSnsPlatform !== 'all') {
      filteredPosts = filteredPosts.filter(p => {
        if (currentSnsPlatform === 'blog') return p.platform === 'blog' || p.platform === 'note';
        return p.platform === currentSnsPlatform;
      });
    }
    if (snsSearchQuery) {
      const q = snsSearchQuery.toLowerCase();
      filteredPosts = filteredPosts.filter(p =>
        (p.title && p.title.toLowerCase().includes(q)) ||
        (p.summary && p.summary.toLowerCase().includes(q)) ||
        (p.account_name && p.account_name.toLowerCase().includes(q)) ||
        (p.area && p.area.toLowerCase().includes(q)) ||
        (p.feed_label && p.feed_label.toLowerCase().includes(q))
      );
    }
  }

  if (feedCountBadge) {
    feedCountBadge.textContent = `${filteredPosts.length} 件`;
  }

  if (filteredPosts.length === 0) {
    timelineEl.innerHTML = `
      <div class="p-10 text-center text-slate-500 text-xs bg-white rounded-2xl border border-slate-200/80 space-y-2">
        <i data-lucide="inbox" class="w-7 h-7 text-slate-300 mx-auto"></i>
        <p class="font-bold text-slate-700">該当する新着フィード投稿がありません</p>
        <p class="text-slate-400">X（旧Twitter）やInstagram、Facebookのみのアカウントは、右側の「公式アカウント名鑑」または「公式X ライブタイムライン」から直接閲覧できます。</p>
      </div>
    `;
  } else {
    timelineEl.innerHTML = filteredPosts.slice(0, 80).map(renderSnsPostCard).join('');
  }

  if (window.lucide) lucide.createIcons();
}

function renderSnsAccountCard(acc) {
  const links = acc.links || {};
  const isSelected = currentSnsAccountId === acc.id;
  const catBadges = {
    pref: { label: '和歌山県・知事', cls: 'bg-orange-100 text-orange-800 border-orange-200' },
    mayor: { label: '首長・市町村公式', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    assembly: { label: '和歌山県議会議員', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' }
  };
  const badge = hasOwn(catBadges, acc.category) ? catBadges[acc.category] : catBadges.pref;
  const feedCount = Array.isArray(acc.feeds) ? acc.feeds.length : 0;
  const xHandle = links.x_handle || '';

  const btnLinks = [];
  if (links.x) {
    btnLinks.push(`<a href="${safeUrl(links.x)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-700 text-white text-[10px] font-bold flex items-center gap-1 transition-colors"><span>𝕏</span><span>公式X</span></a>`);
  }
  if (links.instagram) {
    btnLinks.push(`<a href="${safeUrl(links.instagram)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-gradient-to-r from-pink-600 to-amber-500 hover:opacity-90 text-white text-[10px] font-bold flex items-center gap-1 transition-opacity"><span>📸</span><span>Instagram</span></a>`);
  }
  if (links.facebook) {
    btnLinks.push(`<a href="${safeUrl(links.facebook)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10px] font-bold flex items-center gap-1 transition-colors"><span>📘</span><span>Facebook</span></a>`);
  }
  if (links.youtube) {
    btnLinks.push(`<a href="${safeUrl(links.youtube)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold flex items-center gap-1 transition-colors"><span>▶️</span><span>YouTube</span></a>`);
  }
  if (links.blog || links.note) {
    btnLinks.push(`<a href="${safeUrl(links.blog || links.note)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-[10px] font-bold flex items-center gap-1 transition-colors"><span>✍️</span><span>ブログ/note</span></a>`);
  }
  if (links.personal_site) {
    btnLinks.push(`<a href="${safeUrl(links.personal_site)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-200 text-[10px] font-bold flex items-center gap-1 transition-colors"><span>🌐</span><span>公式HP</span></a>`);
  }
  if (links.website) {
    btnLinks.push(`<a href="${safeUrl(links.website)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-semibold flex items-center gap-1 transition-colors"><span>🏛️</span><span>${acc.category === 'assembly' ? '議会紹介' : '自治体HP'}</span></a>`);
  }

  return `
    <div class="p-3.5 rounded-xl border ${isSelected ? 'border-orange-500 bg-orange-50/40 ring-1 ring-orange-300' : 'border-slate-200/80 bg-slate-50/50 hover:bg-white'} transition-all space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="flex flex-wrap items-center gap-1.5 mb-1">
            <span class="px-2 py-0.2 rounded-md border text-[10px] font-bold ${badge.cls}">${badge.label}</span>
            <span class="px-1.5 py-0.2 rounded bg-slate-200/70 text-slate-700 text-[10px] font-semibold">${escapeHtml(acc.area || '')}</span>
            ${acc.party ? `<span class="text-[10px] text-slate-500">${escapeHtml(acc.party)}</span>` : ''}
          </div>
          <div class="font-bold text-xs sm:text-sm text-slate-900 flex items-center gap-1.5">
            <span>${escapeHtml(acc.name)}</span>
          </div>
          ${acc.reading ? `<div class="text-[10px] text-slate-400">${escapeHtml(acc.reading)}</div>` : ''}
        </div>

        <div class="flex flex-col items-end gap-1 shrink-0">
          ${(feedCount > 0 || xHandle) ? `
            <button
              type="button"
              data-account-id="${escapeHtml(acc.id)}"
              data-x-handle="${escapeHtml(xHandle)}"
              class="sns-account-filter-btn px-2 py-1 rounded-lg text-[10px] font-bold border transition-all ${isSelected ? 'bg-orange-600 text-white border-orange-600' : 'bg-white hover:bg-orange-50 text-orange-700 border-orange-200'}"
            >
              ${isSelected ? '絞り込み中 ✓' : (feedCount > 0 ? '投稿を絞り込む' : 'Xタイムライン表示')}
            </button>
          ` : ''}
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 pt-1">
        ${btnLinks.join('')}
      </div>
    </div>
  `;
}

function renderSnsPostCard(p) {
  const platformMeta = {
    youtube: { label: 'YouTube動画', badgeCls: 'bg-rose-50 text-rose-700 border-rose-200', icon: 'video' },
    blog: { label: '公式ブログ', badgeCls: 'bg-amber-50 text-amber-800 border-amber-200', icon: 'pen-tool' },
    note: { label: '公式note', badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200', icon: 'file-text' },
    web: { label: '自治体・公式新着', badgeCls: 'bg-blue-50 text-blue-700 border-blue-200', icon: 'globe' },
    x: { label: 'X (旧Twitter)', badgeCls: 'bg-slate-900 text-white border-slate-900', icon: 'message-square' }
  };
  const meta = hasOwn(platformMeta, p.platform) ? platformMeta[p.platform] : platformMeta.web;

  const catLabels = {
    pref: '🏛️ 和歌山県・知事',
    mayor: '🏢 首長・市町村',
    assembly: '🎙️ 県議会議員'
  };
  const catLabel = hasOwn(catLabels, p.category) ? catLabels[p.category] : '公式発信';
  const safeThumb = safeThumbnailUrl(p.thumbnail);

  return `
    <article class="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm hover:shadow-md transition-all space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="px-2 py-0.5 rounded-full border text-[10px] font-bold flex items-center gap-1 ${meta.badgeCls}">
            <i data-lucide="${meta.icon}" class="w-3 h-3"></i>
            <span>${meta.label}</span>
          </span>
          <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-bold">
            ${escapeHtml(catLabel)}
          </span>
          <span class="px-2 py-0.5 rounded-md bg-orange-50 text-orange-800 text-[10px] font-bold">
            ${escapeHtml(p.area || '')}
          </span>
          <span class="text-xs font-bold text-slate-800">
            ${escapeHtml(p.account_name || p.feed_label)}
          </span>
        </div>
        <span class="text-[11px] text-slate-400 font-en flex items-center gap-1">
          <i data-lucide="clock" class="w-3 h-3"></i>
          ${escapeHtml(p.published_at || '')}
        </span>
      </div>

      <div class="flex gap-3.5 items-start">
        <div class="flex-1 min-w-0 space-y-1.5">
          <a href="${safeUrl(p.url)}" target="_blank" rel="noopener noreferrer" class="block group/snstitle">
            <h4 class="text-sm sm:text-base font-bold text-slate-900 group-hover/snstitle:text-orange-600 transition-colors leading-snug">
              ${escapeHtml(p.title)}
            </h4>
          </a>
          ${p.summary ? `
            <p class="text-xs text-slate-600 leading-relaxed line-clamp-2">
              ${escapeHtml(p.summary)}
            </p>
          ` : ''}
          <div class="pt-1 flex items-center justify-between text-[11px] text-slate-400">
            <span>配信元: ${escapeHtml(p.feed_label || p.account_name)}</span>
            <a href="${safeUrl(p.url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 font-bold text-orange-700 hover:underline">
              <span>${p.platform === 'youtube' ? '動画を視聴する' : '投稿・全文を見る'}</span>
              <i data-lucide="arrow-up-right" class="w-3.5 h-3.5"></i>
            </a>
          </div>
        </div>

        ${safeThumb ? `
          <a href="${safeUrl(p.url)}" target="_blank" rel="noopener noreferrer" class="shrink-0 w-28 sm:w-36 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 relative group/thumb">
            <img src="${safeThumb}" alt="${escapeHtml(p.title)}" loading="lazy" referrerpolicy="no-referrer" class="w-full h-16 sm:h-20 object-cover group-hover/thumb:scale-105 transition-transform duration-200">
            <span class="absolute inset-0 flex items-center justify-center bg-black/25 group-hover/thumb:bg-black/10 transition-colors">
              <span class="w-7 h-7 rounded-full bg-rose-600 text-white flex items-center justify-center text-xs shadow">▶</span>
            </span>
          </a>
        ` : ''}
      </div>
    </article>
  `;
}


// イベントリスナー設定
function setupEventListeners() {
  // 日付ピッカー変更
  if (datePickerInput) {
    datePickerInput.addEventListener('change', (e) => {
      if (e.target.value) {
        selectDate(e.target.value);
      }
    });
  }

  // 検索入力
  let searchTimeout = null;
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.trim();
      if (searchClearBtn) searchClearBtn.classList.toggle('hidden', searchQuery.length === 0);
      document.querySelectorAll('.region-tag').forEach(b => {
        if (b.dataset.region === searchQuery) {
          b.classList.remove('bg-slate-100', 'text-slate-600');
          b.classList.add('bg-orange-500', 'text-white');
        } else {
          b.classList.remove('bg-orange-500', 'text-white');
          b.classList.add('bg-slate-100', 'text-slate-600');
        }
      });
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => {
        loadArticles();
      }, 200);
    });

    if (searchClearBtn) {
      searchClearBtn.addEventListener('click', () => {
        searchInput.value = '';
        searchQuery = '';
        searchClearBtn.classList.add('hidden');
        document.querySelectorAll('.region-tag').forEach(b => {
          b.classList.remove('bg-orange-500', 'text-white');
          b.classList.add('bg-slate-100', 'text-slate-600');
        });
        loadArticles();
      });
    }
  }

  // 市町村・地域タグ選択
  const regionTagsEl = document.getElementById('regionTags');
  if (regionTagsEl) {
    regionTagsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.region-tag');
      if (!btn) return;
      const region = btn.dataset.region;
      if (searchInput && searchInput.value === region) {
        // 解除
        searchInput.value = '';
        searchQuery = '';
        if (searchClearBtn) searchClearBtn.classList.add('hidden');
        btn.classList.remove('bg-orange-500', 'text-white');
        btn.classList.add('bg-slate-100', 'text-slate-600');
      } else {
        document.querySelectorAll('.region-tag').forEach(b => {
          b.classList.remove('bg-orange-500', 'text-white');
          b.classList.add('bg-slate-100', 'text-slate-600');
        });
        btn.classList.remove('bg-slate-100', 'text-slate-600');
        btn.classList.add('bg-orange-500', 'text-white');
        if (searchInput) searchInput.value = region;
        searchQuery = region;
        if (searchClearBtn) searchClearBtn.classList.remove('hidden');
      }
      loadArticles();
    });
  }

  // 関連報道アコーディオンの開閉（イベント委譲・インラインonclick排除）
  if (articlesContainerEl) {
    articlesContainerEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.related-toggle-btn');
      if (!btn) return;
      toggleRelated(btn);
    });
  }

  // カテゴリ選択
  if (categoryFilterEl) {
    categoryFilterEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.cat-pill');
      if (!btn) return;
      
      document.querySelectorAll('.cat-pill').forEach(b => {
        b.classList.remove('bg-slate-900', 'text-white', 'active');
        b.classList.add('bg-slate-100', 'text-slate-600');
      });
      btn.classList.remove('bg-slate-100', 'text-slate-600');
      btn.classList.add('bg-slate-900', 'text-white', 'active');

      currentCategory = btn.dataset.category;
      loadArticles();
    });
  }

  // 並び順切り替え（注目順 / 新着順）
  const sortModeToggleEl = document.getElementById('sortModeToggle');
  if (sortModeToggleEl) {
    sortModeToggleEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.sort-btn');
      if (!btn) return;
      document.querySelectorAll('.sort-btn').forEach(b => {
        b.classList.remove('bg-white', 'text-orange-700', 'shadow-sm', 'active');
        b.classList.add('text-slate-600');
      });
      btn.classList.remove('text-slate-600');
      btn.classList.add('bg-white', 'text-orange-700', 'shadow-sm', 'active');
      currentSortMode = btn.dataset.sort;
      loadArticles();
    });
  }

  // モバイル用: 日付アーカイブアコーディオンの開閉トグル
  if (dateArchiveToggleBtn && dateArchiveContent) {
    dateArchiveToggleBtn.addEventListener('click', () => {
      // スマホ幅（md未満）のときのみトグル
      if (window.innerWidth < 768) {
        const isHidden = dateArchiveContent.classList.contains('hidden');
        if (isHidden) {
          dateArchiveContent.classList.remove('hidden');
          if (dateArchiveToggleLabel) dateArchiveToggleLabel.textContent = '閉じる';
          if (dateArchiveChevron) dateArchiveChevron.classList.add('rotate-180');
        } else {
          dateArchiveContent.classList.add('hidden');
          if (dateArchiveToggleLabel) dateArchiveToggleLabel.textContent = '開く';
          if (dateArchiveChevron) dateArchiveChevron.classList.remove('rotate-180');
        }
      }
    });
  }
}

// 初期データ（index.json）読み込み
async function loadInitialData() {
  try {
    const res = await fetch('./data/index.json?v=' + Date.now());
    if (!res.ok) throw new Error('Failed to load index.json');
    const data = await res.json();

    // 統計反映
    if (data.stats) {
      statArticlesEl.textContent = `蓄積記事: ${data.stats.total_articles.toLocaleString()} 件`;
      statDaysEl.textContent = `アーカイブ: ${data.stats.total_days} 日分`;
      if (data.stats.last_updated) {
        const d = new Date(data.stats.last_updated);
        statUpdatedEl.textContent = `自動更新: ${d.toLocaleDateString('ja-JP')} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
      }
    }

    // 日付リスト（厳密な YYYY-MM-DD のみ採用）
    availableDates = (Array.isArray(data.dates) ? data.dates : []).filter(
      item => item && isValidDateString(item.article_date)
    );
    renderDateList();

    // 最新日付を選択
    if (availableDates.length > 0) {
      currentDate = availableDates[0].article_date;
      if (datePickerInput) datePickerInput.value = currentDate;
      await loadArticles();
    }
  } catch (err) {
    console.error('初期データ読み込みエラー:', err);
    articlesContainerEl.innerHTML = `
      <div class="p-8 text-center text-rose-500 text-sm bg-rose-50 rounded-2xl border border-rose-200">
        データの読み込みに失敗しました。ページを再読み込みしてください。
      </div>
    `;
  }
}

// 日付サイドバーの描画（innerHTML不使用でXSS防止）
function renderDateList() {
  dateListEl.replaceChildren();
  if (availableDates.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'p-3 text-center text-xs text-slate-400';
    emptyEl.textContent = '記事がまだありません。';
    dateListEl.appendChild(emptyEl);
    return;
  }

  availableDates.forEach((item, index) => {
    if (!item || !isValidDateString(item.article_date)) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = item.article_date === currentDate || (!currentDate && index === 0);
    btn.className = `date-item w-full flex items-center justify-between px-3 py-2 text-xs rounded-xl border border-transparent hover:bg-slate-100 transition-all text-left ${isActive ? 'active' : 'text-slate-700'}`;
    btn.dataset.date = item.article_date;

    const leftWrap = document.createElement('div');
    leftWrap.className = 'flex items-center gap-1.5';

    const dateSpan = document.createElement('span');
    dateSpan.className = 'font-medium';
    dateSpan.textContent = formatDisplayDate(item.article_date);
    leftWrap.appendChild(dateSpan);

    if (isTodayDate(item.article_date)) {
      const todayBadge = document.createElement('span');
      todayBadge.className = 'text-[10px] px-1.5 py-0.2 bg-orange-200 text-orange-800 rounded font-bold';
      todayBadge.textContent = '今日';
      leftWrap.appendChild(todayBadge);
    }

    const countBadge = document.createElement('span');
    countBadge.className = 'text-[11px] px-2 py-0.5 rounded-full bg-slate-200/70 text-slate-600 font-semibold';
    const parsedCount = Number.parseInt(item.count, 10);
    countBadge.textContent = `${Number.isFinite(parsedCount) && parsedCount >= 0 ? parsedCount : 0}件`;

    btn.appendChild(leftWrap);
    btn.appendChild(countBadge);

    btn.addEventListener('click', () => {
      selectDate(item.article_date);
    });

    dateListEl.appendChild(btn);
  });
}

// 日付選択
function selectDate(dateStr) {
  if (!isValidDateString(dateStr)) return;
  currentDate = dateStr;
  if (datePickerInput) datePickerInput.value = dateStr;

  // モバイル表示時は、日付を選択したら自動的にアコーディオンを閉じる
  if (window.innerWidth < 768 && dateArchiveContent && !dateArchiveContent.classList.contains('hidden')) {
    dateArchiveContent.classList.add('hidden');
    if (dateArchiveToggleLabel) dateArchiveToggleLabel.textContent = '開く';
    if (dateArchiveChevron) dateArchiveChevron.classList.remove('rotate-180');
  }

  // 日付リストのアクティブ表示更新
  document.querySelectorAll('.date-item').forEach(el => {
    el.classList.toggle('active', el.dataset.date === dateStr);
  });

  loadArticles();
}

// 記事取得とフィルタリング
async function loadArticles() {
  articlesContainerEl.innerHTML = `
    <div class="p-12 text-center text-slate-400 text-xs bg-white rounded-2xl border border-slate-200 flex flex-col items-center justify-center gap-2">
      <div class="w-6 h-6 border-2 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
      <span>記事を読み込み中...</span>
    </div>
  `;

  try {
    let articles = [];

    // 検索クエリがある場合で、全期間検索したい場合
    if (searchQuery && !currentDate) {
      if (!allArticlesSearchCache) {
        const sRes = await fetch('./data/search_index.json?v=' + Date.now());
        allArticlesSearchCache = await sRes.json();
      }
      articles = allArticlesSearchCache;
    } else if (currentDate && isValidDateString(currentDate)) {
      // 特定日のJSONをキャッシュまたはfetch（YYYY-MM-DD 検証済み + encodeURIComponent）
      if (!hasOwn(dateArticlesCache, currentDate)) {
        const res = await fetch(`./data/dates/${encodeURIComponent(currentDate)}.json?v=` + Date.now());
        if (res.ok) {
          const data = await res.json();
          dateArticlesCache[currentDate] = Array.isArray(data) ? data : [];
        } else {
          dateArticlesCache[currentDate] = [];
        }
      }
      articles = dateArticlesCache[currentDate] || [];
    }

    // フィルタリング処理
    let filtered = [...articles];

    // カテゴリフィルター
    if (currentCategory && currentCategory !== 'all') {
      filtered = filtered.filter(a => a.category === currentCategory);
    }

    // 検索キーワードフィルター
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(a => 
        (a.title && a.title.toLowerCase().includes(q)) || 
        (a.summary && a.summary.toLowerCase().includes(q)) ||
        (a.source && a.source.toLowerCase().includes(q))
      );
    }

    // 並び替え処理（注目順 / 新着順）
    if (currentSortMode === 'featured') {
      filtered.sort((a, b) => {
        const featDiff = (b.is_featured ? 1 : 0) - (a.is_featured ? 1 : 0);
        if (featDiff !== 0) return featDiff;
        const scoreDiff = (b.importance_score || 0) - (a.importance_score || 0);
        if (scoreDiff !== 0) return scoreDiff;
        return (b.published_at || '').localeCompare(a.published_at || '');
      });
    } else {
      filtered.sort((a, b) => (b.published_at || '').localeCompare(a.published_at || ''));
    }

    // ヘッダー情報更新
    currentDisplayDateEl.textContent = currentDate ? `${formatDisplayDate(currentDate)} のニュース` : '全期間検索結果';
    currentCountBadgeEl.textContent = `${filtered.length} 件`;

    // 前日・翌日ナビゲーションの更新
    updateDateNav();

    if (filtered.length === 0) {
      articlesContainerEl.innerHTML = `
        <div class="p-12 text-center text-slate-500 text-sm bg-white rounded-2xl border border-slate-200/80 shadow-sm space-y-2">
          <i data-lucide="inbox" class="w-8 h-8 text-slate-300 mx-auto"></i>
          <p class="font-medium text-slate-700">条件に合致するニュースが見つかりませんでした</p>
          <p class="text-xs text-slate-400">別の日付を選ぶか、検索条件を変更してください。</p>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    // 描画
    articlesContainerEl.innerHTML = filtered.map(renderArticleCard).join('');
    if (window.lucide) lucide.createIcons();

  } catch (err) {
    console.error('記事読み込みエラー:', err);
    articlesContainerEl.innerHTML = `
      <div class="p-8 text-center text-rose-500 text-sm bg-rose-50 rounded-2xl border border-rose-200">
        記事の取得に失敗しました。
      </div>
    `;
  }
}

// 前日・翌日ナビゲーションボタンの更新
function updateDateNav() {
  if (!availableDates || availableDates.length === 0 || !currentDate) {
    if (dateNavControls) dateNavControls.classList.add('hidden');
    if (bottomDateNav) bottomDateNav.classList.add('hidden');
    return;
  }

  if (dateNavControls) dateNavControls.classList.remove('hidden');
  if (bottomDateNav) bottomDateNav.classList.remove('hidden');

  const dateStrings = availableDates.map(d => d.article_date);
  const currIdx = dateStrings.indexOf(currentDate);

  // availableDatesは降順（新しい順）なので：
  // 前日（1つ古い日付）は currIdx + 1
  // 翌日（1つ新しい日付）は currIdx - 1
  const prevDate = currIdx !== -1 && currIdx < dateStrings.length - 1 ? dateStrings[currIdx + 1] : null;
  const nextDate = currIdx > 0 ? dateStrings[currIdx - 1] : null;

  // 前日ボタン
  [prevDateBtn, bottomPrevDateBtn].forEach(btn => {
    if (!btn) return;
    if (prevDate) {
      btn.disabled = false;
      btn.onclick = () => selectDate(prevDate);
    } else {
      btn.disabled = true;
      btn.onclick = null;
    }
  });

  if (bottomPrevDateLabel) {
    bottomPrevDateLabel.textContent = prevDate ? `前日 (${formatShortDate(prevDate)})` : '前日なし';
  }

  // 翌日ボタン
  [nextDateBtn, bottomNextDateBtn].forEach(btn => {
    if (!btn) return;
    if (nextDate) {
      btn.disabled = false;
      btn.onclick = () => selectDate(nextDate);
    } else {
      btn.disabled = true;
      btn.onclick = null;
    }
  });

  if (bottomNextDateLabel) {
    bottomNextDateLabel.textContent = nextDate ? `翌日 (${formatShortDate(nextDate)})` : '翌日なし';
  }
}

function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parseInt(parts[1], 10)}/${parseInt(parts[2], 10)}`;
  }
  return dateStr;
}

// 記事カード1枚のHTML生成
function renderArticleCard(a) {
  const catClass = hasOwn(categoryBadgeClasses, a.category) ? categoryBadgeClasses[a.category] : categoryBadgeClasses['地域・一般'];
  
  const rawSummary = a.summary || '';
  const summaryPoints = rawSummary
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .map(line => line.replace(/^[・\-\*]\s*/, ''));

  const summaryHtml = summaryPoints.map(point => `
    <li class="flex items-start gap-2 text-slate-700 text-xs sm:text-sm leading-relaxed">
      <span class="text-orange-500 font-bold shrink-0 mt-0.5">•</span>
      <span>${escapeHtml(point)}</span>
    </li>
  `).join('');

  const isAi = a.summary_type === 'ai';
  const isFeatured = Boolean(a.is_featured);
  const relatedCount = Array.isArray(a.related_articles) ? a.related_articles.length : 0;

  const cardBorderClass = isFeatured
    ? 'border-orange-300 ring-1 ring-orange-200/70 bg-gradient-to-b from-orange-50/25 to-white'
    : 'border-slate-200/80 bg-white';

  return `
    <article class="${cardBorderClass} rounded-2xl border p-5 shadow-sm hover:shadow-md transition-all space-y-4">
      
      <!-- 上部メタ情報 -->
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex flex-wrap items-center gap-1.5">
          ${isFeatured ? `
            <span class="px-2.5 py-0.5 rounded-full bg-gradient-to-r from-orange-500 to-amber-500 text-white text-[11px] font-bold shadow-sm flex items-center gap-1">
              🔥 注目ピックアップ
            </span>
          ` : ''}
          ${relatedCount >= 1 ? `
            <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-bold">
              📰 ${1 + relatedCount}社が報道
            </span>
          ` : ''}
          <span class="px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${catClass}">
            ${escapeHtml(a.category)}
          </span>
          <span class="font-medium text-slate-600 flex items-center gap-1">
            <i data-lucide="newspaper" class="w-3 h-3 text-slate-400"></i>
            ${escapeHtml(a.source || '配信元')}
          </span>
        </div>
        <span class="text-slate-400 text-[11px] font-en flex items-center gap-1 font-medium">
          <i data-lucide="clock" class="w-3 h-3 text-slate-400"></i>
          ${escapeHtml(a.published_at || '')}
        </span>
      </div>

      <!-- 記事タイトル -->
      <a href="${safeUrl(a.url)}" target="_blank" rel="noopener noreferrer" class="block group/title">
        <h3 class="text-base sm:text-lg font-bold leading-snug group-hover/title:text-orange-600 hover:underline decoration-orange-400 underline-offset-4 transition-colors">
          ${escapeHtml(a.title)}
        </h3>
      </a>

      <!-- 30秒要約ボックス -->
      <div class="summary-box p-4 rounded-xl space-y-2">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold text-orange-950 flex items-center gap-1.5 tracking-tight">
            <i data-lucide="zap" class="w-3.5 h-3.5 text-orange-600 fill-orange-500"></i>
            さっと読める要約ポイント
          </span>
          ${isAi ? `
            <span class="text-[10px] font-semibold px-2 py-0.5 bg-gradient-to-r from-purple-100 to-indigo-100 text-indigo-700 rounded-full border border-indigo-200 flex items-center gap-1">
              ✨ AI要約
            </span>
          ` : `
            <span class="text-[10px] text-slate-400 font-en">SUMMARY</span>
          `}
        </div>
        <ul class="space-y-2 pl-1">
          ${summaryHtml}
        </ul>
      </div>

      <!-- 関連報道（同一トピック）のアコーディオン -->
      ${a.related_articles && a.related_articles.length > 0 ? `
        <div class="pt-3 border-t border-slate-100">
          <button 
            type="button"
            class="related-toggle-btn w-full flex items-center justify-between py-2 px-3.5 rounded-xl bg-orange-50/70 hover:bg-orange-100/80 border border-orange-200/70 text-xs text-orange-950 font-medium transition-all group"
          >
            <span class="flex items-center gap-2">
              <span class="flex items-center justify-center w-5 h-5 rounded-md bg-orange-200 text-orange-800 text-[10px] font-bold font-en">
                +${a.related_articles.length}
              </span>
              <span class="font-bold">他 ${a.related_articles.length} 社の同一トピック報道（${a.related_articles.map(r => escapeHtml(r.source)).slice(0, 3).join(', ')}${a.related_articles.length > 3 ? ' 等' : ''}）</span>
            </span>
            <span class="text-[11px] text-orange-700 font-semibold flex items-center gap-1">
              <span class="toggle-label">開く</span>
              <i data-lucide="chevron-down" class="w-3.5 h-3.5 transition-transform duration-200 chevron-icon"></i>
            </span>
          </button>
          <div class="related-articles-list hidden space-y-2 mt-2.5 pt-1 px-1">
            ${a.related_articles.map(r => `
              <a 
                href="${safeUrl(r.url)}" 
                target="_blank" 
                rel="noopener noreferrer" 
                class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 hover:bg-orange-50 border border-slate-200/60 hover:border-orange-200 transition-all text-xs group/item"
              >
                <div class="flex items-center gap-2 min-w-0 pr-2">
                  <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 text-[10px] font-semibold shrink-0">
                    ${escapeHtml(r.source || '配信元')}
                  </span>
                  <span class="text-slate-700 group-hover/item:text-orange-600 font-medium truncate">
                    ${escapeHtml(r.title)}
                  </span>
                </div>
                <span class="text-[11px] text-slate-400 group-hover/item:text-orange-600 shrink-0 flex items-center gap-0.5 font-medium">
                  <span>元記事</span>
                  <i data-lucide="arrow-up-right" class="w-3 h-3"></i>
                </span>
              </a>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <!-- 下部アクション: 元記事リンク -->
      <div class="flex items-center justify-between pt-1">
        <div class="text-[11px] text-slate-400">
          公式メディアで全文・写真を確認
        </div>
        <a 
          href="${safeUrl(a.url)}" 
          target="_blank" 
          rel="noopener noreferrer" 
          class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-orange-600 active:scale-95 text-white transition-all shadow-sm hover:shadow"
        >
          <span>元記事を読む</span>
          <i data-lucide="arrow-up-right" class="w-3.5 h-3.5"></i>
        </a>
      </div>

    </article>
  `;
}

// 関連報道アコーディオンの開閉
function toggleRelated(btn) {
  const container = btn.nextElementSibling;
  const chevron = btn.querySelector('.chevron-icon');
  const label = btn.querySelector('.toggle-label');
  if (!container) return;
  const isHidden = container.classList.contains('hidden');
  
  if (isHidden) {
    container.classList.remove('hidden');
    if (chevron) chevron.classList.add('rotate-180');
    if (label) label.textContent = '閉じる';
  } else {
    container.classList.add('hidden');
    if (chevron) chevron.classList.remove('rotate-180');
    if (label) label.textContent = '開く';
  }
}

function hasOwn(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function isValidDateString(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(n => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function formatDisplayDate(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[0]}年${parseInt(parts[1], 10)}月${parseInt(parts[2], 10)}日`;
  }
  return dateStr;
}

function isTodayDate(dateStr) {
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, '0');
  const d = String(today.getDate()).padStart(2, '0');
  return dateStr === `${y}-${m}-${d}`;
}

function normalizeHttpUrl(url, opts = {}) {
  const { httpsOnly = false, allowedHosts = null } = opts;
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const allowedProtocols = httpsOnly ? ['https:'] : ['http:', 'https:'];
    if (!allowedProtocols.includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (Array.isArray(allowedHosts) && !allowedHosts.includes(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch (e) {
    return null;
  }
}

function safeUrl(url) {
  const normalized = normalizeHttpUrl(url);
  return normalized ? escapeHtml(normalized) : '#';
}

function safeThumbnailUrl(url) {
  const normalized = normalizeHttpUrl(url, { httpsOnly: true, allowedHosts: ['i.ytimg.com'] });
  return normalized ? escapeHtml(normalized) : '';
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
    .replace(/`/g, '&#96;');
}

})();
