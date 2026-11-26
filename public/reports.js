// Reports — filter assessments, preview with summary tiles, export PDF / XLS.
(function () {
    'use strict';
    if (!localStorage.getItem('token')) { window.location.href = '/'; return; }

    const esc = CL.esc;
    const $ = (id) => document.getElementById(id);
    const PAGE_SIZE = 25;

    let previewRows = [];
    let previewPage = 1;
    let sort = { key: 'createdAt', dir: -1 };
    let urlHealthWorker = null;   // { id, name } when opened as reports.html?healthWorkerId=…

    function asList(d) { return Array.isArray(d) ? d : []; }
    function isRestricted(el) { return el.disabled && el.classList.contains('bg-light'); } // set by admin-restrictions.js

    function fillSelect(el, items, placeholder, keepDisabled) {
        if (!el) return;
        el.innerHTML = '<option value="">' + esc(placeholder) + '</option>' + asList(items).map(item =>
            '<option value="' + esc(item.id) + '">' + esc(item.name || item.fullName || item.full_name || ('#' + item.id)) + '</option>').join('');
        el.disabled = !!keepDisabled;
    }

    async function fetchList(path) {
        try { return asList(await CL.api(path)); } catch (e) { return []; }
    }

    function setDateRangeFromPeriod(period) {
        const start = $('filterStartDate');
        const end = $('filterEndDate');
        const today = new Date();
        const iso = d => d.toISOString().slice(0, 10);
        end.value = iso(today);
        if (period === '30d') { const s = new Date(today); s.setDate(s.getDate() - 30); start.value = iso(s); }
        else if (period === '90d') { const s = new Date(today); s.setDate(s.getDate() - 90); start.value = iso(s); }
        else if (period === 'ytd') { start.value = today.getFullYear() + '-01-01'; }
        else if (period === 'all') { start.value = ''; end.value = ''; }
    }

    function buildFilterParams() {
        const params = new URLSearchParams();
        const map = {
            regionId: 'filterRegion',
            districtId: 'filterDistrict',
            subcountyId: 'filterSubcounty',
            facilityId: 'filterFacility',
            healthWorkerId: 'filterHealthWorker',
            assessmentTypeId: 'filterAssessmentType',
            thematicAreaId: 'filterThematicArea',
            performanceLevel: 'filterPerformance',
            startDate: 'filterStartDate',
            endDate: 'filterEndDate'
        };
        Object.keys(map).forEach(key => {
            const el = $(map[key]);
            if (el && el.value) params.append(key, el.value);
        });
        if (urlHealthWorker && !params.has('healthWorkerId')) params.append('healthWorkerId', urlHealthWorker.id);
        return params;
    }

    // ------------------------------------------------------------ filter data
    async function loadBaseFilters() {
        const [regions, types] = await Promise.all([fetchList('/api/regions'), fetchList('/api/assessment-types')]);
        const regionSelect = $('filterRegion');
        if (!isRestricted(regionSelect)) {
            fillSelect(regionSelect, regions, 'All regions');
        } else {
            regions.forEach(r => {
                if (![...regionSelect.options].some(o => o.value === String(r.id))) {
                    regionSelect.insertAdjacentHTML('beforeend', '<option value="' + esc(r.id) + '">' + esc(r.name) + '</option>');
                }
            });
        }
        fillSelect($('filterAssessmentType'), types, 'All types');
    }

    function bindCascades() {
        $('filterPeriod').addEventListener('change', function () {
            if (this.value !== 'custom') setDateRangeFromPeriod(this.value);
        });
        ['filterStartDate', 'filterEndDate'].forEach(id => $(id).addEventListener('change', () => { $('filterPeriod').value = 'custom'; }));

        $('filterRegion').addEventListener('change', async function () {
            fillSelect($('filterDistrict'), [], 'All districts', true);
            fillSelect($('filterSubcounty'), [], 'All subcounties', true);
            fillSelect($('filterFacility'), [], 'All facilities', true);
            fillSelect($('filterHealthWorker'), [], 'All health workers', true);
            if (!this.value) return;
            fillSelect($('filterDistrict'), await fetchList('/api/districts/' + encodeURIComponent(this.value)), 'All districts');
        });

        $('filterDistrict').addEventListener('change', async function () {
            fillSelect($('filterSubcounty'), [], 'All subcounties', true);
            fillSelect($('filterFacility'), [], 'All facilities', true);
            fillSelect($('filterHealthWorker'), [], 'All health workers', true);
            if (!this.value) return;
            fillSelect($('filterSubcounty'), await fetchList('/api/subcounties/' + encodeURIComponent(this.value)), 'All subcounties');
        });

        $('filterSubcounty').addEventListener('change', async function () {
            fillSelect($('filterFacility'), [], 'All facilities', true);
            fillSelect($('filterHealthWorker'), [], 'All health workers', true);
            if (!this.value) return;
            fillSelect($('filterFacility'), await fetchList('/api/facilities/' + encodeURIComponent(this.value)), 'All facilities');
        });

        $('filterFacility').addEventListener('change', async function () {
            fillSelect($('filterHealthWorker'), [], 'All health workers', true);
            if (!this.value) return;
            fillSelect($('filterHealthWorker'), await fetchList('/api/health-workers?facilityId=' + encodeURIComponent(this.value)), 'All health workers');
        });

        $('filterAssessmentType').addEventListener('change', async function () {
            fillSelect($('filterThematicArea'), [], 'All areas', true);
            if (!this.value) return;
            fillSelect($('filterThematicArea'), await fetchList('/api/assessment-types/' + encodeURIComponent(this.value) + '/thematic-areas'), 'All areas');
        });
    }

    // ------------------------------------------------------------ summary tiles
    function updateSummary(rows, loaded) {
        const n = rows.length;
        const pctOf = (k) => n ? Math.round(k / n * 100) + '% of results' : '';
        $('statCount').textContent = loaded ? CL.fmtNum(n) : '—';
        $('statCountSub').textContent = loaded ? (n ? 'Matching current filters' : 'No matches') : 'Run a preview to see results';
        $('matchBadge').textContent = loaded ? CL.fmtNum(n) + ' assessment' + (n === 1 ? '' : 's') : '';

        const prof = rows.filter(r => r.performanceLevel === 'Proficient').length;
        const comp = rows.filter(r => r.performanceLevel === 'Competent').length;
        const na = rows.filter(r => r.performanceLevel === 'Not Acceptable').length;
        $('statProf').textContent = loaded ? CL.fmtNum(prof) : '—';
        $('statComp').textContent = loaded ? CL.fmtNum(comp) : '—';
        $('statNA').textContent = loaded ? CL.fmtNum(na) : '—';
        $('statProfPct').textContent = n ? pctOf(prof) : '>90%';
        $('statCompPct').textContent = n ? pctOf(comp) : '70–90%';
        $('statNAPct').textContent = n ? pctOf(na) : '<70%';

        const avgEl = $('statAvg');
        if (!n) {
            avgEl.textContent = '—';
            avgEl.className = 'v';
            $('statDist').innerHTML = '';
            return;
        }
        const avg = rows.reduce((s, r) => s + Number(r.percentage || r.percentageScore || 0), 0) / n;
        avgEl.textContent = avg.toFixed(1) + '%';
        avgEl.className = 'v tone-' + CL.tone(avg).key;
        $('statDist').innerHTML =
            '<span style="width:' + (prof / n * 100) + '%;background:var(--cl-good)" title="Proficient"></span>' +
            '<span style="width:' + (comp / n * 100) + '%;background:var(--cl-warn-bar)" title="Competent"></span>' +
            '<span style="width:' + (na / n * 100) + '%;background:var(--cl-bad)" title="Not Acceptable"></span>';
    }

    // ------------------------------------------------------------ preview table
    function sortRows() {
        const k = sort.key, d = sort.dir;
        const val = (r) => k === 'percentage' ? Number(r.percentage || r.percentageScore || 0) : String(r[k] || '').toLowerCase();
        previewRows.sort((a, b) => { const x = val(a), y = val(b); return x < y ? -d : x > y ? d : 0; });
    }

    function th(label, key) {
        const icon = sort.key === key ? (sort.dir > 0 ? 'ti-arrow-up' : 'ti-arrow-down') : 'ti-arrows-sort';
        return '<th class="sortable" data-sort="' + key + '">' + label + '<i class="ti ' + icon + '"></i></th>';
    }

    function renderPreviewPage() {
        const wrap = $('previewTableWrap');
        const pager = $('previewPager');
        if (!previewRows.length) {
            wrap.innerHTML = CL.empty('No assessments match these filters', 'Widen the period or clear some filters.', 'ti-search');
            pager.hidden = true;
            $('previewMeta').textContent = '0 results';
            return;
        }
        const totalPages = Math.max(1, Math.ceil(previewRows.length / PAGE_SIZE));
        if (previewPage > totalPages) previewPage = totalPages;
        const start = (previewPage - 1) * PAGE_SIZE;
        const slice = previewRows.slice(start, start + PAGE_SIZE);

        wrap.innerHTML =
            '<table class="cl-table rp-table"><thead><tr>' +
            th('Date', 'createdAt') + th('Health worker', 'healthWorkerName') + th('Facility', 'facilityName') +
            th('Assessment type', 'assessmentType') + th('Score', 'percentage') + '<th>Level</th><th></th>' +
            '</tr></thead><tbody>' +
            slice.map(r => {
                const pct = Number(r.percentage || r.percentageScore || 0);
                const hwLink = r.healthWorkerId
                    ? '<a class="hw" href="health-worker-performance.html?id=' + encodeURIComponent(r.healthWorkerId) + '">' + esc(r.healthWorkerName || '—') + '</a>'
                    : esc(r.healthWorkerName || '—');
                return '<tr class="clickable" data-id="' + esc(r.id) + '">' +
                    '<td class="strong">' + CL.fmtDate(r.createdAt) + '</td>' +
                    '<td>' + hwLink + (r.assessorName ? '<div class="cl-note">Assessor: ' + esc(r.assessorName) + '</div>' : '') + '</td>' +
                    '<td class="muted">' + esc(r.facilityName || '—') + '</td>' +
                    '<td>' + esc(r.assessmentType || r.assessmentTypeName || '—') + '</td>' +
                    '<td>' + CL.scoreBar(pct, { size: 'sm' }) + '</td>' +
                    '<td>' + CL.levelPill(r.performanceLevel || CL.tone(pct).label, true) + '</td>' +
                    '<td style="text-align:right"><a class="cl-icon-btn" href="view-assessment.html?id=' + encodeURIComponent(r.id) + '" title="View assessment" aria-label="View assessment"><i class="ti ti-chevron-right"></i></a></td>' +
                    '</tr>';
            }).join('') + '</tbody></table>';

        wrap.querySelectorAll('th[data-sort]').forEach(h => h.addEventListener('click', () => {
            const key = h.dataset.sort;
            sort = { key, dir: sort.key === key ? -sort.dir : (key === 'createdAt' || key === 'percentage' ? -1 : 1) };
            sortRows();
            previewPage = 1;
            renderPreviewPage();
        }));
        wrap.querySelectorAll('tr[data-id]').forEach(tr => tr.addEventListener('click', (e) => {
            if (!e.target.closest('a')) window.location.href = 'view-assessment.html?id=' + encodeURIComponent(tr.dataset.id);
        }));

        pager.hidden = totalPages <= 1;
        $('pageLabel').textContent = 'Page ' + previewPage + ' of ' + totalPages;
        $('prevPage').disabled = previewPage <= 1;
        $('nextPage').disabled = previewPage >= totalPages;
        $('previewMeta').textContent = 'Showing ' + (start + 1) + '–' + Math.min(start + PAGE_SIZE, previewRows.length) + ' of ' + CL.fmtNum(previewRows.length);
    }

    async function runPreview() {
        const params = buildFilterParams();
        const btn = $('btnPreview');
        btn.disabled = true;
        $('previewTableWrap').innerHTML = CL.loading('Loading matching assessments…');
        $('previewPager').hidden = true;
        try {
            let rows = asList(await CL.api('/api/assessments?' + params.toString()));
            const perf = $('filterPerformance').value;
            if (perf) rows = rows.filter(r => r.performanceLevel === perf);
            previewRows = rows;
            previewPage = 1;
            sortRows();
            updateSummary(rows, true);
            renderPreviewPage();
        } catch (e) {
            $('previewTableWrap').innerHTML = CL.empty('Could not load assessments', e.message, 'ti-alert-octagon');
            $('previewMeta').textContent = 'Preview failed';
        } finally {
            btn.disabled = false;
        }
    }

    // ------------------------------------------------------------ export (endpoints unchanged)
    async function exportFile(kind) {
        const btn = $(kind === 'pdf' ? 'btnPdf' : 'btnXls');
        btn.disabled = true;
        try {
            const url = '/api/reports/assessments/' + kind + '?' + buildFilterParams().toString();
            const resp = await fetch(url, { headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } });
            if (!resp.ok) throw new Error((await resp.text()) || resp.statusText);
            const blob = await resp.blob();
            if (!blob.size) { CL.toast('Export is empty — no assessments match your filters.', 'warn'); return; }
            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = 'assessments-report-' + new Date().toISOString().slice(0, 10) + '.' + (kind === 'pdf' ? 'pdf' : 'xlsx');
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 100);
            CL.toast((kind === 'pdf' ? 'PDF' : 'Excel') + ' export downloaded', 'good');
        } catch (e) {
            CL.toast('Export failed: ' + e.message, 'bad');
        } finally {
            btn.disabled = false;
        }
    }

    // ------------------------------------------------------------ clear
    function clearFilters() {
        $('filterPeriod').value = 'all';
        setDateRangeFromPeriod('all');
        $('filterPerformance').value = '';
        $('filterAssessmentType').value = '';
        fillSelect($('filterThematicArea'), [], 'All areas', true);
        const region = $('filterRegion');
        if (!isRestricted(region)) region.value = '';
        fillSelect($('filterDistrict'), [], 'All districts', true);
        fillSelect($('filterSubcounty'), [], 'All subcounties', true);
        fillSelect($('filterFacility'), [], 'All facilities', true);
        fillSelect($('filterHealthWorker'), [], 'All health workers', true);
        setUrlHealthWorker(null);
        previewRows = [];
        updateSummary([], false);
        $('previewTableWrap').innerHTML = CL.empty('No preview loaded yet', 'Results matching your filters will appear here.', 'ti-filter');
        $('previewPager').hidden = true;
        $('previewMeta').textContent = 'Choose filters and select Preview results.';
        // Restricted users: re-apply their fixed area after clearing
        if (typeof window.applyAdminRestrictions === 'function' && isRestricted(region)) {
            window.restrictionsApplied = false;
            window.applyAdminRestrictions();
        }
    }

    // ------------------------------------------------------------ ?healthWorkerId= deep link
    function setUrlHealthWorker(hw) {
        urlHealthWorker = hw;
        const wrap = $('hwChipWrap');
        if (!hw) { wrap.hidden = true; wrap.innerHTML = ''; return; }
        wrap.hidden = false;
        wrap.innerHTML = '<span class="rp-chip"><i class="ti ti-user"></i>' + esc(hw.name) +
            '<button type="button" aria-label="Remove health worker filter"><i class="ti ti-x"></i></button></span>';
        wrap.querySelector('button').addEventListener('click', () => { setUrlHealthWorker(null); runPreview(); });
    }

    async function initDeepLink() {
        const id = new URLSearchParams(window.location.search).get('healthWorkerId');
        if (!id) return;
        let name = 'Health worker #' + id;
        try { const hw = await CL.api('/api/health-workers/' + encodeURIComponent(id)); if (hw && hw.fullName) name = hw.fullName; } catch (e) { /* keep fallback */ }
        setUrlHealthWorker({ id, name });
        runPreview();
    }

    // ------------------------------------------------------------ init
    bindCascades();
    $('btnPreview').addEventListener('click', runPreview);
    $('btnPdf').addEventListener('click', () => exportFile('pdf'));
    $('btnXls').addEventListener('click', () => exportFile('xls'));
    $('prevPage').addEventListener('click', () => { previewPage--; renderPreviewPage(); });
    $('nextPage').addEventListener('click', () => { previewPage++; renderPreviewPage(); });
    $('btnClear').addEventListener('click', clearFilters);

    loadBaseFilters().then(() => {
        setTimeout(async () => {
            if (typeof window.applyAdminRestrictions === 'function') {
                try {
                    const data = await CL.api('/api/user/admin-areas');
                    const isAdmin = data.isAdmin === true || data.isAdmin === 1 || data.isAdmin === 'true';
                    if (!isAdmin) {
                        window.restrictionsApplied = false;
                        window.applyAdminRestrictions();
                    }
                } catch (e) { /* restrictions are also enforced server-side */ }
            }
        }, 250);
    });
    initDeepLink();
})();
