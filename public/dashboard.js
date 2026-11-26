// Proficiency Score Tool — analytics dashboard (data: GET /api/analytics/proficiency)
(function () {
    'use strict';
    const D = window.CLDash;
    const { STATUS, PAL, INK, SEQ, pctFmt, ttRow, ttHead, toneColor } = D;
    const esc = CL.esc;
    const LEVELS = [
        { key: 'proficient', label: 'Proficient', color: STATUS.good, range: '> 90%' },
        { key: 'competent', label: 'Competent', color: STATUS.warn, range: '70–90%' },
        { key: 'not_acceptable', label: 'Not Acceptable', color: STATUS.bad, range: '< 70%' }
    ];
    const num = v => (v == null || isNaN(v) ? 0 : Number(v));
    let lastData = null;

    D.init({
        endpoint: '/api/analytics/proficiency',
        slicers: [
            { key: 'regionId', label: 'Region', geo: 'region', all: 'All regions' },
            { key: 'districtId', label: 'District', geo: 'district', all: 'All districts' },
            { key: 'facilityId', label: 'Facility', geo: 'facility', all: 'All facilities' },
            { key: 'typeId', label: 'Assessment type', all: 'All types', options: d => ((d && d.options && d.options.types) || []).map(t => ({ id: String(t.id), name: t.name })) }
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
        const total = num(k.assessments);
        const range = document.getElementById('dashRange');
        range.textContent = total ? 'Data from ' + CL.fmtDate(k.first_date) + ' to ' + CL.fmtDate(k.last_date) + ' · grouped by ' + d.granularity : '';

        renderKpis(d);
        renderInsights(d);
        renderTrend(d);
        renderLevels(d);
        renderTypes(d);
        renderDistribution(d);
        renderLevelTrend(d);
        renderRecent(d);
        renderTreemap(d);
        renderDistricts(d);
        renderRegions(d);
        renderFacilities(d);
        renderSunburst(d);
        renderAreaTypeSelect(d);
        renderAreas(d);
        renderWeights(d);
        renderGaps(d);
        renderImprovement(d);
        renderCalendar(d);
        renderWorkers(d);
        renderCalibration(d);
        renderAssessorMix(d);
        renderAssessors(d);
    }

    // ------------------------------------------------------------------ KPIs
    function renderKpis(d) {
        const k = d.kpis || {}, t = d.trend || [];
        const total = num(k.assessments);
        const pass = total ? (num(k.proficient) + num(k.competent)) / total * 100 : 0;
        const avg = num(k.avg_score);
        const tone = CL.tone(avg);
        D.kpi('kAssess', { icon: 'ti-clipboard-check', label: 'Assessments', value: CL.fmtNum(total), delta: D.lastDelta(t, 'n'), deltaDigits: 0, sub: 'vs previous ' + d.granularity, spark: t.map(x => num(x.n)), sparkType: 'bar', sparkColor: PAL[0] });
        D.kpi('kAvg', { icon: 'ti-gauge', label: 'Average score', value: avg.toFixed(1), unit: '%', delta: D.lastDelta(t, 'avg'), deltaUnit: ' pts', sub: total ? '<span class="cl-pill sm ' + tone.key + '">' + tone.label + '</span>' : 'No data', spark: t.map(x => num(x.avg)), accent: tone.color });
        D.kpi('kPass', { icon: 'ti-rosette-discount-check', label: 'Pass rate (≥ 70%)', value: pass.toFixed(1), unit: '%', sub: CL.fmtNum(num(k.proficient) + num(k.competent)) + ' of ' + CL.fmtNum(total) + ' results', spark: t.map(x => { const n = num(x.n); return n ? (num(x.proficient) + num(x.competent)) / n * 100 : 0; }) });
        D.kpi('kWorkers', { icon: 'ti-id-badge-2', label: 'Providers assessed', value: CL.fmtNum(k.workers), sub: (total && k.workers ? (total / k.workers).toFixed(1) : '0') + ' assessments each' });
        D.kpi('kFacilities', { icon: 'ti-building-hospital', label: 'Facilities covered', value: CL.fmtNum(k.facilities), sub: CL.fmtNum(k.districts) + ' district' + (k.districts == 1 ? '' : 's') + ' · ' + CL.fmtNum(k.assessors) + ' assessors' });
        const risk = num(d.risk && d.risk.at_risk_workers);
        D.kpi('kRisk', { icon: 'ti-alert-triangle', label: 'Providers at risk', value: CL.fmtNum(risk), sub: 'Latest result below 70%', accent: risk ? STATUS.bad : undefined });
    }

    // -------------------------------------------------------------- Insights
    function renderInsights(d) {
        const el = document.getElementById('insights');
        const out = [];
        const types = (d.byType || []).filter(t => num(t.n) >= 2);
        if (types.length >= 2) {
            const lo = types[types.length - 1], hi = types[0];
            out.push({ icon: 'ti-arrow-down-right', tone: 'red', title: 'Weakest procedure: ' + lo.type_name, text: 'Averages ' + pctFmt(lo.avg) + ' across ' + lo.n + ' assessments, ' + (num(hi.avg) - num(lo.avg)).toFixed(1) + ' points behind ' + hi.type_name + '.' });
        }
        const crit = (d.gaps || []).find(g => num(g.weight) >= 10);
        if (crit) {
            out.push({ icon: 'ti-alert-octagon', tone: 'amber', title: 'Critical item missed ' + pctFmt(crit.miss_rate, 0) + ' of the time', text: D.truncate(crit.question_text, 110) + ' (' + crit.type_name + ').' });
        }
        const imp = d.improvement || [];
        if (imp.length) {
            const better = imp.filter(x => num(x.delta) > 0).length;
            const avgDelta = imp.reduce((s, x) => s + num(x.delta), 0) / imp.length;
            out.push({ icon: avgDelta >= 0 ? 'ti-trending-up' : 'ti-trending-down', tone: avgDelta >= 0 ? '' : 'red', title: better + ' of ' + imp.length + ' re-assessed providers improved', text: 'Average change between first and latest assessment: ' + (avgDelta > 0 ? '+' : '') + avgDelta.toFixed(1) + ' points.' });
        } else {
            const k = d.kpis || {};
            if (num(k.stddev)) out.push({ icon: 'ti-chart-histogram', tone: 'blue', title: 'Median score ' + pctFmt(k.median_score), text: 'Scores spread ±' + num(k.stddev).toFixed(1) + ' points around the mean of ' + pctFmt(k.avg_score) + '.' });
        }
        el.innerHTML = out.slice(0, 3).map(i =>
            '<div class="dash-insight"><span class="cl-icon-tile ' + i.tone + '"><i class="ti ' + i.icon + '"></i></span><div><b>' + esc(i.title) + '</b><span>' + esc(i.text) + '</span></div></div>').join('');
        el.hidden = !out.length;
    }

    // ----------------------------------------------------------------- Trend
    function renderTrend(d) {
        const t = d.trend || [];
        D.setCardData('trend', 'score-trend', [
            { key: 'period', label: 'Period' }, { key: 'n', label: 'Assessments', num: true },
            { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }
        ], t);
        if (!t.length) return D.emptyChart('chTrend');
        const x = t.map(p => D.periodLabel(p.period, d.granularity));
        D.chart('chTrend', {
            grid: [{ left: 44, right: 16, top: 16, height: '58%' }, { left: 44, right: 16, top: '76%', bottom: 28 }],
            axisPointer: { link: [{ xAxisIndex: 'all' }] },
            tooltip: {
                trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: '#C9D3CE' } },
                formatter: ps => {
                    const i = ps[0].dataIndex, p = t[i];
                    return ttHead(x[i]) + ttRow(toneColor(p.avg), 'Average score', pctFmt(p.avg)) + ttRow(PAL[0], 'Assessments', p.n);
                }
            },
            xAxis: [
                { type: 'category', data: x, gridIndex: 0, axisLabel: { show: false } },
                { type: 'category', data: x, gridIndex: 1 }
            ],
            yAxis: [
                { type: 'value', gridIndex: 0, min: v => Math.max(0, Math.floor((v.min - 10) / 10) * 10), max: 100, axisLabel: { formatter: '{value}%' } },
                { type: 'value', gridIndex: 1, splitNumber: 2, minInterval: 1 }
            ],
            series: [
                {
                    name: 'Average score', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: t.map(p => +num(p.avg).toFixed(1)),
                    lineStyle: { color: '#0F6B4C', width: 2 }, symbolSize: 8,
                    itemStyle: { color: p => toneColor(p.value), borderColor: '#fff', borderWidth: 2 },
                    areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'rgba(15,107,76,.14)' }, { offset: 1, color: 'rgba(15,107,76,0)' }]) },
                    markLine: D.thresholdLines('y'),
                    endLabel: { show: true, formatter: p => p.value + '%', color: INK.primary, fontWeight: 600 }
                },
                { name: 'Assessments', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: t.map(p => num(p.n)), barMaxWidth: 28, itemStyle: { color: PAL[0], borderRadius: [4, 4, 0, 0] } }
            ]
        });
    }

    function renderLevels(d) {
        const k = d.kpis || {};
        const rows = LEVELS.map(l => ({ level: l.label, range: l.range, n: num(k[l.key]) }));
        const total = rows.reduce((s, r) => s + r.n, 0);
        rows.forEach(r => { r.share = total ? r.n / total * 100 : 0; });
        D.setCardData('levels', 'performance-levels', [{ key: 'level', label: 'Level' }, { key: 'range', label: 'Range' }, { key: 'n', label: 'Assessments', num: true }, { key: 'share', label: 'Share %', num: true, fmt: v => pctFmt(v) }], rows);
        if (!total) return D.emptyChart('chLevels');
        D.chart('chLevels', {
            tooltip: { trigger: 'item', formatter: p => ttHead(p.name) + ttRow(p.color, 'Assessments', p.value) + ttRow(p.color, 'Share', pctFmt(p.percent)) },
            legend: { bottom: 0, data: LEVELS.map(l => l.label) },
            title: { text: (rows[0].share + rows[1].share).toFixed(0) + '%', subtext: 'pass rate', left: 'center', top: '36%', textStyle: { fontSize: 28, fontWeight: 700, color: INK.primary }, subtextStyle: { color: INK.muted, fontSize: 12 } },
            series: [{
                type: 'pie', radius: ['56%', '76%'], center: ['50%', '44%'], padAngle: 2, itemStyle: { borderRadius: 4, borderColor: '#fff', borderWidth: 2 },
                label: { show: true, formatter: p => p.percent >= 4 ? p.percent.toFixed(0) + '%' : '', color: INK.secondary, fontWeight: 600 },
                labelLine: { length: 6, length2: 6 },
                data: LEVELS.map((l, i) => ({ name: l.label, value: rows[i].n, itemStyle: { color: l.color } }))
            }]
        });
    }

    function renderTypes(d) {
        const rows = (d.byType || []).slice().sort((a, b) => num(a.avg) - num(b.avg));
        D.setCardData('types', 'by-assessment-type', [
            { key: 'type_name', label: 'Assessment type' }, { key: 'n', label: 'Assessments', num: true },
            { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }, { key: 'min', label: 'Lowest %', num: true, fmt: v => pctFmt(v) },
            { key: 'max', label: 'Highest %', num: true, fmt: v => pctFmt(v) }
        ], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chTypes');
        D.chart('chTypes', {
            grid: { left: 8, right: 64, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.type_name) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow('#B8C2BD', 'Range', pctFmt(r.min, 0) + ' – ' + pctFmt(r.max, 0)) + ttRow(PAL[0], 'Assessments', r.n); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.type_name, 34)), axisLabel: { color: INK.secondary, fontSize: 12 } },
            series: [
                { type: 'bar', data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), barMaxWidth: 18, label: { show: true, position: 'right', formatter: p => p.value + '%  ·  n=' + rows[p.dataIndex].n, color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x') }
            ]
        }, { onClick: p => { const r = rows[p.dataIndex]; if (r) D.crossFilter('typeId', r.type_id); } });
    }

    function renderDistribution(d) {
        const map = {};
        (d.distribution || []).forEach(b => { map[b.bucket] = num(b.n); });
        const rows = Array.from({ length: 10 }, (_, i) => ({ band: (i * 10) + '–' + (i === 9 ? 100 : i * 10 + 9) + '%', n: map[i] || 0, mid: i * 10 + 5 }));
        D.setCardData('dist', 'score-distribution', [{ key: 'band', label: 'Score band' }, { key: 'n', label: 'Assessments', num: true }], rows);
        if (!rows.some(r => r.n)) return D.emptyChart('chDist');
        D.chart('chDist', {
            grid: { left: 36, right: 12, top: 16, bottom: 28 },
            tooltip: { trigger: 'item', formatter: p => ttHead(rows[p.dataIndex].band) + ttRow(p.color, 'Assessments', p.value) },
            xAxis: { type: 'category', data: rows.map(r => r.band.replace('%', '')), axisLabel: { interval: 0, fontSize: 10 } },
            yAxis: { type: 'value', minInterval: 1 },
            series: [{ type: 'bar', barCategoryGap: '8%', data: rows.map(r => ({ value: r.n, itemStyle: { color: r.mid >= 90 ? STATUS.good : r.mid >= 70 ? STATUS.warn : STATUS.bad } })), label: { show: true, position: 'top', color: INK.muted, fontSize: 11, formatter: p => p.value || '' } }]
        });
    }

    function renderLevelTrend(d) {
        const t = d.trend || [];
        const rows = t.map(p => {
            const n = num(p.n) || 1;
            return { period: p.period, n: num(p.n), proficient: num(p.proficient) / n * 100, competent: num(p.competent) / n * 100, not_acceptable: num(p.not_acceptable) / n * 100 };
        });
        D.setCardData('levelTrend', 'level-mix-trend', [{ key: 'period', label: 'Period' }, { key: 'n', label: 'Assessments', num: true }].concat(LEVELS.map(l => ({ key: l.key, label: l.label + ' %', num: true, fmt: v => pctFmt(v) }))), rows);
        if (!rows.length) return D.emptyChart('chLevelTrend');
        const x = t.map(p => D.periodLabel(p.period, d.granularity));
        D.chart('chLevelTrend', {
            grid: { left: 44, right: 16, top: 36, bottom: 28 },
            legend: { top: 0, left: 0, data: LEVELS.map(l => l.label) },
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => ttHead(x[ps[0].dataIndex] + ' · ' + rows[ps[0].dataIndex].n + ' assessments') + ps.slice().reverse().map(p => ttRow(p.color, p.seriesName, pctFmt(p.value))).join('') },
            xAxis: { type: 'category', data: x },
            yAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            series: LEVELS.slice().reverse().map((l, i, arr) => ({
                name: l.label, type: 'bar', stack: 'lvl', barMaxWidth: 44, data: rows.map(r => +r[l.key].toFixed(1)),
                itemStyle: { color: l.color, borderColor: '#fff', borderWidth: 1, borderRadius: i === arr.length - 1 ? [4, 4, 0, 0] : 0 }
            }))
        });
    }

    function renderRecent(d) {
        D.setCardData('recent', 'latest-assessments', [
            { key: 'date', label: 'Date' }, { key: 'worker_name', label: 'Provider' }, { key: 'type_name', label: 'Assessment type' },
            { key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'assessor', label: 'Assessor' },
            { key: 'pct', label: 'Score %', num: true }, { key: 'level', label: 'Level' }
        ], d.recent || []);
        D.table('tbRecent', {
            rows: d.recent || [], paged: false, sortKey: 'date', sortDir: 'desc',
            columns: [
                { key: 'date', label: 'Date', fmt: v => CL.fmtDate(v) },
                { key: 'worker_name', label: 'Provider', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.facility_name) + ' · ' + esc(r.district_name) + '</div>' },
                { key: 'type_name', label: 'Assessment type' },
                { key: 'assessor', label: 'Assessor' },
                { key: 'pct', label: 'Score', num: true, html: v => D.cells.databar(v) },
                { key: 'level', label: 'Level', html: v => CL.levelPill(v, true) }
            ],
            onRowClick: r => { window.location.href = 'view-assessment.html?id=' + r.id; }
        });
    }

    // ------------------------------------------------------------- Geography
    function renderTreemap(d) {
        const dist = d.byDistrict || [];
        if (!dist.length) return D.emptyChart('chTreemap', 'No data for the current filters', 'ti-map-pin');
        const regions = {};
        dist.forEach(r => {
            const key = r.region_name;
            regions[key] = regions[key] || { name: key, children: [], n: 0, sum: 0 };
            regions[key].children.push({ name: r.district_name, value: num(r.n), avg: num(r.avg), id: r.district_id, kind: 'district', workers: r.workers, facilities: r.facilities });
            regions[key].n += num(r.n); regions[key].sum += num(r.avg) * num(r.n);
        });
        const regionIds = {};
        (d.byRegion || []).forEach(r => { regionIds[r.region_name] = r.region_id; });
        const data = Object.values(regions).map(r => ({ name: r.name, value: r.n, avg: r.sum / (r.n || 1), id: regionIds[r.name], kind: 'region', children: r.children }));
        const colorFor = v => D.heatColor(v).bg;
        const paint = n => { n.itemStyle = { color: colorFor(n.avg), borderColor: '#fff' }; n.label = { color: D.heatColor(n.avg).fg }; (n.children || []).forEach(paint); };
        data.forEach(paint);
        D.chart('chTreemap', {
            tooltip: { formatter: p => { const v = p.data; return ttHead(p.treePathInfo.map(x => x.name).filter(Boolean).join(' › ')) + ttRow(toneColor(v.avg), 'Average score', pctFmt(v.avg)) + ttRow(PAL[0], 'Assessments', v.value); } },
            series: [{
                type: 'treemap', data, roam: false, nodeClick: false, breadcrumb: { show: false }, top: 4, left: 0, right: 0, bottom: 0,
                upperLabel: { show: true, height: 26, color: INK.primary, fontWeight: 600, formatter: p => p.name + '  ·  ' + pctFmt(p.data.avg) },
                label: { show: true, formatter: p => '{n|' + p.name + '}\n{v|' + pctFmt(p.data.avg) + ' · ' + p.value + '}', rich: { n: { fontSize: 12, fontWeight: 600, lineHeight: 18 }, v: { fontSize: 11, lineHeight: 16 } } },
                levels: [
                    { itemStyle: { borderColor: '#fff', borderWidth: 4, gapWidth: 4 }, upperLabel: { show: true } },
                    { itemStyle: { borderColor: '#fff', borderWidth: 2, gapWidth: 2 } }
                ]
            }]
        }, { onClick: p => { const v = p.data; if (v && v.kind === 'district') D.crossFilter('districtId', v.id); else if (v && v.kind === 'region') D.crossFilter('regionId', v.id); } });
        D.setCardData('treemap', 'coverage-by-district', [{ key: 'region_name', label: 'Region' }, { key: 'district_name', label: 'District' }, { key: 'n', label: 'Assessments', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], dist);
    }

    function renderDistricts(d) {
        const rows = (d.byDistrict || []).slice().sort((a, b) => num(a.avg) - num(b.avg)).slice(-25);
        D.setCardData('districts', 'district-ranking', [{ key: 'district_name', label: 'District' }, { key: 'region_name', label: 'Region' }, { key: 'n', label: 'Assessments', num: true }, { key: 'facilities', label: 'Facilities', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chDistricts');
        D.chart('chDistricts', {
            grid: { left: 8, right: 48, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.district_name + ' · ' + r.region_name) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow(PAL[0], 'Assessments', r.n) + ttRow('#B8C2BD', 'Facilities', r.facilities); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.district_name.replace(/ District$/, ''), 22)) },
            series: [{ type: 'bar', barMaxWidth: 16, data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', formatter: '{c}%', color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x') }]
        }, { onClick: p => { const r = rows[p.dataIndex]; if (r) D.crossFilter('districtId', r.district_id); } });
    }

    function renderRegions(d) {
        const rows = d.byRegion || [];
        const cols = [
            { key: 'region_name', label: 'Region', html: v => '<span class="main">' + esc(v) + '</span>' },
            { key: 'n', label: 'Assessments', num: true },
            { key: 'workers', label: 'Providers', num: true },
            { key: 'facilities', label: 'Facilities', num: true },
            { key: 'avg', label: 'Average score', num: true, html: v => D.cells.databar(v) },
            { key: 'mix', label: 'Level mix', sort: false, html: (v, r) => D.cells.mix(r) },
            { key: 'proficient', label: 'Proficient', num: true },
            { key: 'competent', label: 'Competent', num: true },
            { key: 'not_acceptable', label: 'Not acc.', num: true }
        ];
        D.setCardData('regions', 'region-matrix', cols.filter(c => c.key !== 'mix'), rows);
        D.table('tbRegions', { rows, columns: cols, paged: false, sortKey: 'avg', onRowClick: r => D.crossFilter('regionId', r.region_id) });
    }

    function renderFacilities(d) {
        const rows = d.byFacility || [];
        const cols = [
            { key: 'facility_name', label: 'Facility', html: (v, r) => '<div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.district_name) + ' · ' + esc(r.region_name) + '</div>' },
            { key: 'n', label: 'Assessments', num: true },
            { key: 'workers', label: 'Providers', num: true },
            { key: 'avg', label: 'Average score', num: true, html: v => D.cells.databar(v) },
            { key: 'mix', label: 'Level mix', sort: false, html: (v, r) => D.cells.mix(r) },
            { key: 'level', label: 'Level', sort: false, html: (v, r) => D.cells.level(r.avg) },
            { key: 'last_date', label: 'Last assessed', fmt: v => CL.fmtDate(v) }
        ];
        D.setCardData('facilities', 'facility-league', [
            { key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'region_name', label: 'Region' },
            { key: 'n', label: 'Assessments', num: true }, { key: 'workers', label: 'Providers', num: true }, { key: 'avg', label: 'Average %', num: true }, { key: 'last_date', label: 'Last assessed' }
        ], rows);
        D.table('tbFacilities', { rows, columns: cols, sortKey: 'avg', sortDir: 'asc', pageSize: 10, searchKeys: ['facility_name', 'district_name', 'region_name'], searchPlaceholder: 'Search facility or district', onRowClick: r => D.crossFilter('facilityId', r.facility_id) });
    }

    // ---------------------------------------------------------- Clinical gaps
    function renderSunburst(d) {
        const hm = d.heatmap || [];
        D.setCardData('sunburst', 'thematic-areas', [{ key: 'type_name', label: 'Assessment type' }, { key: 'area_name', label: 'Thematic area' }, { key: 'n', label: 'Scored', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], hm);
        if (!hm.length) return D.emptyChart('chSunburst');
        const types = {};
        hm.forEach(r => {
            types[r.type_name] = types[r.type_name] || { name: r.type_name, children: [], n: 0, s: 0, typeId: r.type_id };
            types[r.type_name].children.push({ name: r.area_name, value: num(r.n), avg: num(r.avg), itemStyle: { color: D.heatColor(r.avg).bg } });
            types[r.type_name].n += num(r.n); types[r.type_name].s += num(r.avg) * num(r.n);
        });
        const data = Object.values(types).map(t => { const avg = t.s / (t.n || 1); return { name: t.name, avg, typeId: t.typeId, children: t.children, itemStyle: { color: D.heatColor(avg).bg } }; });
        D.chart('chSunburst', {
            tooltip: { formatter: p => p.data && p.data.avg != null ? ttHead(p.treePathInfo.map(x => x.name).filter(Boolean).join(' › ')) + ttRow(toneColor(p.data.avg), 'Average', pctFmt(p.data.avg)) : '' },
            series: [{
                type: 'sunburst', data, radius: ['14%', '96%'], sort: null, nodeClick: false,
                itemStyle: { borderColor: '#fff', borderWidth: 2 },
                label: { show: false },
                levels: [{}, { r0: '14%', r: '44%', label: { show: true, rotate: 'tangential', fontSize: 10, color: INK.primary, minAngle: 18, formatter: p => D.truncate(p.name, 16) } }, { r0: '44%', r: '96%', label: { show: false } }]
            }]
        }, { onClick: p => { if (p.data && p.data.typeId) { const sel = document.getElementById('areaType'); sel.value = p.data.typeId; renderAreas(lastData); } } });
    }

    function renderAreaTypeSelect(d) {
        const sel = document.getElementById('areaType');
        const counts = {};
        (d.heatmap || []).forEach(r => { counts[r.type_id] = counts[r.type_id] || { name: r.type_name, n: 0 }; counts[r.type_id].n += num(r.n); });
        const list = Object.entries(counts).sort((a, b) => b[1].n - a[1].n);
        const prev = sel.value;
        sel.innerHTML = list.map(([id, v]) => '<option value="' + id + '">' + esc(v.name) + '</option>').join('');
        if (list.some(([id]) => id === prev)) sel.value = prev;
        if (!sel.dataset.wired) { sel.dataset.wired = '1'; sel.addEventListener('change', () => renderAreas(lastData)); }
    }

    function renderAreas(d) {
        const sel = document.getElementById('areaType');
        const rows = (d.heatmap || []).filter(r => String(r.type_id) === sel.value).sort((a, b) => num(b.display_order) - num(a.display_order));
        D.setCardData('areas', 'thematic-area-scores', [{ key: 'area_name', label: 'Thematic area' }, { key: 'n', label: 'Scored', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], rows.slice().reverse());
        if (!rows.length) return D.emptyChart('chAreas');
        D.chart('chAreas', {
            grid: { left: 8, right: 52, top: 8, bottom: 24, containLabel: true },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; return ttHead(r.area_name) + ttRow(toneColor(r.avg), 'Average', pctFmt(r.avg)) + ttRow(PAL[0], 'Times scored', r.n); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.area_name, 40)), axisLabel: { color: INK.secondary } },
            series: [{ type: 'bar', barMaxWidth: 18, data: rows.map(r => ({ value: +num(r.avg).toFixed(1), itemStyle: { color: toneColor(r.avg), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: 'right', formatter: '{c}%', color: INK.muted, fontSize: 11 }, markLine: D.thresholdLines('x') }]
        });
    }

    function renderWeights(d) {
        const names = { 10: 'Critical (10)', 5: 'Important (5)', 2: 'Standard (2)' };
        const rows = (d.byWeight || []).map(r => { const t = num(r.yes) + num(r.no) + num(r.na) || 1; return { weight: names[r.weight] || ('Weight ' + r.weight), yes: num(r.yes), no: num(r.no), na: num(r.na), yesPct: num(r.yes) / t * 100, noPct: num(r.no) / t * 100, naPct: num(r.na) / t * 100, compliance: num(r.yes) / ((num(r.yes) + num(r.no)) || 1) * 100 }; });
        D.setCardData('weights', 'compliance-by-weight', [{ key: 'weight', label: 'Item weight' }, { key: 'yes', label: 'Yes', num: true }, { key: 'no', label: 'No', num: true }, { key: 'na', label: 'N/A', num: true }, { key: 'compliance', label: 'Compliance % (Yes of Yes+No)', num: true, fmt: v => pctFmt(v) }], rows);
        if (!rows.length) return D.emptyChart('chWeights');
        const ser = [
            { k: 'yesPct', n: 'Yes', c: STATUS.good }, { k: 'noPct', n: 'No', c: STATUS.bad }, { k: 'naPct', n: 'N/A', c: STATUS.na }
        ];
        D.chart('chWeights', {
            grid: { left: 8, right: 16, top: 32, bottom: 24, containLabel: true },
            legend: { top: 0, left: 0 },
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => { const r = rows[ps[0].dataIndex]; return ttHead(r.weight + ' · compliance ' + pctFmt(r.compliance)) + ps.map(p => ttRow(p.color, p.seriesName, pctFmt(p.value) + ' (' + r[p.seriesName === 'N/A' ? 'na' : p.seriesName.toLowerCase()] + ')')).join(''); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => r.weight), inverse: true },
            series: ser.map((s, i) => ({ name: s.n, type: 'bar', stack: 'w', barMaxWidth: 40, data: rows.map(r => +r[s.k].toFixed(1)), itemStyle: { color: s.c, borderColor: '#fff', borderWidth: 1, borderRadius: i === ser.length - 1 ? [0, 4, 4, 0] : 0 }, label: { show: s.k !== 'naPct', formatter: p => p.value >= 10 ? Math.round(p.value) + '%' : '', color: '#fff', fontSize: 11, fontWeight: 600 } }))
        });
    }

    function renderGaps(d) {
        const rows = (d.gaps || []).map(r => Object.assign({}, r, { answered: num(r.yes) + num(r.no) }));
        const cols = [
            { key: 'question_text', label: 'Checklist item', html: (v, r) => '<div class="main" style="font-weight:500;white-space:normal;max-width:520px">' + esc(v) + '</div><div class="sub">' + esc(r.type_name) + ' › ' + esc(r.area_name) + '</div>' },
            { key: 'weight', label: 'Weight', num: true, html: v => num(v) >= 10 ? '<span class="cl-tag crit">Critical</span>' : num(v) >= 5 ? '<span class="cl-tag imp">Important</span>' : '<span class="cl-tag">Standard</span>' },
            { key: 'miss_rate', label: 'Missed', num: true, html: v => D.cells.databar(v, { color: STATUS.bad, fmt: x => pctFmt(x, 0) }) },
            { key: 'no', label: 'No', num: true },
            { key: 'answered', label: 'Answered', num: true }
        ];
        D.setCardData('gaps', 'most-missed-items', [{ key: 'question_text', label: 'Item' }, { key: 'type_name', label: 'Assessment type' }, { key: 'area_name', label: 'Thematic area' }, { key: 'weight', label: 'Weight', num: true }, { key: 'yes', label: 'Yes', num: true }, { key: 'no', label: 'No', num: true }, { key: 'na', label: 'N/A', num: true }, { key: 'miss_rate', label: 'Missed %', num: true }], rows);
        D.table('tbGaps', { rows, columns: cols, pageSize: 8, searchKeys: ['question_text', 'type_name', 'area_name'], searchPlaceholder: 'Search items', emptyText: 'No missed items in scope' });
    }

    // ------------------------------------------------------------- Workforce
    function renderImprovement(d) {
        const all = d.improvement || [];
        D.setCardData('improve', 'reassessment-progress', [{ key: 'worker_name', label: 'Provider' }, { key: 'type_name', label: 'Assessment type' }, { key: 'facility_name', label: 'Facility' }, { key: 'n', label: 'Assessments', num: true }, { key: 'first_pct', label: 'First %', num: true }, { key: 'last_pct', label: 'Latest %', num: true }, { key: 'delta', label: 'Change (pts)', num: true }], all);
        if (!all.length) return D.emptyChart('chImprove', 'No provider has been re-assessed on the same procedure yet', 'ti-repeat');
        // Biggest movers either way, most negative at the bottom
        const rows = all.slice().sort((a, b) => Math.abs(num(b.delta)) - Math.abs(num(a.delta))).slice(0, 14).sort((a, b) => num(a.delta) - num(b.delta));
        const labels = rows.map(r => D.truncate(r.worker_name, 24) + ' · ' + D.truncate(r.type_name, 16));
        D.chart('chImprove', {
            grid: { left: 8, right: 24, top: 32, bottom: 24, containLabel: true },
            legend: { top: 0, left: 0, data: ['First', 'Latest'] },
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => { const r = rows[ps[0].dataIndex]; return ttHead(r.worker_name + ' — ' + r.type_name) + ttRow('#B8C2BD', 'First (' + CL.fmtDate(r.first_date) + ')', pctFmt(r.first_pct)) + ttRow(toneColor(r.last_pct), 'Latest (' + CL.fmtDate(r.last_date) + ')', pctFmt(r.last_pct)) + ttRow(num(r.delta) >= 0 ? STATUS.good : STATUS.bad, 'Change', (num(r.delta) > 0 ? '+' : '') + num(r.delta).toFixed(1) + ' pts') + ttRow(PAL[0], 'Assessments', r.n); } },
            xAxis: { type: 'value', min: v => Math.max(0, Math.floor((v.min - 5) / 10) * 10), max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: labels, axisLabel: { fontSize: 11, color: INK.secondary } },
            series: [
                { type: 'custom', name: 'change', renderItem: (params, api) => {
                    const a = api.coord([api.value(0), api.value(2)]), b = api.coord([api.value(1), api.value(2)]);
                    return { type: 'line', shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: { stroke: api.value(1) >= api.value(0) ? '#9FD0B5' : '#F1B8B2', lineWidth: 4, lineCap: 'round' } };
                }, encode: { x: [0, 1], y: 2 }, data: rows.map((r, i) => [num(r.first_pct), num(r.last_pct), i]), silent: true, z: 1 },
                { name: 'First', type: 'scatter', symbolSize: 10, data: rows.map(r => +num(r.first_pct).toFixed(1)).map((v, i) => [v, i]), itemStyle: { color: '#fff', borderColor: '#8A968F', borderWidth: 2 }, z: 2 },
                { name: 'Latest', type: 'scatter', symbolSize: 12, itemStyle: { color: '#3D4A44' }, data: rows.map((r, i) => ({ value: [+num(r.last_pct).toFixed(1), i], itemStyle: { color: toneColor(r.last_pct), borderColor: '#fff', borderWidth: 2 }, label: { position: num(r.delta) < 0 ? 'left' : 'right' } })), z: 3, label: { show: true, distance: 8, fontSize: 10, color: INK.muted, formatter: p => { const r = rows[p.data.value[1]]; return (num(r.delta) > 0 ? '+' : '') + num(r.delta).toFixed(1); } } }
            ]
        });
    }

    function renderCalendar(d) {
        const cal = d.calendar || [];
        D.setCardData('calendar', 'assessment-activity', [{ key: 'day', label: 'Date' }, { key: 'n', label: 'Assessments', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }], cal);
        if (!cal.length) return D.emptyChart('chCalendar', 'No activity in scope', 'ti-calendar');
        const last = cal[cal.length - 1].day;
        const end = new Date(last + 'T00:00:00');
        const start = new Date(end); start.setDate(start.getDate() - 364);
        const first = new Date(cal[0].day + 'T00:00:00');
        const from = first > start ? first : start;
        from.setDate(1);
        const months = Math.max(1, (end.getFullYear() - from.getFullYear()) * 12 + end.getMonth() - from.getMonth() + 1);
        const max = Math.max(...cal.map(c => num(c.n)));
        D.chart('chCalendar', {
            tooltip: { formatter: p => ttHead(CL.fmtDate(p.value[0])) + ttRow(SEQ[5], 'Assessments', p.value[1]) },
            visualMap: { show: true, min: 0, max: Math.max(1, max), orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, itemWidth: 10, calculable: false, inRange: { color: SEQ.slice(1) }, text: ['More', 'Less'], textStyle: { color: INK.muted, fontSize: 11 } },
            calendar: {
                top: 28, left: 36, right: 12, bottom: 48, cellSize: ['auto', months > 6 ? 'auto' : 18],
                orient: months > 6 ? 'horizontal' : 'horizontal',
                range: [from.toISOString().slice(0, 10), last],
                itemStyle: { borderColor: '#fff', borderWidth: 2, color: '#F4F7F5' },
                splitLine: { show: false }, yearLabel: { show: false },
                dayLabel: { firstDay: 1, nameMap: ['S', 'M', 'T', 'W', 'T', 'F', 'S'], color: INK.muted, fontSize: 10 },
                monthLabel: { color: INK.muted, fontSize: 11 }
            },
            series: [{ type: 'heatmap', coordinateSystem: 'calendar', data: cal.map(c => [c.day, num(c.n)]) }]
        });
    }

    function renderWorkers(d) {
        const rows = d.workers || [];
        const cols = [
            { key: 'worker_name', label: 'Provider', html: (v, r) => '<div class="cl-cell-main"><span class="cl-avatar soft">' + esc(CL.initials(v)) + '</span><div><div class="main">' + esc(v) + '</div><div class="sub">' + esc(r.facility_name) + ' · ' + esc(r.district_name) + '</div></div></div>' },
            { key: 'n', label: 'Assessments', num: true },
            { key: 'latest', label: 'Latest score', num: true, html: v => D.cells.databar(v) },
            { key: 'avg', label: 'Average', num: true, fmt: v => pctFmt(v) },
            { key: 'level', label: 'Level', sort: false, html: (v, r) => D.cells.level(r.latest) },
            { key: 'last_date', label: 'Last assessed', fmt: v => CL.fmtDate(v) },
            { key: 'go', label: '', sort: false, html: (v, r) => '<a class="cl-icon-btn" href="health-worker-performance.html?id=' + r.health_worker_id + '" title="Open performance profile"><i class="ti ti-chevron-right"></i></a>' }
        ];
        D.setCardData('workers', 'providers', [{ key: 'worker_name', label: 'Provider' }, { key: 'facility_name', label: 'Facility' }, { key: 'district_name', label: 'District' }, { key: 'n', label: 'Assessments', num: true }, { key: 'latest', label: 'Latest %', num: true }, { key: 'avg', label: 'Average %', num: true }, { key: 'last_date', label: 'Last assessed' }], rows);
        D.table('tbWorkers', { rows, columns: cols, sortKey: 'latest', sortDir: 'asc', pageSize: 10, searchKeys: ['worker_name', 'facility_name', 'district_name'], searchPlaceholder: 'Search provider or facility', onRowClick: r => { window.location.href = 'health-worker-performance.html?id=' + r.health_worker_id; } });
    }

    // ------------------------------------------------------------- Assessors
    function renderCalibration(d) {
        const rows = d.assessors || [];
        const k = d.kpis || {};
        const mean = num(k.avg_score), sd = num(k.stddev);
        D.setCardData('calib', 'assessor-calibration', [{ key: 'assessor', label: 'Assessor' }, { key: 'n', label: 'Assessments', num: true }, { key: 'avg', label: 'Average %', num: true, fmt: v => pctFmt(v) }, { key: 'sd', label: 'Std dev', num: true, fmt: v => num(v).toFixed(1) }, { key: 'workers', label: 'Providers', num: true }], rows);
        if (!rows.length) return D.emptyChart('chCalib');
        const maxW = Math.max(...rows.map(r => num(r.workers)), 1);
        D.chart('chCalib', {
            grid: { left: 48, right: 24, top: 20, bottom: 40 },
            tooltip: { trigger: 'item', formatter: p => { const r = rows[p.dataIndex]; const z = sd ? (num(r.avg) - mean) / sd : 0; return ttHead(r.assessor) + ttRow(toneColor(r.avg), 'Average given', pctFmt(r.avg)) + ttRow(PAL[0], 'Assessments', r.n) + ttRow('#B8C2BD', 'Providers', r.workers) + ttRow('#B8C2BD', 'Spread (SD)', num(r.sd).toFixed(1)) + (Math.abs(z) > 1 ? '<div style="margin-top:6px;color:' + STATUS.warn + ';font-weight:600">' + (z > 0 ? 'Scores notably higher than peers' : 'Scores notably lower than peers') + '</div>' : ''); } },
            xAxis: { type: 'value', name: 'Assessments', nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: INK.muted, fontSize: 11 }, minInterval: 1, splitLine: { show: true, lineStyle: { color: INK.grid } } },
            yAxis: { type: 'value', name: 'Average score', nameTextStyle: { color: INK.muted, fontSize: 11, align: 'left' }, min: v => Math.max(0, Math.floor((Math.min(v.min, mean - sd) - 5) / 10) * 10), max: 100, axisLabel: { formatter: '{value}%' } },
            series: [{
                type: 'scatter',
                data: rows.map(r => ({ value: [num(r.n), +num(r.avg).toFixed(1)], itemStyle: { color: toneColor(r.avg), opacity: .85, borderColor: '#fff', borderWidth: 2 } })),
                symbolSize: (v, p) => 12 + 22 * Math.sqrt(num(rows[p.dataIndex].workers) / maxW),
                label: { show: true, position: 'right', formatter: p => D.truncate(rows[p.dataIndex].assessor, 18), color: INK.secondary, fontSize: 11 },
                labelLayout: { hideOverlap: true },
                markArea: sd ? { silent: true, itemStyle: { color: 'rgba(15,107,76,.06)' }, data: [[{ yAxis: Math.max(0, mean - sd) }, { yAxis: Math.min(100, mean + sd) }]] } : undefined,
                markLine: { silent: true, symbol: 'none', lineStyle: { color: '#0F6B4C', type: 'solid', width: 1 }, label: { formatter: 'Mean ' + mean.toFixed(1) + '%', color: '#0F6B4C', fontSize: 10, position: 'insideEndTop' }, data: [{ yAxis: +mean.toFixed(1) }] }
            }]
        });
    }

    function renderAssessorMix(d) {
        const rows = (d.assessors || []).slice(0, 12).reverse();
        if (!rows.length) return D.emptyChart('chAssessorMix');
        const pct = (r, key) => { const t = num(r.proficient) + num(r.competent) + num(r.not_acceptable) || 1; return +(num(r[key]) / t * 100).toFixed(1); };
        D.setCardData('assessorMix', 'assessor-level-mix', [{ key: 'assessor', label: 'Assessor' }, { key: 'proficient', label: 'Proficient', num: true }, { key: 'competent', label: 'Competent', num: true }, { key: 'not_acceptable', label: 'Not Acceptable', num: true }], rows.slice().reverse());
        D.chart('chAssessorMix', {
            grid: { left: 8, right: 16, top: 32, bottom: 24, containLabel: true },
            legend: { top: 0, left: 0, data: LEVELS.map(l => l.label) },
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => { const r = rows[ps[0].dataIndex]; return ttHead(r.assessor + ' · ' + r.n + ' assessments') + ps.map(p => ttRow(p.color, p.seriesName, pctFmt(p.value))).join(''); } },
            xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
            yAxis: { type: 'category', data: rows.map(r => D.truncate(r.assessor, 20)) },
            series: LEVELS.map((l, i) => ({ name: l.label, type: 'bar', stack: 'm', barMaxWidth: 18, data: rows.map(r => pct(r, l.key)), itemStyle: { color: l.color, borderColor: '#fff', borderWidth: 1, borderRadius: i === LEVELS.length - 1 ? [0, 4, 4, 0] : 0 } }))
        });
    }

    function renderAssessors(d) {
        const rows = d.assessors || [];
        const k = d.kpis || {};
        const mean = num(k.avg_score), sd = num(k.stddev);
        const cols = [
            { key: 'assessor', label: 'Assessor', html: v => '<div class="cl-cell-main"><span class="cl-avatar soft">' + esc(CL.initials(v)) + '</span><span class="main">' + esc(v) + '</span></div>' },
            { key: 'n', label: 'Assessments', num: true },
            { key: 'workers', label: 'Providers', num: true },
            { key: 'facilities', label: 'Facilities', num: true },
            { key: 'avg', label: 'Average given', num: true, html: v => D.cells.databar(v) },
            { key: 'gap', label: 'vs mean', num: true, html: (v, r) => D.cells.delta(num(r.avg) - mean) },
            { key: 'sd', label: 'Spread (SD)', num: true, fmt: v => num(v).toFixed(1) },
            { key: 'mix', label: 'Level mix', sort: false, html: (v, r) => D.cells.mix(r) },
            { key: 'flag', label: 'Calibration', sort: false, html: (v, r) => { const z = sd ? (num(r.avg) - mean) / sd : 0; return Math.abs(z) > 1 ? '<span class="cl-pill warn sm">' + (z > 0 ? 'Lenient?' : 'Strict?') + '</span>' : '<span class="cl-pill nodot sm">Within range</span>'; } }
        ];
        rows.forEach(r => { r.gap = num(r.avg) - mean; });
        D.setCardData('assessors', 'assessor-register', [{ key: 'assessor', label: 'Assessor' }, { key: 'n', label: 'Assessments', num: true }, { key: 'workers', label: 'Providers', num: true }, { key: 'facilities', label: 'Facilities', num: true }, { key: 'avg', label: 'Average %', num: true }, { key: 'gap', label: 'vs mean (pts)', num: true }, { key: 'sd', label: 'Std dev', num: true }], rows);
        D.table('tbAssessors', { rows, columns: cols, sortKey: 'n', pageSize: 10, searchKeys: ['assessor'], searchPlaceholder: 'Search assessor' });
    }
})();
