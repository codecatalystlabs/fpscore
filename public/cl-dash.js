// =============================================================================
// CLDash — shared engine for the Clinical Light analytics dashboards.
// Requires: navigation.js (window.CL) and ECharts 5 (window.echarts).
// -----------------------------------------------------------------------------
//  CLDash.init({ endpoint, slicers:[...], render(data, ctx) })
//  CLDash.chart(id, option)          create/update an ECharts instance
//  CLDash.kpi(id, {...})             KPI tile with sparkline + delta
//  CLDash.table(id, {...})           sortable / searchable / paged table
//  CLDash.setCardData(card, name, columns, rows)  data behind "view data"/CSV
//  CLDash.crossFilter(key, value)    apply a filter from a chart click
// Filter state lives in the URL hash so a filtered view is shareable.
// =============================================================================
(function () {
    'use strict';

    const esc = (v) => CL.esc(v);

    // ---- Palette (validated categorical order — never cycled past 8) --------
    const PAL = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
    // Status — reserved for performance levels; always paired with a label.
    const STATUS = { good: '#127A4E', warn: '#C27A12', bad: '#B42318', na: '#B8C2BD' };
    // Sequential single hue (brand green), light → dark, for magnitude/heat.
    const SEQ = ['#EEF6F2', '#CFE7DA', '#9FD0B5', '#5FAE87', '#2B8A62', '#0F6B4C', '#0A4A35'];
    const INK = { primary: '#14201B', secondary: '#3D4A44', muted: '#7A8881', grid: '#EDF1EF', axis: '#DCE3DF' };

    // Band edges follow the page's scoring scheme: FP proficiency (70 / 90) or RH SPARS (50 / 80).
    const isRH = () => CL.scoringScheme && CL.scoringScheme() === 'rhspars';
    const toneColor = (p) => (isRH()
        ? (p >= 80 ? STATUS.good : p > 50 ? STATUS.warn : STATUS.bad)
        : (p > 90 ? STATUS.good : p >= 70 ? STATUS.warn : STATUS.bad));
    function heatColor(p) {
        if (p == null || isNaN(p)) return { bg: '#F8FAF9', fg: INK.muted };
        const i = Math.max(0, Math.min(SEQ.length - 1, Math.floor((p / 100) * SEQ.length - 0.0001)));
        return { bg: SEQ[i], fg: i >= 4 ? '#fff' : INK.primary };
    }

    if (window.echarts) {
        echarts.registerTheme('clinical', {
            color: PAL,
            backgroundColor: 'transparent',
            textStyle: { fontFamily: '"Public Sans", system-ui, sans-serif', color: INK.secondary },
            title: { textStyle: { color: INK.primary } },
            legend: { textStyle: { color: INK.muted, fontSize: 12 }, icon: 'roundRect', itemWidth: 10, itemHeight: 10, itemGap: 16 },
            tooltip: {
                backgroundColor: '#fff', borderColor: '#E3E8E5', borderWidth: 1, padding: [8, 12],
                textStyle: { color: INK.primary, fontSize: 12 },
                extraCssText: 'box-shadow:0 8px 24px rgba(16,32,27,.12);border-radius:8px;'
            },
            categoryAxis: {
                axisLine: { lineStyle: { color: INK.axis } }, axisTick: { show: false },
                axisLabel: { color: INK.muted, fontSize: 11 }, splitLine: { show: false }
            },
            valueAxis: {
                axisLine: { show: false }, axisTick: { show: false },
                axisLabel: { color: INK.muted, fontSize: 11 }, splitLine: { lineStyle: { color: INK.grid } }
            },
            timeAxis: { axisLine: { lineStyle: { color: INK.axis } }, axisLabel: { color: INK.muted, fontSize: 11 }, splitLine: { show: false } },
            line: { symbolSize: 8, lineStyle: { width: 2 }, smooth: false },
            bar: { itemStyle: { borderRadius: [4, 4, 0, 0] } }
        });
    }

    // ---- Chart registry -----------------------------------------------------
    const charts = {};
    function chart(id, option, opts) {
        const el = typeof id === 'string' ? document.getElementById(id) : id;
        if (!el) return null;
        let inst = charts[el.id];
        if (!inst || inst.isDisposed()) {
            el.innerHTML = '';
            inst = echarts.init(el, 'clinical', { renderer: 'svg' });
            charts[el.id] = inst;
            if (window.ResizeObserver) new ResizeObserver(() => inst.resize()).observe(el);
        }
        inst.off('click');
        inst.setOption(Object.assign({ animationDuration: 400 }, option), true);
        if (opts && opts.onClick) inst.on('click', opts.onClick);
        return inst;
    }
    function emptyChart(id, text, icon) {
        const el = document.getElementById(id);
        if (!el) return;
        if (charts[id]) { charts[id].dispose(); delete charts[id]; }
        el.innerHTML = '<div class="dash-empty"><i class="ti ' + (icon || 'ti-chart-bar') + '"></i>' + esc(text || 'No data for the current filters') + '</div>';
    }
    function resizeAll() { Object.values(charts).forEach(c => { if (!c.isDisposed()) c.resize(); }); }

    // Shared tooltip formatter helpers
    const pctFmt = (v, d) => (v == null || isNaN(v) ? '—' : Number(v).toFixed(d == null ? 1 : d) + '%');
    const ttRow = (color, label, value) =>
        '<div style="display:flex;align-items:center;gap:8px;justify-content:space-between;min-width:160px">' +
        '<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:8px;height:8px;border-radius:2px;background:' + color + '"></span>' + esc(label) + '</span>' +
        '<b style="font-variant-numeric:tabular-nums">' + value + '</b></div>';
    const ttHead = (t) => '<div style="font-weight:600;margin-bottom:6px;max-width:320px;white-space:normal">' + esc(t) + '</div>';

    // Threshold mark lines for score axes (70 / 90 for FP, 50 / 80 for RH SPARS)
    function thresholdLines(axis) {
        const k = axis === 'x' ? 'xAxis' : 'yAxis';
        return {
            silent: true, symbol: 'none',
            lineStyle: { type: 'solid', width: 1, color: '#C9D3CE' },
            label: { color: INK.muted, fontSize: 10, formatter: p => p.value + '%', position: axis === 'x' ? 'end' : 'insideEndTop' },
            data: isRH() ? [{ [k]: 50 }, { [k]: 80 }] : [{ [k]: 70 }, { [k]: 90 }]
        };
    }

    // ---- KPI tile -------------------------------------------------------------
    function kpi(id, o) {
        const el = document.getElementById(id);
        if (!el) return;
        let delta = '';
        if (o.delta != null && isFinite(o.delta)) {
            const good = o.invert ? o.delta < 0 : o.delta > 0;
            const cls = Math.abs(o.delta) < 0.05 ? 'flat' : good ? 'up' : 'down';
            const arrow = o.delta > 0 ? 'ti-arrow-narrow-up' : o.delta < 0 ? 'ti-arrow-narrow-down' : 'ti-minus';
            delta = '<span class="dash-delta ' + cls + '"><i class="ti ' + arrow + '"></i>' + Math.abs(o.delta).toFixed(o.deltaDigits == null ? 1 : o.deltaDigits) + (o.deltaUnit || '') + '</span>';
        }
        el.innerHTML =
            '<div class="k">' + (o.icon ? '<i class="ti ' + o.icon + '"></i>' : '') + esc(o.label) + '</div>' +
            '<div class="v">' + o.value + (o.unit ? '<small>' + esc(o.unit) + '</small>' : '') + '</div>' +
            '<div class="d">' + delta + (o.sub ? '<span>' + o.sub + '</span>' : '') + '</div>' +
            (o.spark && o.spark.length > 1 ? '<div class="spark" id="' + id + '-spark"></div>' : '');
        if (o.accent) { el.classList.add('accent'); el.style.setProperty('--kpi-accent', o.accent); }
        if (o.spark && o.spark.length > 1) {
            chart(id + '-spark', {
                animation: false,
                grid: { left: 2, right: 2, top: 4, bottom: 2 },
                xAxis: { type: 'category', show: false, data: o.spark.map((_, i) => i) },
                yAxis: { type: 'value', show: false, scale: true },
                tooltip: { show: false },
                series: [{
                    type: o.sparkType || 'line', data: o.spark, symbol: 'none', smooth: true,
                    lineStyle: { width: 2, color: o.sparkColor || '#0F6B4C' },
                    itemStyle: { color: o.sparkColor || '#0F6B4C', borderRadius: 2 },
                    barWidth: '60%',
                    areaStyle: o.sparkType === 'bar' ? undefined : {
                        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: (o.sparkColor || '#0F6B4C') + '33' }, { offset: 1, color: (o.sparkColor || '#0F6B4C') + '00' }])
                    }
                }]
            });
        }
    }

    // ---- Table ------------------------------------------------------------------
    // columns: [{ key, label, num, fmt(v,row), html(v,row) , sort:false, width }]
    const tables = {};
    function table(id, o) {
        const el = document.getElementById(id);
        if (!el) return;
        const st = tables[id] = Object.assign(tables[id] || { page: 0, q: '' }, { o });
        if (o.sortKey && st.sortKey == null) { st.sortKey = o.sortKey; st.sortDir = o.sortDir || 'desc'; }
        const pageSize = o.pageSize || 10;

        function filtered() {
            let rows = (o.rows || []).slice();
            if (st.q && o.searchKeys) {
                const q = st.q.toLowerCase();
                rows = rows.filter(r => o.searchKeys.some(k => String(r[k] == null ? '' : r[k]).toLowerCase().includes(q)));
            }
            if (st.sortKey) {
                const k = st.sortKey, dir = st.sortDir === 'asc' ? 1 : -1;
                rows.sort((a, b) => {
                    const x = a[k], y = b[k];
                    if (x == null && y == null) return 0;
                    if (x == null) return 1;
                    if (y == null) return -1;
                    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir;
                });
            }
            return rows;
        }

        function draw() {
            const rows = filtered();
            const pages = Math.max(1, Math.ceil(rows.length / pageSize));
            st.page = Math.min(st.page, pages - 1);
            const slice = o.paged === false ? rows : rows.slice(st.page * pageSize, st.page * pageSize + pageSize);
            const head = o.columns.map(c => {
                const sortable = c.sort !== false;
                const sorted = st.sortKey === c.key;
                const icon = sorted ? (st.sortDir === 'asc' ? 'ti-caret-up' : 'ti-caret-down') : 'ti-selector';
                return '<th class="' + (c.num ? 'num ' : '') + (sortable ? 'sortable ' : '') + (sorted ? 'sorted' : '') + '" data-k="' + esc(c.key) + '"' +
                    (c.width ? ' style="width:' + c.width + '"' : '') + '>' + esc(c.label) + (sortable ? '<i class="ti ' + icon + ' si"></i>' : '') + '</th>';
            }).join('');
            const body = slice.length ? slice.map((r, i) => '<tr class="' + (o.onRowClick ? 'clickable' : '') + '" data-i="' + (st.page * pageSize + i) + '">' +
                o.columns.map(c => {
                    const v = r[c.key];
                    const content = c.html ? c.html(v, r) : esc(c.fmt ? c.fmt(v, r) : (v == null ? '—' : v));
                    return '<td class="' + (c.num ? 'num ' : '') + (c.cls || '') + '"' + (c.style ? ' style="' + c.style(v, r) + '"' : '') + '>' + content + '</td>';
                }).join('') + '</tr>').join('')
                : '<tr><td colspan="' + o.columns.length + '"><div class="dash-empty" style="min-height:120px"><i class="ti ti-inbox"></i>' + esc(o.emptyText || 'No rows for the current filters') + '</div></td></tr>';

            const tools = o.searchKeys ? '<div class="dash-table-tools"><label class="cl-search"><i class="ti ti-search"></i><input type="search" placeholder="' + esc(o.searchPlaceholder || 'Search…') + '" value="' + esc(st.q) + '"></label>' + (o.toolsHtml || '') + '</div>' : '';
            const foot = o.paged === false ? '' :
                '<div class="dash-table-foot"><span>' + (rows.length ? (st.page * pageSize + 1) + '–' + Math.min(rows.length, (st.page + 1) * pageSize) + ' of ' + rows.length : '0 rows') + '</span>' +
                '<div class="dash-pager"><button data-p="-1" ' + (st.page === 0 ? 'disabled' : '') + ' aria-label="Previous"><i class="ti ti-chevron-left"></i></button>' +
                '<span style="padding:0 6px">' + (st.page + 1) + ' / ' + pages + '</span>' +
                '<button data-p="1" ' + (st.page >= pages - 1 ? 'disabled' : '') + ' aria-label="Next"><i class="ti ti-chevron-right"></i></button></div></div>';

            el.innerHTML = tools + '<div class="cl-table-wrap"><table class="dash-table"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>' + foot;

            const input = el.querySelector('.dash-table-tools input');
            if (input) {
                input.addEventListener('input', () => {
                    st.q = input.value; st.page = 0; draw();
                    const again = el.querySelector('.dash-table-tools input');
                    again.focus(); again.setSelectionRange(again.value.length, again.value.length);
                });
            }
            el.querySelectorAll('th.sortable').forEach(th => th.addEventListener('click', () => {
                const k = th.dataset.k;
                if (st.sortKey === k) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
                else { st.sortKey = k; st.sortDir = o.columns.find(c => c.key === k).num ? 'desc' : 'asc'; }
                draw();
            }));
            el.querySelectorAll('.dash-pager button').forEach(b => b.addEventListener('click', () => { st.page += Number(b.dataset.p); draw(); }));
            if (o.onRowClick) {
                el.querySelectorAll('tbody tr.clickable').forEach(tr => tr.addEventListener('click', (e) => {
                    if (e.target.closest('a,button')) return;
                    o.onRowClick(rows[Number(tr.dataset.i)]);
                }));
            }
            if (o.afterDraw) o.afterDraw(el);
        }
        draw();
    }

    // Cell renderers
    const cells = {
        databar(v, opts) {
            opts = opts || {};
            if (v == null || isNaN(v)) return '<span class="text-faint">—</span>';
            const max = opts.max || 100;
            const w = Math.max(0, Math.min(100, (v / max) * 100));
            const color = opts.color || toneColor(v);
            return '<div class="dash-databar"><div class="t"><span style="width:' + w.toFixed(1) + '%;background:' + color + '"></span></div><span class="n">' + (opts.fmt ? opts.fmt(v) : pctFmt(v)) + '</span></div>';
        },
        mix(r) {
            const p = +r.proficient || 0, c = +r.competent || 0, n = +r.not_acceptable || 0, t = p + c + n;
            if (!t) return '—';
            const seg = (v, col, l) => v ? '<span title="' + l + ': ' + v + '" style="width:' + (v / t * 100) + '%;background:' + col + '"></span>' : '';
            return '<div class="dash-mix">' + seg(p, STATUS.good, 'Proficient') + seg(c, STATUS.warn, 'Competent') + seg(n, STATUS.bad, 'Not Acceptable') + '</div>';
        },
        level(p) { return CL.pctPill(p, true); },
        delta(v, digits) {
            if (v == null || isNaN(v)) return '<span class="text-faint">—</span>';
            const cls = v > 0.05 ? 'dash-trend-up' : v < -0.05 ? 'dash-trend-down' : 'text-faint';
            const ic = v > 0.05 ? 'ti-arrow-up-right' : v < -0.05 ? 'ti-arrow-down-right' : 'ti-minus';
            return '<span class="' + cls + '"><i class="ti ' + ic + '"></i> ' + (v > 0 ? '+' : '') + Number(v).toFixed(digits == null ? 1 : digits) + '</span>';
        },
        heat(v) {
            const h = heatColor(v);
            return 'background:' + h.bg + ';color:' + h.fg;
        }
    };

    // ---- Card tools: expand / view data / CSV ----------------------------------
    const cardData = {};
    function setCardData(card, name, columns, rows) { cardData[card] = { name, columns, rows }; }

    function renderAltTable(cardEl) {
        const key = cardEl.dataset.card;
        const d = cardData[key];
        const alt = cardEl.querySelector('.dash-alt');
        if (!alt) return;
        if (!d || !d.rows.length) { alt.innerHTML = '<div class="dash-empty"><i class="ti ti-table"></i>No data</div>'; return; }
        alt.id = alt.id || ('alt-' + key);
        table(alt.id, { columns: d.columns.map(c => Object.assign({}, c)), rows: d.rows, paged: false });
    }

    function wireCards(root) {
        (root || document).querySelectorAll('.dash-card[data-card]').forEach(card => {
            if (card.dataset.wired) return;
            card.dataset.wired = '1';
            const tools = card.querySelector('.dash-tools');
            if (!tools) return;
            if (card.querySelector('.dash-chart') && !card.querySelector('.dash-alt')) {
                const alt = document.createElement('div');
                alt.className = 'dash-alt';
                card.querySelector('.dash-body').appendChild(alt);
            }
            const add = (act, icon, title) => {
                const b = document.createElement('button');
                b.type = 'button'; b.dataset.act = act; b.title = title; b.setAttribute('aria-label', title);
                b.innerHTML = '<i class="ti ' + icon + '"></i>';
                tools.appendChild(b);
            };
            if (card.querySelector('.dash-chart')) add('table', 'ti-table', 'View data');
            add('csv', 'ti-download', 'Download CSV');
            add('expand', 'ti-arrows-diagonal', 'Expand');
            tools.addEventListener('click', (e) => {
                const b = e.target.closest('button[data-act]');
                if (!b) return;
                const act = b.dataset.act;
                if (act === 'table') {
                    card.classList.toggle('show-table');
                    b.classList.toggle('on', card.classList.contains('show-table'));
                    if (card.classList.contains('show-table')) renderAltTable(card);
                    else resizeAll();
                } else if (act === 'csv') {
                    const d = cardData[card.dataset.card];
                    if (!d || !d.rows.length) { CL.toast('Nothing to export for the current filters', 'warn'); return; }
                    const rows = [d.columns.map(c => c.label)].concat(d.rows.map(r => d.columns.map(c => {
                        const v = r[c.key];
                        return typeof v === 'number' ? Math.round(v * 100) / 100 : v;
                    })));
                    CL.downloadCSV((d.name || card.dataset.card) + '.csv', rows);
                } else if (act === 'expand') {
                    toggleExpand(card, b);
                }
            });
        });
    }
    function toggleExpand(card, btn) {
        const on = !card.classList.contains('expanded');
        card.classList.toggle('expanded', on);
        btn.classList.toggle('on', on);
        btn.innerHTML = '<i class="ti ' + (on ? 'ti-arrows-diagonal-minimize-2' : 'ti-arrows-diagonal') + '"></i>';
        let scrim = document.querySelector('.dash-scrim');
        if (on) {
            if (!scrim) { scrim = document.createElement('div'); scrim.className = 'dash-scrim'; document.body.appendChild(scrim); }
            scrim.onclick = () => toggleExpand(card, btn);
        } else if (scrim) scrim.remove();
        setTimeout(resizeAll, 30);
    }

    // ---- Filters / slicers ------------------------------------------------------
    const state = { filters: {}, view: null, data: null };
    let cfg = null;

    function readHash() {
        const h = new URLSearchParams(location.hash.replace(/^#/, ''));
        const f = {};
        h.forEach((v, k) => { if (k !== 'view' && v !== '') f[k] = v; });
        state.filters = f;
        state.view = h.get('view');
    }
    function writeHash() {
        const h = new URLSearchParams();
        if (state.view) h.set('view', state.view);
        Object.entries(state.filters).forEach(([k, v]) => { if (v !== '' && v != null) h.set(k, v); });
        history.replaceState(null, '', location.pathname + (h.toString() ? '#' + h.toString() : ''));
    }

    const isoDate = (d) => d.toISOString().slice(0, 10);
    function presetRange(p) {
        const today = new Date();
        const back = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
        switch (p) {
            case '30': return [isoDate(back(30)), isoDate(today)];
            case '90': return [isoDate(back(90)), isoDate(today)];
            case '180': return [isoDate(back(180)), isoDate(today)];
            case '365': return [isoDate(back(365)), isoDate(today)];
            case 'ytd': return [today.getFullYear() + '-01-01', isoDate(today)];
            default: return [null, null];
        }
    }

    function geoOptions(level) {
        const geo = (state.data && state.data.options && state.data.options.geo) || [];
        const f = state.filters;
        const seen = new Map();
        geo.forEach(g => {
            if (level === 'district' && f.regionId && String(g.region_id) !== f.regionId) return;
            if (level === 'facility') {
                if (f.regionId && String(g.region_id) !== f.regionId) return;
                if (f.districtId && String(g.district_id) !== f.districtId) return;
            }
            const id = g[level + '_id'], name = g[level + '_name'];
            if (!seen.has(id)) seen.set(id, name);
        });
        return Array.from(seen.entries()).map(([id, name]) => ({ id: String(id), name })).sort((a, b) => a.name.localeCompare(b.name));
    }

    function optionsFor(s) {
        if (s.geo) return geoOptions(s.geo);
        if (typeof s.options === 'function') return s.options(state.data);
        return s.options || [];
    }

    function labelFor(key, val) {
        const s = cfg.slicers.find(x => x.key === key);
        if (!s) return val;
        const o = optionsFor(s).find(x => String(x.id) === String(val));
        if (o) return o.name;
        // geo option may be filtered out by a parent; fall back to the full list
        const geo = (state.data && state.data.options && state.data.options.geo) || [];
        if (s.geo) { const g = geo.find(x => String(x[s.geo + '_id']) === String(val)); if (g) return g[s.geo + '_name']; }
        return val;
    }

    function buildSlicers() {
        const host = document.getElementById(cfg.slicerHost || 'dashSlicers');
        const sel = cfg.slicers.map(s =>
            '<div class="dash-slicer"><label for="sl-' + s.key + '">' + esc(s.label) + '</label>' +
            '<select class="form-select" id="sl-' + s.key + '" data-key="' + s.key + '"></select></div>').join('');
        host.innerHTML =
            '<div class="dash-slicer-row">' + sel +
            '<div class="dash-slicer date"><label for="sl-period">Period</label><div class="dash-date">' +
            '<select class="form-select" id="sl-period">' +
            '<option value="">All time</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>' +
            '<option value="180">Last 6 months</option><option value="365">Last 12 months</option><option value="ytd">Year to date</option><option value="custom">Custom range…</option>' +
            '</select></div></div>' +
            '<div class="dash-slicer date" id="sl-custom" hidden><label>From – to</label><div class="dash-date">' +
            '<input type="date" class="form-control" id="sl-from"><input type="date" class="form-control" id="sl-to"></div></div>' +
            '<div class="dash-slicer-actions">' +
            '<button type="button" class="cl-btn cl-btn-quiet cl-btn-sm" id="sl-reset"><i class="ti ti-rotate"></i>Reset</button>' +
            '<button type="button" class="cl-btn cl-btn-ghost cl-btn-sm" id="sl-link" title="Copy a link to this filtered view"><i class="ti ti-link"></i>Share</button>' +
            '</div></div><div class="dash-chips" id="dashChips"></div>';

        host.querySelectorAll('select[data-key]').forEach(el => el.addEventListener('change', () => {
            const k = el.dataset.key;
            setFilter(k, el.value);
            // clear children of the geo cascade
            const order = ['regionId', 'districtId', 'facilityId'];
            const idx = order.indexOf(k);
            if (idx >= 0) order.slice(idx + 1).forEach(c => delete state.filters[c]);
            refresh();
        }));
        const period = host.querySelector('#sl-period');
        period.addEventListener('change', () => {
            const p = period.value;
            host.querySelector('#sl-custom').hidden = p !== 'custom';
            state.filters.period = p;
            if (p !== 'custom') {
                const [from, to] = presetRange(p);
                state.filters.from = from || ''; state.filters.to = to || '';
                if (!p) delete state.filters.period;
                refresh();
            }
        });
        ['sl-from', 'sl-to'].forEach(id => host.querySelector('#' + id).addEventListener('change', () => {
            state.filters.from = host.querySelector('#sl-from').value;
            state.filters.to = host.querySelector('#sl-to').value;
            refresh();
        }));
        host.querySelector('#sl-reset').addEventListener('click', () => { state.filters = {}; refresh(); });
        host.querySelector('#sl-link').addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(location.href); CL.toast('Link to this view copied'); }
            catch (e) { CL.toast('Copy the address bar to share this view', 'warn'); }
        });
    }

    function syncSlicers() {
        cfg.slicers.forEach(s => {
            const el = document.getElementById('sl-' + s.key);
            if (!el) return;
            const opts = optionsFor(s);
            const cur = state.filters[s.key] || '';
            el.innerHTML = '<option value="">' + esc(s.all || 'All') + '</option>' +
                opts.map(o => '<option value="' + esc(o.id) + '"' + (String(o.id) === cur ? ' selected' : '') + '>' + esc(o.name) + '</option>').join('');
            if (cur && !opts.some(o => String(o.id) === cur)) {
                el.insertAdjacentHTML('beforeend', '<option value="' + esc(cur) + '" selected>' + esc(labelFor(s.key, cur)) + '</option>');
            }
        });
        const period = document.getElementById('sl-period');
        if (period) {
            period.value = state.filters.period || (state.filters.from || state.filters.to ? 'custom' : '');
            document.getElementById('sl-custom').hidden = period.value !== 'custom';
            document.getElementById('sl-from').value = state.filters.from || '';
            document.getElementById('sl-to').value = state.filters.to || '';
        }
        // chips
        const chips = [];
        cfg.slicers.forEach(s => {
            const v = state.filters[s.key];
            if (v) chips.push({ keys: [s.key], label: s.label, value: labelFor(s.key, v) });
        });
        if (state.filters.from || state.filters.to) {
            chips.push({ keys: ['from', 'to', 'period'], label: 'Period', value: (state.filters.from ? CL.fmtDate(state.filters.from) : '…') + ' – ' + (state.filters.to ? CL.fmtDate(state.filters.to) : 'today') });
        }
        const host = document.getElementById('dashChips');
        host.innerHTML = chips.map((c, i) => '<span class="dash-chip">' + esc(c.label) + ': <b>' + esc(c.value) + '</b><button type="button" data-i="' + i + '" aria-label="Remove filter"><i class="ti ti-x"></i></button></span>').join('');
        host.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
            chips[Number(b.dataset.i)].keys.forEach(k => delete state.filters[k]);
            if (chips[Number(b.dataset.i)].keys[0] === 'regionId') { delete state.filters.districtId; delete state.filters.facilityId; }
            if (chips[Number(b.dataset.i)].keys[0] === 'districtId') delete state.filters.facilityId;
            refresh();
        }));
    }

    function setFilter(k, v) { if (v === '' || v == null) delete state.filters[k]; else state.filters[k] = String(v); }

    function crossFilter(key, value) {
        if (value == null || value === '') return;
        if (state.filters[key] === String(value)) { delete state.filters[key]; }
        else {
            state.filters[key] = String(value);
            if (key === 'regionId') { delete state.filters.districtId; delete state.filters.facilityId; }
            if (key === 'districtId') delete state.filters.facilityId;
        }
        refresh();
        CL.toast('Filter applied — click the chip to clear it');
    }

    // ---- Report pages (tabs) ---------------------------------------------------
    function wireTabs() {
        const tabs = document.querySelectorAll('[data-view-tab]');
        const show = (v) => {
            tabs.forEach(t => t.classList.toggle('active', t.dataset.viewTab === v));
            document.querySelectorAll('.dash-view').forEach(s => s.classList.toggle('active', s.dataset.view === v));
            state.view = v;
            writeHash();
            requestAnimationFrame(resizeAll);
        };
        tabs.forEach(t => t.addEventListener('click', () => show(t.dataset.viewTab)));
        const first = tabs[0] && tabs[0].dataset.viewTab;
        const valid = Array.from(tabs).some(t => t.dataset.viewTab === state.view);
        show(valid ? state.view : first);
    }

    // ---- Load ----------------------------------------------------------------
    let seq = 0;
    async function refresh() {
        writeHash();
        const my = ++seq;
        const qs = new URLSearchParams();
        Object.entries(state.filters).forEach(([k, v]) => { if (k !== 'period' && v) qs.set(k, v); });
        const root = document.querySelector('.dash-page');
        root.classList.add('dash-loading');
        try {
            const data = await CL.api(cfg.endpoint + (qs.toString() ? '?' + qs.toString() : ''));
            if (my !== seq) return;
            state.data = data;
            syncSlicers();
            const meta = document.getElementById('dashUpdated');
            if (meta) meta.innerHTML = '<span class="dot"></span>Refreshed ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            cfg.render(data, { filters: state.filters });
            wireCards();
        } catch (e) {
            if (my !== seq) return;
            CL.toast('Could not load dashboard: ' + e.message, 'bad');
        } finally {
            if (my === seq) root.classList.remove('dash-loading');
        }
    }

    function init(c) {
        cfg = c;
        readHash();
        if (state.filters.period && state.filters.period !== 'custom') {
            const [from, to] = presetRange(state.filters.period);
            state.filters.from = from || ''; state.filters.to = to || '';
        }
        buildSlicers();
        wireTabs();
        wireCards();
        const r = document.getElementById('dashRefresh');
        if (r) r.addEventListener('click', refresh);
        const p = document.getElementById('dashPrint');
        if (p) p.addEventListener('click', () => window.print());
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                const ex = document.querySelector('.dash-card.expanded');
                if (ex) toggleExpand(ex, ex.querySelector('[data-act="expand"]'));
            }
        });
        refresh();
    }

    // ---- Small utilities --------------------------------------------------------
    function periodLabel(iso, gran) {
        const d = new Date(iso + 'T00:00:00');
        if (isNaN(d)) return iso;
        return gran === 'week'
            ? d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' })
            : d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
    }
    function lastDelta(series, key) {
        if (!series || series.length < 2) return null;
        const a = series[series.length - 1][key], b = series[series.length - 2][key];
        if (a == null || b == null) return null;
        return a - b;
    }
    const truncate = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

    window.CLDash = {
        PAL, STATUS, SEQ, INK, toneColor, heatColor, pctFmt, ttRow, ttHead, thresholdLines,
        init, refresh, chart, emptyChart, resizeAll, kpi, table, cells, setCardData, crossFilter,
        periodLabel, lastDelta, truncate, state
    };
})();
