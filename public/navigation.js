// =============================================================================
// Clinical Light app shell + shared helpers (window.CL)
// -----------------------------------------------------------------------------
// Renders the topbar into [data-shell="topbar"] and the tool-scoped sidebar into
// [data-shell="sidebar"]. Set data-nav-tool="proficiency|rhspars" on <body>.
// Legacy pages with #navigationItems still get a plain item list.
// =============================================================================
(function () {
    'use strict';

    const TOOLS = {
        proficiency: { name: 'Proficiency Score Tool', short: 'Proficiency', home: 'home.html', icon: 'ti-clipboard-check', tone: '', desc: 'FP provider competence scoring' },
        rhspars: { name: 'RH SPARS Tool', short: 'RH SPARS', home: 'rhspars-home.html', icon: 'ti-file-analytics', tone: 'teal', desc: 'Integrated RH support supervision' }
    };

    // Pages that should highlight a parent nav entry
    const ACTIVE_ALIASES = {
        'assessment.html': 'home.html',
        'view-assessment.html': 'home.html',
        'health-worker-performance.html': 'health-workers.html',
        'rhspars-assessment.html': 'rhspars-home.html',
        'rhspars-view.html': 'rhspars-history.html'
    };

    const BRAND_LOGO = '<img class="cl-brand-logo" src="moh-logo-128.png" alt="Ministry of Health, Republic of Uganda" width="40" height="40">';

    // ---------------------------------------------------------------- helpers
    const esc = (v) => String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    function token() { return localStorage.getItem('token'); }

    function currentUser() {
        try { return JSON.parse(localStorage.getItem('user') || '{}') || {}; } catch (e) { return {}; }
    }

    function initials(name) {
        name = String(name || '').trim();
        if (!name) return '?';
        if (name.includes('@')) return name.slice(0, 2).toUpperCase();
        return name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    }

    async function api(path, opts) {
        opts = opts || {};
        const headers = Object.assign({ 'Authorization': 'Bearer ' + token() }, opts.headers || {});
        let body = opts.body;
        if (body && typeof body === 'object' && !(body instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        const res = await fetch(path, Object.assign({}, opts, { headers, body }));
        if (res.status === 401) { logout(); throw new Error('Session expired'); }
        const ct = res.headers.get('content-type') || '';
        const data = ct.includes('application/json') ? await res.json() : await res.text();
        if (!res.ok) {
            const msg = (data && data.error) || (typeof data === 'string' && data) || ('Request failed (' + res.status + ')');
            throw new Error(msg);
        }
        return data;
    }

    // Two scoring schemes. RH SPARS pages (<body data-nav-tool="rhspars">) use the RH SPARS bands;
    // everything else uses the FP proficiency bands.
    //   proficiency (handlers/scoring.go): Proficient >90 / Competent 70–90 / Not Acceptable <70
    //   rhspars (RHSParsLevelFromPercentage): Good 80–100 / Average 51–79 / Below Acceptable <=50
    function scoringScheme() {
        return document.body && document.body.getAttribute('data-nav-tool') === 'rhspars' ? 'rhspars' : 'proficiency';
    }
    function tone(pct, scheme) {
        pct = Number(pct) || 0;
        if ((scheme || scoringScheme()) === 'rhspars') {
            if (pct >= 80) return { key: 'good', label: 'Good', color: '#127A4E', bg: '#E6F4EC' };
            if (pct > 50) return { key: 'warn', label: 'Average', color: '#A15C07', bar: '#C27A12', bg: '#FDF1DC' };
            return { key: 'bad', label: 'Below Acceptable', color: '#B42318', bg: '#FDECEA' };
        }
        if (pct > 90) return { key: 'good', label: 'Proficient', color: '#127A4E', bg: '#E6F4EC' };
        if (pct >= 70) return { key: 'warn', label: 'Competent', color: '#A15C07', bar: '#C27A12', bg: '#FDF1DC' };
        return { key: 'bad', label: 'Not Acceptable', color: '#B42318', bg: '#FDECEA' };
    }
    function levelKey(level) {
        if (level === 'Proficient' || level === 'Good') return 'good';
        if (level === 'Competent' || level === 'Average') return 'warn';
        return 'bad';
    }
    function levelPill(level, sm) {
        if (!level) return '<span class="cl-pill nodot">—</span>';
        return '<span class="cl-pill ' + levelKey(level) + (sm ? ' sm' : '') + '">' + esc(level) + '</span>';
    }
    function pctPill(pct, sm) { return levelPill(tone(pct).label, sm); }
    function scoreBar(pct, opts) {
        opts = opts || {};
        const p = Math.max(0, Math.min(100, Number(pct) || 0));
        const t = tone(p);
        return '<div class="cl-scoreline"><div class="cl-bar' + (opts.size ? ' ' + opts.size : '') + '"><span class="' + t.key + '" style="width:' + p.toFixed(1) + '%"></span></div>' +
            (opts.noValue ? '' : '<div class="v">' + p.toFixed(1) + '%</div>') + '</div>';
    }
    function fmtPct(v, d) { return v == null || isNaN(v) ? '—' : Number(v).toFixed(d == null ? 1 : d) + '%'; }
    function fmtNum(v) { return v == null || isNaN(v) ? '—' : Number(v).toLocaleString(); }
    function fmtDate(v) {
        if (!v) return '—';
        const d = new Date(v);
        if (isNaN(d)) return esc(v);
        return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
    }
    function fmtDateTime(v) {
        if (!v) return '—';
        const d = new Date(v);
        if (isNaN(d)) return esc(v);
        return d.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    function toast(message, kind) {
        let wrap = document.querySelector('.cl-toasts');
        if (!wrap) { wrap = document.createElement('div'); wrap.className = 'cl-toasts'; document.body.appendChild(wrap); }
        const icon = kind === 'bad' ? 'ti-alert-octagon' : kind === 'warn' ? 'ti-alert-triangle' : 'ti-circle-check';
        const el = document.createElement('div');
        el.className = 'cl-toast ' + (kind || 'good');
        el.innerHTML = '<i class="ti ' + icon + '"></i><div>' + esc(message) + '</div>';
        wrap.appendChild(el);
        setTimeout(() => { el.style.transition = 'opacity .2s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 220); }, 3600);
    }

    // Right-side drawer. CL.drawer({ eyebrow, title, head: html, body: html, foot: html, wide })
    function drawer(o) {
        closeDrawer();
        const bd = document.createElement('div');
        bd.className = 'cl-drawer-backdrop open';
        bd.id = 'clDrawer';
        bd.innerHTML =
            '<div class="cl-drawer' + (o.wide ? ' wide' : '') + '" role="dialog" aria-modal="true">' +
            '<div class="cl-drawer-head"><div class="top"><div class="cl-stack" style="gap:4px">' +
            (o.eyebrow ? '<div class="cl-crumb">' + esc(o.eyebrow) + '</div>' : '') +
            '<h2>' + esc(o.title || '') + '</h2></div>' +
            '<button class="cl-icon-btn" data-close aria-label="Close"><i class="ti ti-x"></i></button></div>' +
            (o.head || '') + '</div>' +
            '<div class="cl-drawer-body">' + (o.body || '') + '</div>' +
            '<div class="cl-drawer-foot">' + (o.foot || '<button class="cl-btn cl-btn-ghost" data-close>Close</button>') + '</div>' +
            '</div>';
        bd.addEventListener('click', (e) => { if (e.target === bd || e.target.closest('[data-close]')) closeDrawer(); });
        document.body.appendChild(bd);
        document.addEventListener('keydown', escClose);
        return bd.querySelector('.cl-drawer');
    }
    function escClose(e) { if (e.key === 'Escape') closeDrawer(); }
    function closeDrawer() {
        const el = document.getElementById('clDrawer');
        if (el) el.remove();
        document.removeEventListener('keydown', escClose);
    }

    function loading(text) { return '<div class="cl-loading"><span class="cl-spinner"></span>' + esc(text || 'Loading…') + '</div>'; }
    function empty(title, sub, icon) {
        return '<div class="cl-empty"><i class="ti ' + (icon || 'ti-inbox') + '"></i><b>' + esc(title || 'Nothing here yet') + '</b>' +
            (sub ? '<div>' + esc(sub) + '</div>' : '') + '</div>';
    }

    function downloadCSV(filename, rows) {
        const csv = rows.map(r => r.map(c => {
            const s = c == null ? '' : String(c);
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
    }

    // Role/scope subtitle for the topbar user block (cached per session)
    async function scopeLabel() {
        const cached = sessionStorage.getItem('cl_scope_label');
        if (cached) return cached;
        try {
            const d = await api('/api/user/admin-areas');
            let label = 'User';
            if (d.isAdmin) label = 'Administrator';
            else if (d.restrictions && d.restrictions.restrictionLevel) {
                const r = d.restrictions, lvl = r.restrictionLevel;
                const name = r[lvl + 'Name'];
                label = lvl.charAt(0).toUpperCase() + lvl.slice(1) + (name ? ' · ' + name : '');
            }
            sessionStorage.setItem('cl_scope_label', label);
            return label;
        } catch (e) { return 'Signed in'; }
    }

    // ---------------------------------------------------------------- shell
    function renderTopbar(el, tool, canSwitch) {
        const user = currentUser();
        const t = TOOLS[tool];
        let switcher = '';
        if (t) {
            if (canSwitch) {
                const items = Object.keys(TOOLS).map(k => {
                    const x = TOOLS[k];
                    return '<a href="' + x.home + '" class="' + (k === tool ? 'current' : '') + '" data-tool="' + k + '">' +
                        '<span class="ico ' + x.tone + '"><i class="ti ' + x.icon + '"></i></span>' +
                        '<span><b>' + esc(x.name) + '</b><small>' + esc(x.desc) + '</small></span></a>';
                }).join('');
                switcher = '<div class="cl-vsep"></div><div class="cl-tool-switch">' +
                    '<button type="button" class="cl-tool-pill" aria-haspopup="true"><span class="lbl">' + esc(t.name) + '</span><i class="ti ti-chevron-down"></i></button>' +
                    '<div class="cl-tool-menu">' + items +
                    '<div class="cl-divider" style="margin:6px 0"></div><a href="tools.html"><span class="ico"><i class="ti ti-layout-grid"></i></span><span><b>All tools</b><small>Back to tool selection</small></span></a>' +
                    '</div></div>';
            } else {
                switcher = '<div class="cl-vsep"></div><span class="cl-tool-pill static"><span class="lbl">' + esc(t.name) + '</span></span>';
            }
        }
        el.innerHTML =
            '<div class="cl-topbar-left">' +
            '<button type="button" class="cl-icon-btn cl-menu-btn" aria-label="Menu"><i class="ti ti-menu-2"></i></button>' +
            '<a class="cl-brand" href="tools.html">' + BRAND_LOGO +
            '<span class="cl-brand-text"><b>Ministry of Health</b><span>Integrated RH Tools</span></span></a>' +
            switcher + '</div>' +
            '<div class="cl-topbar-right">' +
            '<div class="cl-user"><span class="cl-avatar">' + esc(initials(user.name || user.email)) + '</span>' +
            '<span class="cl-user-text"><b>' + esc(user.name || user.email || 'Signed in') + '</b><span data-scope>…</span></span></div>' +
            '<button type="button" class="cl-btn cl-btn-ghost" data-logout><i class="ti ti-logout"></i><span class="d-none d-md-inline">Log out</span></button>' +
            '</div>';

        el.querySelector('[data-logout]').addEventListener('click', logout);
        const sw = el.querySelector('.cl-tool-switch');
        if (sw) {
            sw.querySelector('.cl-tool-pill').addEventListener('click', (e) => { e.stopPropagation(); sw.classList.toggle('open'); });
            document.addEventListener('click', () => sw.classList.remove('open'));
            sw.querySelectorAll('[data-tool]').forEach(a => a.addEventListener('click', () => sessionStorage.setItem('active_tool', a.dataset.tool)));
        }
        const mb = el.querySelector('.cl-menu-btn');
        mb.addEventListener('click', () => { const app = document.querySelector('.cl-app'); if (app) app.classList.toggle('nav-open'); });
        scopeLabel().then(l => { const s = el.querySelector('[data-scope]'); if (s) s.textContent = l; });
    }

    function renderSidebar(el, items, canSwitch) {
        const page = window.location.pathname.split('/').pop() || 'tools.html';
        const activeUrl = ACTIVE_ALIASES[page] || page;
        const link = (it) => '<a href="' + esc(it.url) + '" class="cl-nav-item' + (it.url === activeUrl ? ' active' : '') + '">' +
            '<i class="ti ' + esc(it.icon) + '"></i><span>' + esc(it.label) + '</span></a>';
        const work = items.filter(i => i.url !== 'tools.html' && (i.group || 'workspace') === 'workspace');
        const admin = items.filter(i => i.group === 'admin');
        let html = '';
        if (work.length) html += '<div class="cl-nav-label">Workspace</div>' + work.map(link).join('');
        if (admin.length) html += '<div class="cl-nav-label spaced">Administration</div>' + admin.map(link).join('');
        html += '<div class="cl-nav-foot">';
        if (canSwitch) html += '<a href="tools.html" class="cl-nav-item outlined"><i class="ti ti-layout-grid"></i><span>All tools</span></a>';
        html += '</div>';
        el.innerHTML = html;
    }

    function renderLegacy(container, items) {
        const page = window.location.pathname.split('/').pop() || 'tools.html';
        const activeUrl = ACTIVE_ALIASES[page] || page;
        container.innerHTML = items.map(it =>
            '<a href="' + esc(it.url) + '" class="cl-nav-item' + (it.url === activeUrl ? ' active' : '') + '"><i class="ti ' + esc(it.icon) + '"></i><span>' + esc(it.label) + '</span></a>'
        ).join('') + '<button class="cl-nav-item" data-logout><i class="ti ti-logout"></i><span>Log out</span></button>';
        container.querySelector('[data-logout]').addEventListener('click', logout);
    }

    async function loadNavigation() {
        if (!token()) { window.location.href = '/'; return; }

        const topbar = document.querySelector('[data-shell="topbar"]');
        const sidebar = document.querySelector('[data-shell="sidebar"]');
        const legacy = document.getElementById('navigationItems');

        const tool = document.body.getAttribute('data-nav-tool') || sessionStorage.getItem('active_tool') || '';
        if (tool) sessionStorage.setItem('active_tool', tool);

        let items = [];
        if (tool) {
            try {
                const res = await fetch('/api/navigation?tool=' + encodeURIComponent(tool), { headers: { 'Authorization': 'Bearer ' + token() } });
                if (res.status === 401) { logout(); return; }
                if (res.ok) items = await res.json();
            } catch (e) { console.error('Error loading navigation:', e); }
        }
        const canSwitch = items.some(i => i.url === 'tools.html');

        if (topbar) renderTopbar(topbar, tool, canSwitch);
        if (sidebar) renderSidebar(sidebar, items, canSwitch);
        if (legacy && !sidebar) renderLegacy(legacy, items);

        // Users without multi-tool access: point "tools.html" links at their tool home
        if (!canSwitch && TOOLS[tool]) {
            document.querySelectorAll('a[href="tools.html"]').forEach(a => { a.href = TOOLS[tool].home; });
        }
        document.dispatchEvent(new CustomEvent('cl:nav-ready', { detail: { tool, items } }));
    }

    function logout() {
        if (window.EventLogger) {
            try { window.EventLogger.log('auth', 'logout', { timestamp: new Date().toISOString() }); } catch (e) { /* ignore */ }
        }
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        sessionStorage.removeItem('rhspars_draft');
        sessionStorage.removeItem('cl_scope_label');
        window.location.href = '/';
    }

    function authHeaders() {
        return { 'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json' };
    }

    window.CL = {
        TOOLS, api, esc, initials, currentUser, tone, scoringScheme, levelKey, levelPill, pctPill, scoreBar,
        fmtPct, fmtNum, fmtDate, fmtDateTime, toast, drawer, closeDrawer, loading, empty, downloadCSV
    };
    window.loadNavigation = loadNavigation;
    window.logout = logout;
    window.authHeaders = authHeaders;

    if (!document.querySelector('link[rel~="icon"]')) {
        const ico = document.createElement('link');
        ico.rel = 'icon'; ico.type = 'image/png'; ico.href = 'favicon.png';
        document.head.appendChild(ico);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadNavigation);
    else loadNavigation();
})();
