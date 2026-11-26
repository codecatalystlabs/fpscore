// Health worker performance — overall score, thematic-area breakdown, question drawer, history.
(function () {
    'use strict';

    const esc = CL.esc;
    const $ = (id) => document.getElementById(id);

    let healthWorkerId = null;
    let history;               // all assessments for this worker (newest first); undefined until loaded
    let loadSeq = 0;

    function log(action, data) {
        if (window.EventLogger) {
            try { window.EventLogger.log('performance', action, Object.assign({ healthWorkerId, timestamp: new Date().toISOString() }, data || {})); } catch (e) { /* ignore */ }
        }
    }

    function dateParams() {
        const p = new URLSearchParams();
        const s = $('startDate').value, e = $('endDate').value;
        if (s) p.append('startDate', s);
        if (e) p.append('endDate', e);
        return p;
    }

    function inRange(dateStr) {
        const s = $('startDate').value, e = $('endDate').value;
        const d = String(dateStr || '').slice(0, 10);
        if (s && d < s) return false;
        if (e && d > e) return false;
        return true;
    }

    function pick(o, a, b) { return o[a] != null ? o[a] : o[b]; }

    // ------------------------------------------------------------ init
    function init() {
        if (!localStorage.getItem('token')) { window.location.href = '/'; return; }

        const qs = new URLSearchParams(window.location.search);
        healthWorkerId = qs.get('id');
        if (qs.get('startDate')) $('startDate').value = qs.get('startDate');
        if (qs.get('endDate')) $('endDate').value = qs.get('endDate');
        log('page_load', { startDate: qs.get('startDate'), endDate: qs.get('endDate') });

        if (!healthWorkerId) {
            renderFatal('No health worker selected', 'Open a health worker from the register to see their performance.');
            return;
        }

        $('btnNewAssessment').href = 'home.html?healthWorkerId=' + encodeURIComponent(healthWorkerId);
        $('btnExport').addEventListener('click', exportReport);
        $('filterBtn').addEventListener('click', refresh);
        $('clearBtn').addEventListener('click', () => { $('startDate').value = ''; $('endDate').value = ''; refresh(); });

        refresh();
        loadHistory();
    }

    function refresh() {
        $('clearBtn').hidden = !($('startDate').value || $('endDate').value);
        loadPerformance();
        renderHistory();
    }

    function renderFatal(title, sub) {
        $('healthWorkerName').textContent = 'Health worker';
        $('lastAssessed').textContent = 'not available';
        document.querySelector('.cl-page').innerHTML =
            '<div class="cl-page-head"><div><div class="cl-crumb"><a href="health-workers.html">Health Workers</a> / Performance</div>' +
            '<h1 class="cl-title">Health worker performance</h1></div></div>' +
            '<section class="cl-card">' + CL.empty(title, sub, 'ti-user-x') +
            '<div style="display:flex;justify-content:center"><a class="cl-btn cl-btn-ghost" href="health-workers.html"><i class="ti ti-arrow-left"></i> Back to health workers</a></div></section>';
    }

    // ------------------------------------------------------------ performance
    async function loadPerformance() {
        const seq = ++loadSeq;
        const container = $('thematicScoresContainer');
        container.innerHTML = CL.loading('Loading thematic areas…');
        let data;
        try {
            data = await CL.api('/api/health-workers/' + encodeURIComponent(healthWorkerId) + '/performance?' + dateParams().toString());
        } catch (e) {
            if (seq !== loadSeq) return;
            if (/not found/i.test(e.message)) { renderFatal('Health worker not found', 'They may have been removed, or are outside your assigned areas.'); return; }
            container.innerHTML = CL.empty('Could not load performance', e.message, 'ti-alert-octagon');
            return;
        }
        if (seq !== loadSeq) return;

        const hw = data.healthWorker || {};
        const seen = new Set();
        const scores = (data.thematicScores || []).filter(s => !seen.has(s.id) && seen.add(s.id));
        const avg = Number(data.averageScore) || 0;
        const count = Number(data.assessedCount) || 0;

        // Profile
        $('healthWorkerName').textContent = hw.fullName || 'Health worker';
        document.title = (hw.fullName || 'Health worker') + ' · Performance';
        $('hwAvatar').textContent = CL.initials(hw.fullName);
        $('facilityName').textContent = hw.facilityName || '—';
        $('locationLine').textContent = [hw.subcountyName, hw.districtName, hw.regionName].filter(Boolean).join(' · ') || '—';
        $('email').textContent = hw.email || '—';
        $('phoneNumber').textContent = hw.phoneNumber || '—';

        // Hero
        const t = CL.tone(avg);
        const big = $('averageScore');
        const bar = $('averageBar');
        if (count) {
            big.textContent = avg.toFixed(1) + '%';
            big.className = 'big tone-' + t.key;
            $('levelPill').innerHTML = CL.levelPill(t.label);
            bar.className = t.key;
            bar.style.width = Math.max(0, Math.min(100, avg)).toFixed(1) + '%';
        } else {
            big.textContent = '—';
            big.className = 'big text-faint';
            $('levelPill').innerHTML = '<span class="cl-pill nodot">No results</span>';
            bar.style.width = '0';
        }
        $('assessedCount').textContent = 'Based on ' + count + ' thematic area' + (count === 1 ? '' : 's') + ' assessed' +
            (($('startDate').value || $('endDate').value) ? ' in the selected period' : '');

        // Rows
        if (!scores.length) {
            container.innerHTML = CL.empty('No thematic area scores', ($('startDate').value || $('endDate').value)
                ? 'No assessments fall in the selected period.' : 'This health worker has not been assessed yet.', 'ti-clipboard');
            return;
        }
        container.innerHTML = scores.map((s, i) => {
            const pct = Number(s.percentage) || 0;
            return '<div class="cl-row clickable hp-ta-grid" data-i="' + i + '" role="button" tabindex="0">' +
                '<div class="hp-ta-name"><b>' + esc(s.name) + '</b><span>' + esc(s.assessmentType) +
                ' · ' + s.assessmentCount + ' assessment' + (s.assessmentCount === 1 ? '' : 's') + '</span></div>' +
                '<div class="hp-score">' + CL.scoreBar(pct) + '</div>' +
                '<div class="hp-pts">' + CL.fmtNum(s.totalAchieved) + ' / ' + CL.fmtNum(s.totalPossible) + '</div>' +
                '<div class="hp-status">' + CL.pctPill(pct) + '</div>' +
                '<i class="ti ti-chevron-right hp-chev"></i></div>';
        }).join('');
        container.querySelectorAll('[data-i]').forEach(row => {
            const open = () => {
                const s = scores[Number(row.dataset.i)];
                log('thematic_area_click', { thematicAreaId: s.id, thematicAreaName: s.name, percentage: s.percentage });
                openThematicArea(s);
            };
            row.addEventListener('click', open);
            row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
        });
    }

    // ------------------------------------------------------------ drawer: questions & responses
    function responsePill(r) {
        if (r === 'Yes') return '<span class="cl-pill good">Yes</span>';
        if (r === 'No') return '<span class="cl-pill bad">No</span>';
        return '<span class="cl-pill nodot">N/A</span>';
    }
    function weightTag(w) {
        w = Number(w) || 0;
        if (w >= 10) return '<span class="cl-tag crit">Critical · ' + w + ' pts</span>';
        if (w >= 5) return '<span class="cl-tag imp">Important · ' + w + ' pts</span>';
        return '<span class="cl-tag">' + w + ' pts</span>';
    }

    async function openThematicArea(score) {
        const drawer = CL.drawer({
            eyebrow: score.assessmentType,
            title: score.name,
            body: CL.loading('Loading questions…'),
            wide: true
        });
        let data;
        try {
            data = await CL.api('/api/health-workers/' + encodeURIComponent(healthWorkerId) + '/thematic-areas/' + score.id + '/details?' + dateParams().toString());
        } catch (e) {
            drawer.querySelector('.cl-drawer-body').innerHTML = CL.empty('Could not load details', e.message, 'ti-alert-octagon');
            return;
        }
        if (!document.body.contains(drawer)) return; // closed meanwhile

        const perf = data.performance || {};
        const pct = Number(perf.percentage) || 0;
        const t = CL.tone(pct);
        // Questions with their response history (newest first). allQuestions arrives without
        // responses from the API, so build the list from the grouped arrays.
        const questions = [].concat(data.yesQuestions || [], data.noQuestions || [], data.naQuestions || [])
            .filter(q => q.responses && q.responses.length)
            .sort((a, b) => (a.displayOrder || 0) - (b.displayOrder || 0));
        const assessments = data.assessments || [];

        const head =
            '<div class="hp-dsum"><span class="pct tone-' + t.key + '">' + pct.toFixed(1) + '%</span>' + CL.levelPill(t.label) +
            '<span class="text-muted" style="font-size:13px">' + CL.fmtNum(perf.totalAchieved) + ' of ' + CL.fmtNum(perf.totalPossible) + ' points</span></div>' +
            '<div class="cl-bar lg"><span class="' + t.key + '" style="width:' + Math.min(100, pct).toFixed(1) + '%"></span></div>' +
            '<div class="hp-counts">' +
            '<div><div class="k">Yes</div><div class="v tone-good">' + (perf.yesCount || 0) + '</div></div>' +
            '<div><div class="k">No</div><div class="v tone-bad">' + (perf.noCount || 0) + '</div></div>' +
            '<div><div class="k">N/A</div><div class="v">' + (perf.naCount || 0) + '</div></div>' +
            '<div><div class="k">Assessments</div><div class="v">' + (perf.assessmentCount || 0) + '</div></div></div>' +
            '<div class="cl-seg sm" role="tablist">' +
            '<button type="button" class="active" data-f="all">All · ' + questions.length + '</button>' +
            '<button type="button" data-f="No">No · ' + (data.noQuestions || []).length + '</button>' +
            '<button type="button" data-f="Yes">Yes · ' + (data.yesQuestions || []).length + '</button>' +
            '<button type="button" data-f="NA">N/A · ' + (data.naQuestions || []).length + '</button></div>';

        const qHtml = questions.map(q => {
            const latest = q.responses[0];
            const older = q.responses.slice(1);
            return '<div class="cl-q" data-r="' + esc(latest.response) + '">' +
                '<div style="min-width:0">' +
                '<div class="cl-q-text' + (Number(q.scoreWeight) >= 10 || q.isCritical ? ' critical' : '') + '">' + esc(q.text) + '</div>' +
                '<div class="cl-q-meta">' + weightTag(q.scoreWeight) +
                '<span>Earned ' + latest.pointsEarned + ' pts</span>' +
                '<span><i class="ti ti-calendar"></i> Last answered ' + CL.fmtDate(latest.date) + '</span></div>' +
                (older.length ? '<div class="hp-q-hist">' + older.map(r =>
                    '<span>' + CL.fmtDate(r.date) + ' · ' + esc(r.response === 'NA' ? 'N/A' : r.response) + ' · ' + r.pointsEarned + ' pts</span>').join('') + '</div>' : '') +
                '</div>' + responsePill(latest.response) + '</div>';
        }).join('');

        const aHtml = assessments.map(a => {
            const ap = Number(a.percentageScore) || 0;
            return '<div class="hp-assess">' +
                '<div class="cl-between"><div><b>' + CL.fmtDateTime(a.createdAt) + '</b>' +
                (a.assessmentType ? '<span class="text-muted" style="font-size:13px"> · ' + esc(a.assessmentType) + '</span>' : '') + '</div>' +
                '<span class="hp-pts">' + a.achievedScore + ' / ' + a.possibleScore + ' pts</span></div>' +
                CL.scoreBar(ap, { size: 'sm' }) +
                ((a.assessorName || a.notes) ? '<div class="cl-q-meta" style="margin-top:0">' +
                    (a.assessorName ? '<span><i class="ti ti-user-check"></i> ' + esc(a.assessorName) + '</span>' : '') +
                    (a.notes ? '<span><i class="ti ti-note"></i> ' + esc(a.notes) + '</span>' : '') + '</div>' : '') +
                '</div>';
        }).join('');

        const body =
            '<div class="cl-section-label">Questions and responses</div>' +
            '<div id="hpQuestions">' + (qHtml || CL.empty('No responses recorded', 'No questions were answered in this area for the selected period.', 'ti-message')) + '</div>' +
            '<div class="cl-section-label" style="padding-top:24px">Assessments in this area · ' + assessments.length + '</div>' +
            (aHtml || CL.empty('No assessments', '', 'ti-clipboard'));

        drawer.querySelector('.cl-drawer-head').insertAdjacentHTML('beforeend', head);
        drawer.querySelector('.cl-drawer-body').innerHTML = body;

        drawer.querySelectorAll('.cl-seg [data-f]').forEach(btn => btn.addEventListener('click', () => {
            drawer.querySelectorAll('.cl-seg [data-f]').forEach(b => b.classList.toggle('active', b === btn));
            const f = btn.dataset.f;
            drawer.querySelectorAll('#hpQuestions .cl-q').forEach(q => { q.hidden = f !== 'all' && q.dataset.r !== f; });
        }));
    }

    // ------------------------------------------------------------ history
    async function loadHistory() {
        try {
            const d = await CL.api('/api/health-workers/' + encodeURIComponent(healthWorkerId) + '/assessments?healthWorkerId=' + encodeURIComponent(healthWorkerId));
            history = (d.assessments || []).map(a => ({
                id: pick(a, 'ID', 'id'),
                type: pick(a, 'AssessmentType', 'assessmentType'),
                pct: Number(pick(a, 'Percentage', 'percentage')) || 0,
                level: pick(a, 'PerformanceLevel', 'performanceLevel'),
                createdAt: pick(a, 'CreatedAt', 'createdAt'),
                facility: pick(a, 'FacilityName', 'facilityName')
            }));
        } catch (e) {
            history = null;
            if (!$('historyTable')) return;
            $('historyTable').innerHTML = '<tr><td colspan="6">' + CL.empty('Could not load assessment history', e.message, 'ti-alert-octagon') + '</td></tr>';
            $('lastAssessed').textContent = 'last assessed —';
            return;
        }
        if (!$('historyTable')) return;
        $('lastAssessed').textContent = history.length ? 'last assessed ' + CL.fmtDate(history[0].createdAt) : 'not yet assessed';
        renderHistory();
    }

    function renderHistory() {
        if (!Array.isArray(history) || !$('historyTable')) return;
        const rows = history.filter(a => inRange(a.createdAt));
        const filtered = $('startDate').value || $('endDate').value;
        $('historySub').textContent = filtered
            ? rows.length + ' of ' + history.length + ' assessments in the selected period.'
            : history.length + ' assessment' + (history.length === 1 ? '' : 's') + ' recorded for this health worker.';
        $('historySpark').innerHTML = sparkline(rows.slice().reverse());

        if (!rows.length) {
            $('historyTable').innerHTML = '<tr><td colspan="6">' + CL.empty(filtered ? 'No assessments in this period' : 'No assessments yet',
                filtered ? 'Clear the period filter to see all assessments.' : 'Completed assessments will be listed here.', 'ti-history') + '</td></tr>';
            return;
        }
        $('historyTable').innerHTML = rows.map(a =>
            '<tr class="clickable" data-href="view-assessment.html?id=' + encodeURIComponent(a.id) + '">' +
            '<td class="strong">' + CL.fmtDate(a.createdAt) + '</td>' +
            '<td>' + esc(a.type || '—') + '</td>' +
            '<td class="muted">' + esc(a.facility || '—') + '</td>' +
            '<td>' + CL.scoreBar(a.pct, { size: 'sm' }) + '</td>' +
            '<td>' + CL.levelPill(a.level || CL.tone(a.pct).label, true) + '</td>' +
            '<td style="text-align:right"><a class="cl-icon-btn" href="view-assessment.html?id=' + encodeURIComponent(a.id) + '" title="View assessment" aria-label="View assessment"><i class="ti ti-chevron-right"></i></a></td>' +
            '</tr>').join('');
        $('historyTable').querySelectorAll('tr[data-href]').forEach(tr => tr.addEventListener('click', (e) => {
            if (!e.target.closest('a')) window.location.href = tr.dataset.href;
        }));
    }

    // Oldest → newest, simple inline SVG with 70% / 90% guide lines
    function sparkline(points) {
        if (points.length < 2) return '';
        const W = 160, H = 40, P = 4;
        const x = (i) => P + i * (W - 2 * P) / (points.length - 1);
        const y = (v) => H - P - Math.max(0, Math.min(100, v)) / 100 * (H - 2 * P);
        const path = points.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.pct).toFixed(1)).join(' ');
        const last = points[points.length - 1];
        const t = CL.tone(last.pct);
        const delta = last.pct - points[0].pct;
        const deltaCls = Math.abs(delta) < 0.05 ? 'text-muted' : (delta > 0 ? 'tone-good' : 'tone-bad');
        const arrow = Math.abs(delta) < 0.05 ? 'ti-minus' : (delta > 0 ? 'ti-arrow-up-right' : 'ti-arrow-down-right');
        return '<span class="hp-trend ' + deltaCls + '" title="Change from first to latest assessment in view"><i class="ti ' + arrow + '"></i> ' +
            (delta > 0 ? '+' : '') + delta.toFixed(1) + ' pts</span>' +
            '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Score trend across ' + points.length + ' assessments">' +
            '<line x1="0" x2="' + W + '" y1="' + y(90).toFixed(1) + '" y2="' + y(90).toFixed(1) + '" stroke="var(--cl-line)" stroke-dasharray="3 3"/>' +
            '<line x1="0" x2="' + W + '" y1="' + y(70).toFixed(1) + '" y2="' + y(70).toFixed(1) + '" stroke="var(--cl-line)" stroke-dasharray="3 3"/>' +
            '<path d="' + path + '" fill="none" stroke="var(--cl-green)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>' +
            '<circle cx="' + x(points.length - 1).toFixed(1) + '" cy="' + y(last.pct).toFixed(1) + '" r="3.5" fill="' + (t.bar || t.color) + '"/>' +
            '</svg>';
    }

    // ------------------------------------------------------------ export (existing PDF report endpoint, filtered to this worker)
    async function exportReport() {
        const btn = $('btnExport');
        const p = dateParams();
        p.append('healthWorkerId', healthWorkerId);
        btn.disabled = true;
        try {
            const resp = await fetch('/api/reports/assessments/pdf?' + p.toString(), { headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } });
            if (!resp.ok) throw new Error((await resp.text()) || resp.statusText);
            const blob = await resp.blob();
            if (!blob.size) { CL.toast('Nothing to export for this period', 'warn'); return; }
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            const name = ($('healthWorkerName').textContent || 'health-worker').trim().replace(/[^\w]+/g, '-').toLowerCase();
            a.download = name + '-performance-' + new Date().toISOString().slice(0, 10) + '.pdf';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 200);
            log('export_report', {});
        } catch (e) {
            CL.toast('Export failed: ' + e.message, 'bad');
        } finally {
            btn.disabled = false;
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
