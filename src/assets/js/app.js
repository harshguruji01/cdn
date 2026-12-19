/* HarshGuruJi CDN — catalog, filters and application/version pages */
(function () {
  'use strict';

  var PLATFORM_META = {
    android: { label: 'Android', icon: '🤖' },
    windows: { label: 'Windows', icon: '🪟' },
    macos: { label: 'macOS', icon: '🍎' },
    linux: { label: 'Linux', icon: '🐧' },
    ios: { label: 'iOS', icon: '📱' },
    web: { label: 'Web', icon: '🌐' }
  };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function formatDate(s) {
    if (!s) return '—';
    var d = new Date(s + (s.length === 10 ? 'T00:00:00Z' : ''));
    if (isNaN(d.getTime())) return s;
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function platformInfo(key) {
    return PLATFORM_META[key] || { label: key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Package', icon: '📦' };
  }

  var toastTimer = null;
  function showToast(msg, isError) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('error', !!isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2600);
  }

  function copyText(text, okMessage) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast(okMessage || 'Copied to clipboard');
      } catch (e) { showToast('Could not copy. Select the text manually.', true); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { showToast(okMessage || 'Copied to clipboard'); }, fallback);
    } else fallback();
  }

  /** Direct URLs in catalog are canonical; on localhost map them to relative paths for testing. */
  function localUrl(url) {
    try {
      var u = new URL(url, location.href);
      var local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
      if (local && window.__CDN_CATALOG_BASE__) {
        var baseHost = new URL(window.__CDN_CATALOG_BASE__).hostname;
        if (u.hostname === baseHost) return u.pathname;
      }
      return url;
    } catch (e) { return url; }
  }

  function showLoading(mount, text) {
    mount.innerHTML = '<div class="loading-block">' + esc(text || 'Loading releases…') + '</div>';
  }
  function showLoadError(mount, err) {
    mount.innerHTML = '<div class="error-block"><h2>Could not load the release catalog</h2><p>' +
      esc(err && err.message ? err.message : 'Network error') +
      '</p><button type="button" class="btn btn-outline" id="retry-load">Retry</button></div>';
    var retry = $('#retry-load', mount);
    if (retry) retry.addEventListener('click', function () { location.reload(); });
  }

  var catalogPromise = null;
  function loadCatalog() {
    if (!catalogPromise) {
      catalogPromise = fetch('/catalog.json', { cache: 'no-store' }).then(function (res) {
        if (!res.ok) throw new Error('Server returned HTTP ' + res.status);
        return res.json();
      }).then(function (data) {
        window.__CDN_CATALOG_BASE__ = data.cdnBaseUrl || '';
        return data;
      });
      catalogPromise.catch(function () { catalogPromise = null; });
    }
    return catalogPromise;
  }

  // ============================================================
  // Home page
  // ============================================================
  function initHome() {
    var grid = $('#app-grid');
    var empty = $('#empty-state');
    var countEl = $('#result-count');
    var searchInput = $('#search-input');
    var clearBtn = $('#search-clear');
    var catWrap = $('#category-chips');
    var platWrap = $('#platform-filters');
    var statsEl = $('#hero-stats');
    var state = { search: '', category: 'All', platform: 'All' };

    try {
      var params = new URLSearchParams(location.search);
      if (params.get('q')) state.search = params.get('q');
      if (params.get('category')) state.category = params.get('category');
      if (params.get('platform')) state.platform = params.get('platform');
    } catch (e) {}

    if (searchInput) searchInput.value = state.search;
    if (grid) {
      var sk = '';
      for (var i = 0; i < 6; i++) sk += '<div class="skeleton-card" aria-hidden="true"></div>';
      grid.innerHTML = sk;
    }

    loadCatalog().then(function (data) {
      var apps = data.apps || [];
      var categories = [];
      var platforms = [];
      apps.forEach(function (app) {
        if (categories.indexOf(app.category) === -1) categories.push(app.category);
        (app.versions || []).forEach(function (v) {
          (v.packages || []).forEach(function (p) {
            if (platforms.indexOf(p.platform) === -1) platforms.push(p.platform);
          });
        });
      });
      categories.sort();
      platforms.sort(function (a, b) { return Object.keys(PLATFORM_META).indexOf(a) - Object.keys(PLATFORM_META).indexOf(b); });
      if (state.category !== 'All' && categories.indexOf(state.category) === -1) state.category = 'All';
      if (state.platform !== 'All' && platforms.indexOf(state.platform) === -1) state.platform = 'All';

      function renderStats() {
        if (!statsEl) return;
        var pkgCount = 0;
        apps.forEach(function (a) { pkgCount += Number(a.packageCount) || 0; });
        statsEl.innerHTML =
          '<span class="stat-pill"><strong>' + apps.length + '</strong> ' + (apps.length === 1 ? 'release' : 'releases') + '</span>' +
          '<span class="stat-pill"><strong>' + pkgCount + '</strong> verified package' + (pkgCount === 1 ? '' : 's') + '</span>' +
          '<span class="stat-pill"><strong>' + platforms.length + '</strong> platform' + (platforms.length === 1 ? '' : 's') + '</span>' +
          '<span class="stat-pill"><strong>SHA-256</strong> checked</span>';
      }

      function renderFilters() {
        var catHtml = '<button type="button" class="chip' + (state.category === 'All' ? ' active' : '') + '" data-category="All">All <span class="count">' + apps.length + '</span></button>';
        categories.forEach(function (cat) {
          var n = apps.filter(function (a) { return a.category === cat; }).length;
          catHtml += '<button type="button" class="chip' + (state.category === cat ? ' active' : '') + '" data-category="' + esc(cat) + '">' + esc(cat.charAt(0).toUpperCase() + cat.slice(1)) + ' <span class="count">' + n + '</span></button>';
        });
        if (catWrap) catWrap.innerHTML = catHtml;

        var platHtml = '<button type="button" class="chip' + (state.platform === 'All' ? ' active' : '') + '" data-platform="All">All platforms</button>';
        platforms.forEach(function (p) {
          var meta = platformInfo(p);
          var n = apps.filter(function (a) {
            return (a.versions || []).some(function (v) { return (v.packages || []).some(function (pk) { return pk.platform === p; }); });
          }).length;
          platHtml += '<button type="button" class="chip' + (state.platform === p ? ' active' : '') + '" data-platform="' + esc(p) + '">' + meta.icon + ' ' + esc(meta.label) + ' <span class="count">' + n + '</span></button>';
        });
        if (platWrap) platWrap.innerHTML = platHtml;
      }

      function matches(app) {
        if (state.category !== 'All' && app.category !== state.category) return false;
        var pkgs = [];
        (app.versions || []).forEach(function (v) { pkgs = pkgs.concat(v.packages || []); });
        if (state.platform !== 'All' && !pkgs.some(function (p) { return p.platform === state.platform; })) return false;
        var q = state.search.trim().toLowerCase();
        if (!q) return true;
        var haystack = [app.name, app.developer, app.description, app.category, app.type, (app.tags || []).join(' ')]
          .concat(pkgs.map(function (p) { return p.platform + ' ' + p.platformLabel + ' ' + p.architecture + ' ' + p.filename; }))
          .join(' ').toLowerCase();
        return haystack.indexOf(q) !== -1;
      }

      function cardHtml(app) {
        var latest = (app.versions || []).filter(function (v) { return v.version === app.latestVersion; })[0] || (app.versions || [])[0];
        var pkgs = latest ? latest.packages || [] : [];
        var icon = localUrl(app.icon);
        var typeLabel = app.type === 'game' ? 'Game' : 'App';
        var platBadges = (app.platforms || []).map(function (p) {
          var meta = platformInfo(p);
          return '<span class="platform-mini">' + meta.icon + ' ' + esc(meta.label) + '</span>';
        }).join('');
        return '<article class="app-card">' +
          '<div class="app-card-top">' +
            '<img class="app-icon" src="' + esc(icon) + '" alt="' + esc(app.name) + ' icon" width="58" height="58" loading="lazy">' +
            '<div><h3 class="app-name"><a href="' + esc(app.appPagePath) + '">' + esc(app.name) + '</a></h3>' +
            '<p class="app-dev">by ' + esc(app.developer || 'HarshGuruJi') + '</p></div>' +
          '</div>' +
          '<div class="badge-row">' +
            '<span class="badge type-' + esc(app.type) + '">' + typeLabel + '</span>' +
            '<span class="badge">' + esc(app.category) + '</span>' +
            '<span class="badge latest">v' + esc(app.latestVersion || '1.0.0') + '</span>' +
          '</div>' +
          '<p class="app-desc">' + esc(app.description || '') + '</p>' +
          '<div class="app-meta">' +
            '<div class="meta-box"><span class="meta-label">Latest version</span><span class="meta-value">v' + esc(app.latestVersion || '—') + '</span></div>' +
            '<div class="meta-box"><span class="meta-label">Size</span><span class="meta-value">' + esc(formatBytes(app.latestSize || (pkgs[0] && pkgs[0].size) || 0)) + '</span></div>' +
            '<div class="meta-box"><span class="meta-label">Updated</span><span class="meta-value">' + esc(formatDate(app.updatedAt)) + '</span></div>' +
            '<div class="meta-box"><span class="meta-label">Packages</span><span class="meta-value">' + (Number(app.packageCount) || pkgs.length) + ' file' + ((Number(app.packageCount) || pkgs.length) === 1 ? '' : 's') + '</span></div>' +
          '</div>' +
          '<div class="app-card-footer"><div class="platform-list">' + platBadges + '</div>' +
            '<a class="card-link" href="' + esc(app.appPagePath) + '">View release <span aria-hidden="true">→</span></a></div>' +
        '</article>';
      }

      function render() {
        renderFilters();
        var list = apps.filter(matches);
        list.sort(function (a, b) {
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || String(a.name).localeCompare(String(b.name));
        });
        if (countEl) countEl.textContent = 'Showing ' + list.length + ' of ' + apps.length + ' release' + (apps.length === 1 ? '' : 's');
        if (grid) grid.innerHTML = list.map(cardHtml).join('');
        if (empty) empty.hidden = list.length !== 0;
        if (grid) grid.hidden = list.length === 0;
        if (clearBtn) clearBtn.hidden = !state.search;
      }

      renderStats();
      render();
      if (typeof Search !== 'undefined' && Search) { /* no-op */ }

      if (searchInput) searchInput.addEventListener('input', function () {
        state.search = searchInput.value;
        render();
      });
      if (clearBtn) clearBtn.addEventListener('click', function () {
        state.search = '';
        if (searchInput) { searchInput.value = ''; searchInput.focus(); }
        render();
      });
      if (catWrap) catWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-category]');
        if (!btn) return;
        state.category = btn.getAttribute('data-category');
        render();
      });
      if (platWrap) platWrap.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-platform]');
        if (!btn) return;
        state.platform = btn.getAttribute('data-platform');
        render();
      });
      var resetBtn = $('#reset-filters');
      if (resetBtn) resetBtn.addEventListener('click', function () {
        state.search = ''; state.category = 'All'; state.platform = 'All';
        if (searchInput) searchInput.value = '';
        render();
      });
    }).catch(function (err) {
      if (grid) grid.innerHTML = '';
      if (grid) { var b = document.createElement('div'); b.className = 'error-block'; b.innerHTML = '<h2>Could not load the release catalog</h2><p>' + esc(err.message || 'Network error') + '</p><button type="button" class="btn btn-outline" onclick="location.reload()">Retry</button>'; grid.appendChild(b); }
      if (empty) empty.hidden = true;
      if (countEl) countEl.textContent = '';
    });
  }

  // ============================================================
  // Application / version detail page
  // ============================================================
  function initDetail() {
    var mount = $('#app-detail');
    if (!mount) return;
    var m = /^\/apps\/([^/]+)\/(?:([^/]+)\/)?$/.exec(location.pathname);
    var pageCtx = window.__CDN_PAGE__ || {};
    var appId = pageCtx.appId || (m ? decodeURIComponent(m[1]) : '');
    var versionParam = pageCtx.version || (m && m[2] ? decodeURIComponent(m[2]) : null);

    showLoading(mount, 'Loading release details…');
    loadCatalog().then(function (data) {
      var app = (data.apps || []).filter(function (a) { return a.id === appId; })[0];
      if (!app) return renderNotFound(mount, 'Application not found', 'This application is not published on HarshGuruJi CDN.');
      var version = versionParam
        ? (app.versions || []).filter(function (v) { return v.version === versionParam; })[0]
        : ((app.versions || []).filter(function (v) { return v.latest === true; })[0] || (app.versions || [])[0]);
      if (!version) return renderNotFound(mount, 'Release not found', 'Version ' + versionParam + ' of ' + app.name + ' is not published.');
      var pre = $('.prerender');
      if (pre) pre.hidden = true;

      var icon = localUrl(app.icon);
      var pkgs = version.packages || [];
      var typeLabel = app.type === 'game' ? 'Game' : 'Application';
      var latestVersion = app.latestVersion;
      var versionOptions = (app.versions || []).map(function (v) {
        return '<option value="' + esc(v.pagePath) + '"' + (v.version === version.version ? ' selected' : '') + '>v' + esc(v.version) + (v.latest ? ' — Latest' : '') + ' · ' + esc(formatDate(v.releaseDate)) + '</option>';
      }).join('');

      var pkgHtml = pkgs.map(function (p) {
        var meta = platformInfo(p.platform);
        var directHref = localUrl(p.directDownloadUrl);
        var facts = [
          '<span class="badge">' + esc(p.architecture === 'universal' ? 'Universal' : p.architecture) + '</span>',
          '<span class="badge">' + esc(p.sizeLabel || formatBytes(p.size)) + '</span>'
        ];
        if (p.minimumOs) facts.push('<span class="badge">Requires ' + esc(p.minimumOs) + '</span>');
        facts.push('<span class="badge">' + esc(String(p.storage || 'cdn').toUpperCase()) + '</span>');
        facts.push('<span class="badge latest">✓ Checksum verified</span>');
        return '<div class="pkg-card">' +
          '<div class="pkg-top">' +
            '<div><div class="pkg-platform">' + meta.icon + ' ' + esc(meta.label) + ' <span class="badge">' + esc(p.platformKey) + '</span></div>' +
            '<div class="pkg-file">' + esc(p.filename) + '</div></div>' +
            '<a class="btn btn-primary" href="' + esc(directHref) + '" download="' + esc(p.filename) + '" rel="noopener">⬇ Download <span aria-hidden="true">·</span> ' + esc(p.sizeLabel || formatBytes(p.size)) + '</a>' +
          '</div>' +
          '<div class="pkg-facts">' + facts.join('') + '</div>' +
          '<div class="checksum-row"><code class="checksum" title="SHA-256">' + esc(p.sha256) + '</code>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-copy="' + esc(p.sha256) + '" data-copy-msg="SHA-256 copied">Copy SHA-256</button>' +
            '<button type="button" class="btn btn-ghost btn-sm" data-copy="' + esc(p.directDownloadUrl) + '" data-copy-msg="Direct-download URL copied">Copy URL</button></div>' +
          '<p class="mini-note">Direct URL for GuruStore: <a href="' + esc(directHref) + '">' + esc(p.directDownloadUrl) + '</a></p>' +
        '</div>';
      }).join('');

      var screenshots = app.screenshots || [];
      var ssHtml = screenshots.length ? '<section class="panel"><h2 class="panel-title">Screenshots</h2><div class="screenshots">' +
        screenshots.map(function (src, i) {
          return '<button type="button" class="screenshot-btn" data-full="' + esc(localUrl(src)) + '" aria-label="Open ' + esc(app.name) + ' screenshot ' + (i + 1) + '"><img src="' + esc(localUrl(src)) + '" alt="' + esc(app.name) + ' screenshot ' + (i + 1) + '" loading="lazy"></button>';
        }).join('') + '</div></section>' : '';

      var changelog = (version.changelog || []).map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('');
      var historyHtml = (app.versions || []).map(function (v) {
        return '<div class="version-item"><div><strong>v' + esc(v.version) + (v.latest ? ' <span class="badge latest">Latest</span>' : '') + '</strong>' +
          '<small>' + esc(formatDate(v.releaseDate)) + ' · ' + (v.packages || []).length + ' package' + ((v.packages || []).length === 1 ? '' : 's') + '</small></div>' +
          '<div class="version-links">' +
            (v.version === version.version ? '<span class="badge latest">Viewing</span>' : '<a class="btn btn-ghost btn-sm" href="' + esc(v.pagePath) + '">View</a>') +
            (v.packages && v.packages[0] ? '<a class="btn btn-outline btn-sm" href="' + esc(localUrl(v.packages[0].directDownloadUrl)) + '" download="' + esc(v.packages[0].filename) + '">Download</a>' : '') +
          '</div></div>';
      }).join('');

      var platforms = (app.platforms || []).map(function (p) { return platformInfo(p).icon + ' ' + platformInfo(p).label; }).join(' · ');
      var storeLink = app.guruStoreUrl
        ? '<a class="btn btn-outline" href="' + esc(app.guruStoreUrl) + '" target="_blank" rel="noopener noreferrer">View on GuruStore <span aria-hidden="true">↗</span></a>'
        : '';

      mount.innerHTML =
        '<nav class="breadcrumb" aria-label="Breadcrumb"><a href="/">Home</a><span aria-hidden="true">/</span><a href="/#apps">Apps &amp; Games</a><span aria-hidden="true">/</span>' +
          (versionParam ? '<a href="' + esc(app.appPagePath) + '">' + esc(app.name) + '</a><span aria-hidden="true">/</span><span>v' + esc(version.version) + '</span>' : '<span>' + esc(app.name) + '</span>') +
        '</nav>' +
        '<section class="detail-hero">' +
          '<div class="panel">' +
            '<div class="detail-head">' +
              '<img class="detail-icon" src="' + esc(icon) + '" alt="' + esc(app.name) + ' icon" width="92" height="92">' +
              '<div style="min-width:0;flex:1">' +
                '<h1>' + esc(app.name) + '</h1>' +
                '<p class="detail-dev">by ' + esc(app.developer || 'HarshGuruJi') + ' · ' + esc(typeLabel) + ' · ' + esc(app.category) + '</p>' +
                '<div class="badge-row">' +
                  '<span class="badge type-' + esc(app.type) + '">' + typeLabel + '</span>' +
                  '<span class="badge latest">Latest v' + esc(app.latestVersion) + '</span>' +
                  '<span class="badge">Viewing v' + esc(version.version) + '</span>' +
                  '<span class="badge">Updated ' + esc(formatDate(version.releaseDate)) + '</span>' +
                '</div>' +
              '</div>' +
            '</div>' +
            '<p class="detail-desc">' + esc(app.description || '') + '</p>' +
            '<div class="detail-actions">' +
              (versionParam ? '<a class="btn btn-outline" href="' + esc(app.appPagePath) + '">View latest release (v' + esc(latestVersion) + ')</a>' : '') +
              storeLink +
            '</div>' +
          '</div>' +
          '<aside class="panel">' +
            '<h2 class="panel-title">Release versions</h2>' +
            '<label class="sr-only" for="version-select">Choose version</label>' +
            '<select id="version-select" class="version-select">' + versionOptions + '</select>' +
            '<div class="side-info" style="margin-top:14px">' +
              '<div class="info-row"><span>Application ID</span><span>' + esc(app.id) + '</span></div>' +
              '<div class="info-row"><span>Developer</span><span>' + esc(app.developer || 'HarshGuruJi') + '</span></div>' +
              '<div class="info-row"><span>Latest version</span><span>v' + esc(app.latestVersion) + '</span></div>' +
              '<div class="info-row"><span>Release date</span><span>' + esc(formatDate(version.releaseDate)) + '</span></div>' +
              '<div class="info-row"><span>Platforms</span><span>' + esc(platforms || '—') + '</span></div>' +
              '<div class="info-row"><span>Packages</span><span>' + pkgs.length + ' in this release</span></div>' +
            '</div>' +
          '</aside>' +
        '</section>' +
        '<div class="detail-grid">' +
          '<div class="stack">' +
            ssHtml +
            '<section class="panel">' +
              '<h2 class="panel-title">Download v' + esc(version.version) + ' <span class="badge latest">' + pkgs.length + ' package' + (pkgs.length === 1 ? '' : 's') + '</span></h2>' +
              '<div class="pkg-list">' + pkgHtml + '</div>' +
              '<p class="mini-note" style="margin-top:12px">Downloads start only after you choose a package button. Files are served directly from the CDN with the original filename — no landing page in between.</p>' +
            '</section>' +
            '<section class="panel"><h2 class="panel-title">Changelog — v' + esc(version.version) + '</h2><ul class="changelog">' + changelog + '</ul></section>' +
          '</div>' +
          '<div class="stack">' +
            (app.guruStoreUrl ? '<section class="panel"><h2 class="panel-title">GuruStore</h2><p class="mini-note" style="margin-bottom:10px">This release is listed on GuruStore. Use the direct-download URL above when updating the listing.</p><a class="btn btn-outline" style="width:100%" href="' + esc(app.guruStoreUrl) + '" target="_blank" rel="noopener noreferrer">Open GuruStore listing <span aria-hidden="true">↗</span></a></section>' : '') +
            '<section class="panel"><h2 class="panel-title">Version history</h2><div class="version-history">' + historyHtml + '</div></section>' +
            '<section class="panel"><h2 class="panel-title">Verify your download</h2><p class="mini-note">Compare the SHA-256 checksum of the downloaded file with the checksum shown on the package card. Published files are immutable — updates are released under a new version number.</p></section>' +
          '</div>' +
        '</div>';

      var sel = $('#version-select', mount);
      if (sel) sel.addEventListener('change', function () {
        if (sel.value) location.href = sel.value;
      });
      mount.addEventListener('click', function (e) {
        var copyBtn = e.target.closest('[data-copy]');
        if (copyBtn) {
          e.preventDefault();
          copyText(copyBtn.getAttribute('data-copy'), copyBtn.getAttribute('data-copy-msg') || 'Copied');
          return;
        }
        var ssBtn = e.target.closest('.screenshot-btn');
        if (ssBtn) openLightbox(ssBtn.getAttribute('data-full'));
      });
    }).catch(function (err) {
      showLoadError(mount, err);
    });

    var lb = $('#lightbox');
    if (lb) {
      lb.addEventListener('click', function (e) {
        if (e.target === lb || e.target.classList.contains('lightbox-close')) closeLightbox();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeLightbox();
    });
  }

  function openLightbox(src) {
    var lb = $('#lightbox');
    if (!lb || !src) return;
    var img = $('img', lb);
    if (img) { img.src = src; img.alt = 'Screenshot preview'; }
    lb.hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeLightbox() {
    var lb = $('#lightbox');
    if (!lb || lb.hidden) return;
    lb.hidden = true;
    document.body.style.overflow = '';
  }

  function renderNotFound(mount, title, text) {
    var pre = $('.prerender');
    if (pre) pre.hidden = true;
    mount.innerHTML = '<div class="error-block" style="margin-top:20px"><h1 style="margin:0 0 8px;font-size:1.5rem">' + esc(title) + '</h1><p>' + esc(text) + '</p>' +
      '<a class="btn btn-primary" href="/">Browse all downloads</a></div>';
  }

  // ============================================================
  // Boot
  // ============================================================
  function boot() {
    $$('#year').forEach(function (el) { el.textContent = String(new Date().getFullYear()); });
    var page = document.body.getAttribute('data-page');
    if (page === 'home') initHome();
    else if (page === 'app') initDetail();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
