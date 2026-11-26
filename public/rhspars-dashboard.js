// RH SPARS — supervision analytics dashboard (data: GET /api/analytics/rhspars)
(function () {
    'use strict';
    sessionStorage.setItem('active_tool', 'rhspars');

    const D = window.CLDash;
    const { STATUS, PAL, INK, pctFmt, ttRow, ttHead, toneColor } = D;
    const esc = CL.esc;
    const num = v => (v == null || isNaN(v) ? 0 : Number(v));

    // Fixed domain order and identity colours (colour follows the domain, never its rank)
    const DOMAINS = [
        { code: 'maternity', short: 'Maternity', color: PAL[0] },
        { code: 'fp', short: 'Family planning', color: PAL[1] },
        { code: 'anc', short: 'ANC', color: PAL[2] },
        { code: 'commodities', short: 'Commodities', color: PAL[3] },
        { code: 'health_information', short: 'Health info', color: PAL[4] },
        { code: 'general_facility', short: 'General facility', color: PAL[6] }
    ];
    const DOM = Object.fromEntries(DOMAINS.map(d => [d.code, d]));
    const LEVELS = [
        { key: 'good', label: 'Good', color: STATUS.good },
        { key: 'average', label: 'Average', color: STATUS.warn },
        { key: 'below_acceptable', label: 'Below Acceptable', color: STATUS.bad }
    ];
    let lastData = null;

    D.init({
        endpoint: '/api/analytics/rhspars',
        slicers: [
            { key: 'regionId', label: 'Region', geo: 'region', all: 'All regions' },
            { key: 'districtId', label: 'District', geo: 'district', all: 'All districts' },
            { key: 'facilityId', label: 'Facility', geo: 'facility', all: 'All facilities' },
            { key: 'supervisionType', label: 'Supervision type', all: 'Self & external', options: [{ id: 'self', name: 'Self assessment' }, { id: 'external', name: 'External supervision' }] }
        ],
        render
    });

    function render(d) {
        lastData = d;
        if (d.empty) {
            document.getElementById('dashLead').textContent = 'No administrative areas are assigned to your account, so there is no data to show. Ask an administrator to assign your areas.';
            return;
        }
        const k = d.kpis || {};
        document.getElementById('dashRange').textContent = num(k.visits)
            ? 'Visits from ' + CL.fmtDate(k.first_date) + ' to ' + CL.fmtDate(k.last_date) + ' · grouped by ' + d.granularity : '';
        renderKpis(d);
        renderInsights(d);
        renderRadar(d);
        renderDomainBars(d);
        renderTrend(d);
        renderLevels(d);
        renderRecent(d);
        renderDomainTrend(d);
        renderAreaDomainSelect(d);
        renderAreas(d);
        renderSelfExternal(d);
        renderGaps(d);
        renderMatrix(d);
        renderDistricts(d);
        renderOwnership(d);
        renderDistribution(d);
        renderOverdue(d);
        renderActionsByDomain(d);
        renderActions(d);
    }

    const domainName = (code, fallback) => (DOM[code] ? DOM[code].short : (fallback || code));

    // ------------------------------------------------------------------ KPIs
    function renderKpis(d) {
        const k = d.kpis || {}, t = d.trend || [], f = d.followup || {};
        const visits = num(k.visits);
        const avg = num(k.avg_score), tone = CL.tone(avg);
        const pass = visits ? num(k.good) / visits * 100 : 0;
        D.kpi('kVisits', { icon: 'ti-clipboard-data', label: 'Supervision visits', value: CL.fmtNum(visits), delta: D.lastDelta(t, 'n'), deltaDigits: 0, sub: CL.fmtNum(k.self_visits) + ' self · ' + CL.fmtNum(k.external_visits) + ' external', spark: t.map(x => num(x.n)), sparkType: 'bar', sparkColor: PAL[0] });
        D.kpi('kAvg', { icon: 'ti-gauge', label: 'Average readiness', value: avg.toFixed(1), unit: '%', delta: D.lastDelta(t, 'avg'), deltaUnit: ' pts', sub: visits ? '<span class="cl-pill sm ' + tone.key + '">' + tone.label + '</span>' : 'No visits', spark: t.map(x => num(x.avg)), accent: visits ? tone.color : undefined });
        D.kpi('kPass', { icon: 'ti-rosette-discount-check', label: 'Visits rated Good (≥ 80%)', value: pass.toFixed(0), unit: '%', sub: CL.fmtNum(num(k.good)) + ' of ' + CL.fmtNum(visits) + ' visits' });
        D.kpi('kFacilities', { icon: 'ti-building-hospital', label: 'Facilities supervised', value: CL.fmtNum(k.facilities), sub: CL.fmtNum(k.districts) + ' district' + (k.districts == 1 ? '' : 's') });
        const overdue = num(f.overdue);
        D.kpi('kOverdue', { icon: 'ti-calendar-x', label: 'Follow-ups overdue', value: CL.fmtNum(overdue), sub: CL.fmtNum(f.due_30) + ' due in 30 days · ' + CL.fmtNum(f.unscheduled) + ' unscheduled', accent: overdue ? STATUS.bad : undefined });
        D.kpi('kActions', { icon: 'ti-list-check', label: 'Action plan items', value: CL.fmtNum(k.action_items), sub: visits ? (num(k.action_items) / visits).toFixed(1) + ' per visit' : '—' });
    }

    function renderInsights(d) {
        const el = document.getElementById('insights');
        const out = [];
        const doms = (d.domains || []).filter(x => num(x.n) > 0).slice().sort((a, b) => num(a.avg) - num(b.avg));
        if (doms.length >= 2) {
            const lo = doms[0], hi = doms[doms.length - 1];
            out.push({ icon: 'ti-arrow-down-right', tone: 'red', title: 'Weakest domain: ' + lo.name, text: 'Averages ' + pctFmt(lo.avg) + ', ' + (num(hi.avg) - num(lo.avg)).toFixed(1) + ' points below ' + hi.name + '. ' + lo.below + ' of ' + lo.n + ' visits scored 50% or below.' });
        }
        const area = (d.areas || []).slice().sort((a, b) => num(a.avg) - num(b.avg))[0];
        if (area) out.push({ icon: 'ti-target-arrow', tone: 'amber', title: 'Lowest thematic area: ' + D.truncate(area.name, 48), text: domainName(area.domain_code, area.domain_name) + ' · average ' + pctFmt(area.avg) + ' across ' + area.n + ' visit' + (area.n == 1 ? '' : 's') + '.' });
        const st = d.bySupervisionType || [];
        const avgOf = type => { const r = st.filter(x => x.sup_type === type); return r.length ? r.reduce((s, x) => s + num(x.avg), 0) / r.length : null; };
        const s = avgOf('self'), e = avgOf('external');
        if (s != null && e != null) {
            out.push({ icon: 'ti-user-scan', tone: Math.abs(s - e) > 10 ? 'amber' : 'blue', title: 'Self vs external gap: ' + (s - e > 0 ? '+' : '') + (s - e).toFixed(1) + ' pts', text: 'Self assessments average ' + pctFmt(s) + ' against ' + pctFmt(e) + ' for external supervision.' });
        } else {
            const f = d.followup || {};
            out.push({ icon: 'ti-calendar-check', tone: num(f.overdue) ? 'red' : '', title: num(f.overdue) ? num(f.overdue) + ' facilit' + (num(f.overdue) === 1 ? 'y is' : 'ies are') + ' overdue for follow-up' : 'No overdue follow-ups', text: num(f.due_30) + ' more due within 30 days. Plan visits from the Follow-up tab.' });
        }
        el.innerHTML = out.slice(0, 3).map(i => '<div class="dash-insight"><span class="cl-icon-tile ' + i.tone + '"><i class="ti ' + i.icon + '"></i></span><div><b>' + esc(i.title) + '</b><span>' + esc(i.text) + '</span></div></div>').join('');
        el.hidden = !out.length;
    }

    // -------------------------------------------------------------- Overview
    function domainRows(d) {
        const by = Object.fromEntries((d.domains || []).map(x => [x.code, x]));
        return DOMAINS.map(m => Object.assign({ code: m.code, name: m.short, color: m.color }, by[m.code] || {}, { short: m.short }));
    }

    function renderRadar(d) {
        const rows = domainRows(d);
        D.setCardData('radar', 'domain-profile', [{ key: 'short', label: 'Domain' }, { key: 'n', label: 'Visits scored', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.filter(r => r.n));
        if (!rows.some(r => r.n)) return D.emptyChart('chRadar', 'No domain scores yet', 'ti-hierarchy-2');
        D.chart('chRadar', {
            tooltip: { trigger: 'item', formatter: () => ttHead('Domain averages') + rows.map(r => ttRow(r.color, r.short, r.n ? pctFmt(r.avg) : 'Not assessed')).join('') },
            radar: {
                indicator: rows.map(r => ({ name: r.short, max: 100 })), radius: '66%', center: ['50%', '54%'], splitNumber: 5,
                axisName: { color: INK.secondary, fontSize: 11 },
                splitLine: { lineStyle: { color: '#E3E8E5' } }, splitArea: { areaStyle: { color: ['#fff', '#F8FAF9'] } }, axisLine: { lineStyle: { color: '#E3E8E5' } }
            },
            series: [{
                type: 'radar', symbolSize: 7,
                data: [
                    { name: 'Average', value: rows.map(r => r.n ? +num(r.avg).toFixed(1) : 0), lineStyle: { color: '#0F6B4C', width: 2 }, itemStyle: { color: '#0F6B4C' }, areaStyle: { color: 'rgba(15,107,76,.16)' } },
                    { name: '80% (Good) threshold', value: rows.map(() => 80), lineStyle: { color: STATUS.warn, width: 1, type: 'solid' }, itemStyle: { color: 'transparent' }, symbol: 'none', areaStyle: { color: 'transparent' }, silent: true }
                ]
            }]
        });
    }

    function renderDomainBars(d) {
        const rows = domainRows(d).filter(r => r.n);
        D.setCardData('domainBars', 'domain-scores', [{ key: 'short', label: 'Domain' }, { key: 'n', label: 'Visits', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }, { key: 'min', label: 'Lowest %', num: true, fmt: v => pctFmt(v) }, { key: 'max', label: 'Highest %', num: true, fmt: v => pctFmt(v) }, { key: 'below', label: 'Visits ≤ 50%', num: true }], rows);
        if (!rows.length) return D.emptyChart('chDomainBars', 'No domain scores yet', 'ti-chart-bar');
        D.chart('chDomainBars', {
            grid: { left: 8, right: 72, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.name) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow('#B8C2BD', 'Range', pctFmt(r.min, 0) + ' – ' + pctFmt(r.max, 0)) + ttRow(STATUS.bad, 'Visits at or below 50%', r.below + ' of ' + r.n); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => r.short), inverse: true, axisLabel: { color: INK.secondary } },
            series: [
                { type: 'bar', barMaxWidth: 18, data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', formatter: p => p.value + '%' + (rows[p.dataIndex].below ? '  ·  ' + rows[p.dataIndex].below + ' ≤ 50%' : ''), color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x'), z: 2 },
                { type: 'custom', silent: true, z: 3, renderItem: (params, api) => {
                    const lo = api.coord([api.value(0), api.value(2)]), hi = api.coord([api.value(1), api.value(2)]);
                    const h = 6;
                    return { type: 'group', children: [
                        { type: 'line', shape: { x1: lo[0], y1: lo[1], x2: hi[0], y2: hi[1] }, style: { stroke: INK.primary, lineWidth: 1.5, opacity: .55 } },
                        { type: 'line', shape: { x1: lo[0], y1: lo[1] - h, x2: lo[0], y2: lo[1] + h }, style: { stroke: INK.primary, lineWidth: 1.5, opacity: .55 } },
                        { type: 'line', shape: { x1: hi[0], y1: hi[1] - h, x2: hi[0], y2: hi[1] + h }, style: { stroke: INK.primary, lineWidth: 1.5, opacity: .55 } }
                    ] };
                }, encode: { x: [0, 1], y: 2 }, data: rows.map((r, i) => [num(r.min), num(r.max), i]) }
            ]
        });
    }

    function renderTrend(d) {
        const t = d.trend || [];
        D.setCardData('trend', 'readiness-trend', [{ key: 'period', label: 'Period' }, { key: 'n', label: 'Visits', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], t);
        if (!t.length) return D.emptyChart('chTrend', 'No visits for the current filters', 'ti-chart-line');
        const x = t.map(p => D.periodLabel(p.period, d.granularity));
        D.chart('chTrend', {
            grid: [{ left: 44, right: 16, top: 16, height: '58%' }, { left: 44, right: 16, top: '76%', bottom: 28 }],
            axisPointer: { link: [{ xAxisIndex: 'all' }] },
            tooltip: { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: '#C9D3CE' } }, formatter: ps => { const i = ps[0].dataIndex, p = t[i]; return ttHead(x[i]) + ttRow(toneColor(p.avg), 'Average readiness', pctFmt(p.avg)) + ttRow(PAL[0], 'Visits', p.n); } },
            xAxis: [{ type: 'category', data: x, gridIndex: 0, axisLabel: { show: false } }, { type: 'category', data: x, gridIndex: 1 }],
            yAxis: [{ type: 'value', gridIndex: 0, min: v => Math.max(0, Math.floor((v.min - 10) / 10) * 10), max: 100, axisLabel: { formatter: '{value}%' } }, { type: 'value', gridIndex: 1, splitNumber: 2, minInterval: 1 }],
            series: [
                { name: 'Average', type: 'line', data: t.map(p => +num(p.avg).toFixed(1)), lineStyle: { color: '#0E6461', width: 2 }, symbolSize: 9, itemStyle: { color: p => toneColor(p.value), borderColor: '#fff', borderWidth: 2 }, areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'rgba(14,100,97,.14)' }, { offset: 1, color: 'rgba(14,100,97,0)' }]) }, markLine: D.thresholdLines('y'), endLabel: { show: true, formatter: p => p.value + '%', color: INK.primary, fontWeight: 600 } },
                { name: 'Visits', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: t.map(p => num(p.n)), barMaxWidth: 28, itemStyle: { color: PAL[0], borderRadius: [4, 4, 0, 0] } }
            ]
        });
    }

    function renderLevels(d) {
        const k = d.kpis || {};
        const rows = LEVELS.map(l => ({ level: l.label, n: num(k[l.key]), color: l.color }));
        const total = rows.reduce((s, r) => s + r.n, 0);
        D.setCardData('levels', 'visit-levels', [{ key: 'level', label: 'Level' }, { key: 'n', label: 'Visits', num: true }], rows);
        if (!total) return D.emptyChart('chLevels', 'No visits for the current filters', 'ti-chart-pie');
        D.chart('chLevels', {
            tooltip: { trigger: 'item', formatter: p => ttHead(p.name) + ttRow(p.color, 'Visits', p.value) + ttRow(p.color, 'Share', pctFmt(p.percent)) },
            legend: { bottom: 0 },
            title: { text: String(total), subtext: 'visit' + (total === 1 ? '' : 's'), left: 'center', top: '36%', textStyle: { fontSize: 28, fontWeight: 700, color: INK.primary }, subtextStyle: { color: INK.muted, fontSize: 12 } },
            series: [{ type: 'pie', radius: ['56%', '76%'], center: ['50%', '44%'], padAngle: 2, itemStyle: { borderRadius: 4, borderColor: '#fff', borderWidth: 2 }, label: { formatter: p => p.value ? p.percent.toFixed(0) + '%' : '', color: INK.secondary, fontWeight: 600 }, data: rows.filter(r => r.n).map(r => ({ name: r.level, value: r.n, itemStyle: { color: r.color } })) }]
        });
    }

    function renderRecent(d) {
        const rows = d.recent || [];
        D.setCardData('recent', 'latest-visits', [{ key: 'vdate', label: 'Visit date' }, { key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'sup_type', label: 'Type' }, { key: 'completed_by', label: 'Completed by' }, { key: 'pct', label: 'Overall %', num: true }, { key: 'level', label: 'Level' }], rows);
        D.table('tbRecent', {
            rows, paged: false, sortKey: 'vdate', sortDir: 'desc',
            columns: [
                { key: 'vdate', label: 'Visit date', fmt: v => CL.fmtDate(v) },
                { key: 'facility_name', label: 'Facility', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.district_name) + '</div>' },
                { key: 'sup_type', label: 'Type', html: v => '<span class="cl-pill nodot sm ' + (v === 'external' ? 'info' : 'teal') + '">' + (v === 'external' ? 'External' : v === 'self' ? 'Self' : 'Unspecified') + '</span>' },
                { key: 'completed_by', label: 'Completed by' },
                { key: 'pct', label: 'Overall score', num: true, html: v => D.cells.databar(v) },
                { key: 'level', label: 'Level', html: v => CL.levelPill(v, true) }
            ],
            onRowClick: r => { window.location.href = 'rhspars-view.html?id=' + r.id; }
        });
    }

    // --------------------------------------------------------------- Domains
    function renderDomainTrend(d) {
        const rows = d.domainTrend || [];
        D.setCardData('domainTrend', 'domain-trends', [{ key: 'period', label: 'Period' }, { key: 'code', label: 'Domain' }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows);
        if (!rows.length) return D.emptyChart('chDomainTrend', 'No domain scores yet', 'ti-chart-line');
        const periods = Array.from(new Set(rows.map(r => r.period))).sort();
        const x = periods.map(p => D.periodLabel(p, d.granularity));
        const cols = 6, gap = 2.2, w = (100 - gap * (cols - 1) - 4) / cols;
        const grids = [], xAxes = [], yAxes = [], series = [], titles = [];
        DOMAINS.forEach((m, i) => {
            const left = 2 + i * (w + gap);
            grids.push({ left: left + '%', width: w + '%', top: 40, bottom: 28, containLabel: false });
            xAxes.push({ type: 'category', gridIndex: i, data: x, axisLabel: { fontSize: 10, hideOverlap: true } });
            yAxes.push({ type: 'value', gridIndex: i, min: 0, max: 100, splitNumber: 2, axisLabel: { show: i === 0, formatter: '{value}%', fontSize: 10 } });
            const vals = periods.map(p => { const r = rows.find(z => z.period === p && z.code === m.code); return r ? +num(r.avg).toFixed(1) : null; });
            const last = vals.filter(v => v != null).slice(-1)[0];
            titles.push({ text: m.short, subtext: last != null ? 'Latest ' + last + '%' : 'Not assessed', left: (left + w / 2) + '%', top: 0, textAlign: 'center', textStyle: { fontSize: 12, fontWeight: 600, color: INK.primary }, subtextStyle: { fontSize: 11, color: INK.muted }, itemGap: 2 });
            series.push({ name: m.short, type: 'line', xAxisIndex: i, yAxisIndex: i, data: vals, connectNulls: true, symbolSize: 7, lineStyle: { color: m.color, width: 2 }, itemStyle: { color: m.color, borderColor: '#fff', borderWidth: 1.5 }, areaStyle: { color: m.color + '1A' }, markLine: { silent: true, symbol: 'none', lineStyle: { color: '#C9D3CE', width: 1, type: 'solid' }, label: { show: false }, data: [{ yAxis: 50 }, { yAxis: 80 }] } });
        });
        D.chart('chDomainTrend', { title: titles, grid: grids, xAxis: xAxes, yAxis: yAxes, series, tooltip: { trigger: 'axis', formatter: ps => ttHead(ps[0].axisValue) + ps.map(p => ttRow(p.color, p.seriesName, pctFmt(p.value))).join('') } });
    }

    function renderAreaDomainSelect(d) {
        const sel = document.getElementById('areaDomain');
        const present = new Set((d.areas || []).map(a => a.domain_code));
        const prev = sel.value;
        sel.innerHTML = '<option value="">All domains</option>' + DOMAINS.filter(m => present.has(m.code)).map(m => '<option value="' + m.code + '">' + esc(m.short) + '</option>').join('');
        if (Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
        if (!sel.dataset.wired) { sel.dataset.wired = '1'; sel.addEventListener('change', () => renderAreas(lastData)); }
    }

    function renderAreas(d) {
        const code = document.getElementById('areaDomain').value;
        const rows = (d.areas || []).filter(a => !code || a.domain_code === code).slice().reverse();
        D.setCardData('areas', 'thematic-areas', [{ key: 'domain_name', label: 'Domain' }, { key: 'name', label: 'Thematic area' }, { key: 'n', label: 'Visits', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chAreas', 'No section scores yet', 'ti-list-check');
        D.chart('chAreas', {
            grid: { left: 8, right: 52, top: 8, bottom: 24, containLabel: true },
            dataZoom: rows.length > 18 ? [{ type: 'slider', yAxisIndex: 0, right: 0, width: 10, start: 100 - Math.min(100, 18 / rows.length * 100), end: 100, showDetail: false, brushSelect: false, borderColor: 'transparent', fillerColor: 'rgba(15,107,76,.15)', handleSize: 0 }, { type: 'inside', yAxisIndex: 0 }] : undefined,
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.name) + ttRow(DOM[r.domain_code] ? DOM[r.domain_code].color : '#999', 'Domain', domainName(r.domain_code, r.domain_name)) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow('#B8C2BD', 'Visits', r.n); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.name, 38)), axisLabel: { color: INK.secondary, fontSize: 11, rich: {} } },
            series: [{
                type: 'bar', barMaxWidth: 14,
                data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })),
                label: { show: true, position: 'right', formatter: '{c}%', color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x')
            }]
        });
    }

    function renderSelfExternal(d) {
        const rows = d.bySupervisionType || [];
        const types = [{ key: 'self', label: 'Self assessment', color: PAL[0] }, { key: 'external', label: 'External supervision', color: PAL[1] }];
        const present = types.filter(t => rows.some(r => r.sup_type === t.key));
        const table = DOMAINS.map(m => {
            const o = { domain: m.short };
            types.forEach(t => { const r = rows.find(x => x.code === m.code && x.sup_type === t.key); o[t.key] = r ? num(r.avg) : null; o[t.key + '_n'] = r ? num(r.n) : 0; });
            o.gap = o.self != null && o.external != null ? o.self - o.external : null;
            return o;
        }).filter(o => o.self != null || o.external != null);
        D.setCardData('selfext', 'self-vs-external', [{ key: 'domain', label: 'Domain' }, { key: 'self', label: 'Self %', num: true, fmt: v => pctFmt(v) }, { key: 'external', label: 'External %', num: true, fmt: v => pctFmt(v) }, { key: 'gap', label: 'Gap (pts)', num: true, fmt: v => v == null ? '—' : v.toFixed(1) }], table);
        if (!table.length) return D.emptyChart('chSelfExt', 'No domain scores yet', 'ti-users');
        D.chart('chSelfExt', {
            grid: { left: 8, right: 16, top: 32, bottom: 24, containLabel: true },
            legend: { top: 0, left: 0, data: present.map(t => t.label) },
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => { const r = table[ps[0].dataIndex]; return ttHead(r.domain) + ps.map(p => ttRow(p.color, p.seriesName, p.value == null ? '—' : pctFmt(p.value))).join('') + (r.gap != null ? ttRow('#B8C2BD', 'Gap', (r.gap > 0 ? '+' : '') + r.gap.toFixed(1) + ' pts') : ''); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: table.map(r => r.domain), inverse: true },
            series: present.map(t => ({ name: t.label, type: 'bar', barMaxWidth: 12, barGap: '20%', data: table.map(r => r[t.key] == null ? null : +r[t.key].toFixed(1)), itemStyle: { color: t.color, borderRadius: [0, 4, 4, 0] } })),
            graphic: present.length < 2 ? [{ type: 'text', right: 16, bottom: 30, style: { text: 'Only ' + (present[0] ? present[0].label.toLowerCase() : 'one type') + ' visits in scope', fill: INK.muted, fontSize: 11 } }] : []
        });
    }

    function renderGaps(d) {
        const rows = (d.gaps || []).map(r => Object.assign({}, r, { answered: num(r.yes) + num(r.no) }));
        D.setCardData('gaps', 'most-missed-items', [{ key: 'question_text', label: 'Item' }, { key: 'domain_name', label: 'Domain' }, { key: 'area_name', label: 'Thematic area' }, { key: 'yes', label: 'Yes', num: true }, { key: 'no', label: 'No', num: true }, { key: 'na', label: 'N/A', num: true }, { key: 'miss_rate', label: 'Missed %', num: true }], rows);
        D.table('tbGaps', {
            rows, pageSize: 10, searchKeys: ['question_text', 'area_name', 'domain_name'], searchPlaceholder: 'Search items', emptyText: 'No missed items in scope',
            columns: [
                { key: 'question_text', label: 'Checklist item', html: (v, r) => '<div class="main" style="font-weight:500;white-space:normal;max-width:620px">' + esc(v) + '</div><div class="sub">' + esc(r.area_name) + '</div>' },
                { key: 'domain_code', label: 'Domain', html: (v, r) => '<span class="cl-row-flex" style="gap:6px;flex-wrap:nowrap"><i style="width:8px;height:8px;border-radius:2px;display:inline-block;background:' + (DOM[v] ? DOM[v].color : '#999') + '"></i>' + esc(domainName(v, r.domain_name)) + '</span>' },
                { key: 'miss_rate', label: 'Missed', num: true, html: v => D.cells.databar(v, { color: STATUS.bad, fmt: x => pctFmt(x, 0) }) },
                { key: 'no', label: 'No', num: true },
                { key: 'answered', label: 'Answered', num: true }
            ]
        });
    }

    // ------------------------------------------------------------ Facilities
    function renderMatrix(d) {
        const rows = (d.facilities || []).map(f => {
            const o = Object.assign({}, f, { change: f.prev_pct != null ? num(f.pct) - num(f.prev_pct) : null });
            DOMAINS.forEach(m => { o['d_' + m.code] = f.domains && f.domains[m.code] != null ? num(f.domains[m.code]) : null; });
            return o;
        });
        const legend = document.getElementById('heatLegend');
        legend.innerHTML = '<span>Score</span>' + [0, 30, 50, 70, 85, 95].map((v, i, a) => '<span><i style="background:' + D.heatColor(v + 1).bg + ';border:1px solid #E3E8E5"></i>' + v + (a[i + 1] != null ? '–' + a[i + 1] : '+') + '%</span>').join('') + '<span><i style="background:#F8FAF9;border:1px solid #E3E8E5"></i>Not assessed</span>';
        const cols = [
            { key: 'facility_name', label: 'Facility', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.district_name) + ' · ' + r.visits + ' visit' + (r.visits == 1 ? '' : 's') + '</div>' },
            { key: 'vdate', label: 'Latest visit', fmt: v => CL.fmtDate(v) }
        ].concat(DOMAINS.map(m => ({
            key: 'd_' + m.code, label: m.short, num: true, cls: 'heat',
            style: v => D.cells.heat(v), fmt: v => v == null ? '—' : Math.round(v) + '%'
        }))).concat([
            { key: 'pct', label: 'Overall', num: true, html: v => '<b>' + pctFmt(v) + '</b>' },
            { key: 'level', label: 'Level', sort: false, html: (v, r) => D.cells.level(r.pct) },
            { key: 'change', label: 'Change', num: true, html: v => D.cells.delta(v) }
        ]);
        D.setCardData('matrix', 'facility-domain-matrix', [{ key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'vdate', label: 'Latest visit' }].concat(DOMAINS.map(m => ({ key: 'd_' + m.code, label: m.short + ' %', num: true }))).concat([{ key: 'pct', label: 'Overall %', num: true }, { key: 'change', label: 'Change (pts)', num: true }, { key: 'visits', label: 'Visits', num: true }]), rows);
        D.table('tbMatrix', { rows, columns: cols, sortKey: 'pct', sortDir: 'asc', pageSize: 12, searchKeys: ['facility_name', 'district_name', 'region_name'], searchPlaceholder: 'Search facility or district', emptyText: 'No supervised facilities in scope', onRowClick: r => { window.location.href = 'rhspars-view.html?id=' + r.id; } });
    }

    function renderDistricts(d) {
        const rows = (d.byDistrict || []).slice().sort((a, b) => num(a.avg) - num(b.avg)).slice(-20);
        D.setCardData('districts', 'district-ranking', [{ key: 'district_name', label: 'District' }, { key: 'region_name', label: 'Region' }, { key: 'n', label: 'Visits', num: true }, { key: 'facilities', label: 'Facilities', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chDistricts', 'No visits for the current filters', 'ti-map-pin');
        D.chart('chDistricts', {
            grid: { left: 8, right: 48, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.district_name + ' · ' + r.region_name) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow(PAL[0], 'Visits', r.n) + ttRow('#B8C2BD', 'Facilities', r.facilities); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.district_name.replace(/ District$/, ''), 22)) },
            series: [{ type: 'bar', barMaxWidth: 16, data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', formatter: '{c}%', color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x') }]
        }, { onClick: p => { const r = rows[p.dataIndex]; if (r) D.crossFilter('districtId', r.district_id); } });
    }

    function renderOwnership(d) {
        const rows = (d.byOwnership || []).slice().reverse();
        D.setCardData('ownership', 'by-ownership', [{ key: 'ownership', label: 'Ownership' }, { key: 'n', label: 'Visits', num: true }, { key: 'facilities', label: 'Facilities', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chOwnership', 'No visits for the current filters', 'ti-building');
        D.chart('chOwnership', {
            grid: { left: 8, right: 44, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.ownership) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow(PAL[0], 'Visits', r.n) + ttRow('#B8C2BD', 'Facilities', r.facilities); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.ownership, 18)) },
            series: [{ type: 'bar', barMaxWidth: 18, data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', formatter: '{c}%', color: INK.muted, fontSize: 11 } }]
        });
    }

    function renderDistribution(d) {
        const map = {};
        (d.distribution || []).forEach(b => { map[b.bucket] = num(b.n); });
        const rows = Array.from({ length: 10 }, (_, i) => ({ band: (i * 10) + '–' + (i === 9 ? 100 : i * 10 + 9) + '%', n: map[i] || 0, mid: i * 10 + 5 }));
        D.setCardData('dist', 'score-distribution', [{ key: 'band', label: 'Score band' }, { key: 'n', label: 'Visits', num: true }], rows);
        if (!rows.some(r => r.n)) return D.emptyChart('chDist', 'No visits for the current filters', 'ti-chart-bar');
        D.chart('chDist', {
            grid: { left: 28, right: 8, top: 16, bottom: 28 },
            tooltip: { trigger: 'item', formatter: p => ttHead(rows[p.dataIndex].band) + ttRow(p.color, 'Visits', p.value) },
            xAxis: { type: 'category', data: rows.map((r, i) => i * 10), axisLabel: { interval: 1, fontSize: 10 } },
            yAxis: { type: 'value', minInterval: 1 },
            series: [{ type: 'bar', barCategoryGap: '8%', data: rows.map(r => ({ value: r.n, itemStyle: { color: r.mid >= 80 ? STATUS.good : r.mid > 50 ? STATUS.warn : STATUS.bad } })), label: { show: true, position: 'top', color: INK.muted, fontSize: 10, formatter: p => p.value || '' } }]
        });
    }

    // ------------------------------------------------------------ Follow-up
    function renderOverdue(d) {
        const rows = d.overdue || [];
        D.setCardData('overdue', 'follow-up-schedule', [{ key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'last_visit', label: 'Last visit' }, { key: 'due', label: 'Next visit due' }, { key: 'days_overdue', label: 'Days overdue', num: true }, { key: 'pct', label: 'Last score %', num: true }], rows);
        D.table('tbOverdue', {
            rows, sortKey: 'due', sortDir: 'asc', pageSize: 8, emptyText: 'Nothing overdue or due in the next 30 days',
            columns: [
                { key: 'facility_name', label: 'Facility', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.district_name) + '</div>' },
                { key: 'last_visit', label: 'Last visit', fmt: v => CL.fmtDate(v) },
                { key: 'due', label: 'Next due', fmt: v => CL.fmtDate(v) },
                { key: 'days_overdue', label: 'Status', num: true, html: v => num(v) > 0 ? '<span class="cl-pill bad sm">' + num(v) + ' days overdue</span>' : '<span class="cl-pill warn sm">Due in ' + Math.abs(num(v)) + ' days</span>' },
                { key: 'pct', label: 'Last score', num: true, html: v => D.cells.databar(v) }
            ],
            onRowClick: r => { window.location.href = 'rhspars-view.html?id=' + r.assessment_id; }
        });
    }

    function renderActionsByDomain(d) {
        const rows = (d.actionsByDomain || []).slice().reverse();
        D.setCardData('actionsDomain', 'actions-by-domain', [{ key: 'domain_name', label: 'Domain' }, { key: 'n', label: 'Action items', num: true }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chActions', 'No action plan items recorded', 'ti-list-check');
        D.chart('chActions', {
            grid: { left: 8, right: 36, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => ttHead(rows[p.dataIndex].domain_name) + ttRow(p.color, 'Action items', p.value) },
            xAxis: { type: 'value', minInterval: 1 },
            yAxis: { type: 'category', data: rows.map(r => domainName(r.code, r.domain_name)) },
            series: [{ type: 'bar', barMaxWidth: 18, data: rows.map(r => ({ value: num(r.n), itemStyle: { color: DOM[r.code] ? DOM[r.code].color : '#8A968F', borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', color: INK.muted, fontSize: 11 } }]
        });
    }

    function renderActions(d) {
        const rows = d.actions || [];
        D.setCardData('actions', 'action-plan-register', [{ key: 'vdate', label: 'Visit date' }, { key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'domain_name', label: 'Domain' }, { key: 'gap_identified', label: 'Gap identified' }, { key: 'action_recommendation', label: 'Action / recommendation' }, { key: 'means_of_verification', label: 'Means of verification' }, { key: 'responsible_person', label: 'Responsible' }, { key: 'time_frame', label: 'Time frame' }], rows);
        D.table('tbActions', {
            rows, sortKey: 'vdate', sortDir: 'desc', pageSize: 10, searchKeys: ['facility_name', 'gap_identified', 'action_recommendation', 'responsible_person', 'domain_name'], searchPlaceholder: 'Search gaps, actions, people', emptyText: 'No action plan items recorded',
            columns: [
                { key: 'vdate', label: 'Visit', fmt: v => CL.fmtDate(v) },
                { key: 'facility_name', label: 'Facility', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.district_name) + '</div>' },
                { key: 'domain_name', label: 'Domain' },
                { key: 'gap_identified', label: 'Gap identified', html: v => '<div style="white-space:normal;max-width:300px">' + esc(v || '—') + '</div>' },
                { key: 'action_recommendation', label: 'Action', html: v => '<div style="white-space:normal;max-width:300px">' + esc(v || '—') + '</div>' },
                { key: 'responsible_person', label: 'Responsible' },
                { key: 'time_frame', label: 'Time frame' }
            ],
            onRowClick: r => { window.location.href = 'rhspars-view.html?id=' + r.assessment_id; }
        });
    }
})();
