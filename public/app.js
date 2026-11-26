// Proficiency Score Tool — Assessments landing (home.html)
// New Assessment: location filters → health worker type-ahead → assessment type.
// Assessment History: health workers with assessments, latest score per worker.

const API_BASE = '/api';
const HOME_SELECTION_STORAGE_KEY = 'fp_home_selection_v1';
sessionStorage.setItem('active_tool', 'proficiency');

function asList(data) {
    return Array.isArray(data) ? data : [];
}

function logEvent(category, action, data) {
    if (!window.EventLogger) return;
    window.EventLogger.log(category, action, Object.assign({}, data || {}, { timestamp: new Date().toISOString() }));
}

function dedupeById(list) {
    const seen = new Set();
    return asList(list).filter(item => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
}

function fillSelect(select, placeholder, items) {
    select.innerHTML = '';
    select.appendChild(new Option(placeholder, ''));
    asList(items).forEach(it => select.appendChild(new Option(it.name, it.id)));
}

logEvent('application', 'init', { page: 'home' });

document.addEventListener('DOMContentLoaded', function () {
    logEvent('application', 'dom_ready', { page: 'home' });
    loadRegions();
    loadAssessmentTypes();
    setupCascadingDropdowns();
    loadAssessments();

    const filterBtn = document.getElementById('filterAssessments');
    const clearBtn = document.getElementById('clearFilters');
    const historySearch = document.getElementById('historySearch');
    if (filterBtn) filterBtn.addEventListener('click', loadAssessments);
    if (clearBtn) {
        clearBtn.addEventListener('click', function () {
            const startDate = document.getElementById('startDate');
            const endDate = document.getElementById('endDate');
            if (startDate) startDate.value = '';
            if (endDate) endDate.value = '';
            loadAssessments();
        });
    }
    if (historySearch) historySearch.addEventListener('input', renderHistory);

    // Deep link: home.html#history opens the history tab
    if (window.location.hash === '#history' && window.bootstrap) {
        const tab = document.getElementById('history-tab');
        if (tab) bootstrap.Tab.getOrCreateInstance(tab).show();
    }
});

// ---------------------------------------------------------------- regions
// Global on purpose: admin-restrictions.js hooks window.loadRegions.
async function loadRegions() {
    const select = document.getElementById('regionSelect');
    if (!select) return;
    let regions;
    try {
        regions = asList(await CL.api(`${API_BASE}/regions`));
    } catch (error) {
        console.error('Error loading regions:', error.message);
        return;
    }
    // A restricted dropdown (set by admin-restrictions.js) must not be cleared
    const isRestricted = select.disabled && select.classList.contains('bg-light');
    if (!isRestricted) {
        fillSelect(select, 'All Regions', regions);
    } else {
        const existing = Array.from(select.options).map(opt => opt.value);
        regions.forEach(region => {
            if (!existing.includes(String(region.id))) select.appendChild(new Option(region.name, region.id));
        });
    }
}

// ---------------------------------------------------------------- health worker selection
let allHealthWorkers = [];
let selectedHealthWorker = null;

function setupCascadingDropdowns() {
    const regionSelect = document.getElementById('regionSelect');
    const districtSelect = document.getElementById('districtSelect');
    const subcountySelect = document.getElementById('subcountySelect');
    const facilitySelect = document.getElementById('facilitySelect');
    const healthWorkerSelect = document.getElementById('healthWorkerSelect');
    const healthWorkerSearch = document.getElementById('healthWorkerSearch');
    const healthWorkerDropdown = document.getElementById('healthWorkerDropdown');
    const hwHelp = document.getElementById('hwHelp');
    let isRestoringSelection = false;
    let focusIndex = -1;

    if (!regionSelect || !districtSelect || !facilitySelect || !healthWorkerSelect) return;

    function saveHomeSelectionState() {
        if (isRestoringSelection) return;
        localStorage.setItem(HOME_SELECTION_STORAGE_KEY, JSON.stringify({
            regionId: regionSelect.value || '',
            districtId: districtSelect.value || '',
            subcountyId: subcountySelect ? (subcountySelect.value || '') : '',
            facilityId: facilitySelect.value || '',
            selectedHealthWorker: selectedHealthWorker,
            healthWorkerSearch: healthWorkerSearch ? (healthWorkerSearch.value || '') : ''
        }));
    }

    function loadHomeSelectionState() {
        try { return JSON.parse(localStorage.getItem(HOME_SELECTION_STORAGE_KEY) || '{}') || {}; }
        catch (e) { return {}; }
    }

    async function loadChildren(url, select, placeholder) {
        try {
            fillSelect(select, placeholder, await CL.api(url));
        } catch (error) {
            console.error('Error loading ' + url + ':', error.message);
            select.innerHTML = '';
            select.appendChild(new Option('Could not load list', ''));
        }
    }

    function resetSelect(select, placeholder) {
        if (!select) return;
        select.disabled = true;
        select.innerHTML = '';
        select.appendChild(new Option(placeholder, ''));
    }

    function setLoading(select) {
        select.disabled = false;
        select.innerHTML = '';
        select.appendChild(new Option('Loading…', ''));
    }

    async function restoreHomeSelectionState() {
        const saved = loadHomeSelectionState();
        if (!saved || Object.keys(saved).length === 0) return;

        isRestoringSelection = true;
        try {
            if (saved.regionId) {
                regionSelect.value = saved.regionId;
                districtSelect.disabled = false;
                await loadChildren(`${API_BASE}/districts/${saved.regionId}`, districtSelect, 'All Districts');
            }
            if (saved.districtId) {
                districtSelect.value = saved.districtId;
                if (subcountySelect) {
                    subcountySelect.disabled = false;
                    await loadChildren(`${API_BASE}/subcounties/${saved.districtId}`, subcountySelect, 'All Subcounties');
                }
            }
            if (saved.subcountyId && subcountySelect) {
                subcountySelect.value = saved.subcountyId;
                facilitySelect.disabled = false;
                await loadChildren(`${API_BASE}/facilities/${saved.subcountyId}`, facilitySelect, 'All Facilities');
            }
            if (saved.facilityId) facilitySelect.value = saved.facilityId;

            await loadHealthWorkers();

            if (saved.selectedHealthWorker && saved.selectedHealthWorker.id) {
                selectedHealthWorker = saved.selectedHealthWorker;
                if (healthWorkerSearch) healthWorkerSearch.value = saved.selectedHealthWorker.fullName || saved.healthWorkerSearch || '';
            } else if (saved.healthWorkerSearch && healthWorkerSearch) {
                healthWorkerSearch.value = saved.healthWorkerSearch;
            }
        } finally {
            isRestoringSelection = false;
            saveHomeSelectionState();
            renderSelectedWorker();
        }
    }

    regionSelect.addEventListener('change', async function () {
        const regionId = this.value;
        logEvent('filter', 'region_change', { regionId: regionId });
        resetSelect(subcountySelect, 'All Subcounties');
        resetSelect(facilitySelect, 'All Facilities');
        clearHealthWorkerSelection();
        if (regionId) {
            setLoading(districtSelect);
            await loadChildren(`${API_BASE}/districts/${regionId}`, districtSelect, 'All Districts');
        } else {
            resetSelect(districtSelect, 'All Districts');
        }
        loadHealthWorkers();
        saveHomeSelectionState();
    });

    districtSelect.addEventListener('change', async function () {
        const districtId = this.value;
        logEvent('filter', 'district_change', { districtId: districtId });
        resetSelect(facilitySelect, 'All Facilities');
        clearHealthWorkerSelection();
        if (districtId && subcountySelect) {
            setLoading(subcountySelect);
            await loadChildren(`${API_BASE}/subcounties/${districtId}`, subcountySelect, 'All Subcounties');
        } else {
            resetSelect(subcountySelect, 'All Subcounties');
        }
        loadHealthWorkers();
        saveHomeSelectionState();
    });

    if (subcountySelect) {
        subcountySelect.addEventListener('change', async function () {
            const subcountyId = this.value;
            clearHealthWorkerSelection();
            if (subcountyId) {
                setLoading(facilitySelect);
                await loadChildren(`${API_BASE}/facilities/${subcountyId}`, facilitySelect, 'All Facilities');
            } else {
                resetSelect(facilitySelect, 'All Facilities');
            }
            loadHealthWorkers();
            saveHomeSelectionState();
        });
    }

    facilitySelect.addEventListener('change', function () {
        loadHealthWorkers();
        saveHomeSelectionState();
    });

    function hideDropdown() {
        if (!healthWorkerDropdown) return;
        healthWorkerDropdown.classList.remove('show');
        if (healthWorkerSearch) healthWorkerSearch.setAttribute('aria-expanded', 'false');
        focusIndex = -1;
    }

    function clearHealthWorkerSelection() {
        allHealthWorkers = [];
        selectedHealthWorker = null;
        if (healthWorkerSearch) healthWorkerSearch.value = '';
        if (healthWorkerDropdown) healthWorkerDropdown.innerHTML = '';
        hideDropdown();
        renderSelectedWorker();
        saveHomeSelectionState();
    }

    function highlight(text, term) {
        const safe = CL.esc(text);
        if (!term) return safe;
        const i = String(text).toLowerCase().indexOf(term);
        if (i < 0) return safe;
        return CL.esc(text.slice(0, i)) + '<mark>' + CL.esc(text.slice(i, i + term.length)) + '</mark>' + CL.esc(text.slice(i + term.length));
    }

    function selectWorker(hw) {
        selectedHealthWorker = {
            id: hw.id,
            fullName: hw.fullName,
            email: hw.email,
            phoneNumber: hw.phoneNumber,
            facilityId: hw.facilityId,
            facilityName: hw.facilityName
        };
        healthWorkerSearch.value = hw.fullName;
        hideDropdown();
        renderSelectedWorker();
        saveHomeSelectionState();
    }

    function filterHealthWorkers() {
        if (!healthWorkerDropdown || !healthWorkerSearch) return;
        const term = healthWorkerSearch.value.toLowerCase().trim();
        if (!term) { hideDropdown(); return; }

        const filtered = allHealthWorkers.filter(hw =>
            [hw.fullName, hw.email, hw.phoneNumber, hw.facilityName].some(v => String(v || '').toLowerCase().includes(term)));

        focusIndex = -1;
        if (!filtered.length) {
            healthWorkerDropdown.innerHTML = '<div class="hw-none">No health workers match “' + CL.esc(healthWorkerSearch.value.trim()) + '”. Try widening the location filters.</div>';
        } else {
            healthWorkerDropdown.innerHTML = '';
            filtered.slice(0, 100).forEach(hw => {
                const option = document.createElement('div');
                option.className = 'hw-option';
                option.setAttribute('role', 'option');
                option.dataset.hwId = hw.id;
                const contact = [hw.phoneNumber, hw.email].filter(Boolean).join(' · ');
                option.innerHTML =
                    '<span class="cl-avatar soft">' + CL.esc(CL.initials(hw.fullName)) + '</span>' +
                    '<div style="min-width:0"><div class="t">' + highlight(hw.fullName, term) + '</div>' +
                    '<div class="s">' + highlight(hw.facilityName || '', term) + (contact ? ' · ' + CL.esc(contact) : '') + '</div></div>';
                option.addEventListener('mousedown', e => e.preventDefault());
                option.addEventListener('click', () => selectWorker(hw));
                healthWorkerDropdown.appendChild(option);
            });
            if (filtered.length > 100) {
                healthWorkerDropdown.insertAdjacentHTML('beforeend', '<div class="hw-none">Showing first 100 of ' + filtered.length + ' — keep typing to narrow.</div>');
            }
        }
        healthWorkerDropdown.classList.add('show');
        healthWorkerSearch.setAttribute('aria-expanded', 'true');
    }

    function moveFocus(delta) {
        const opts = healthWorkerDropdown.querySelectorAll('.hw-option');
        if (!opts.length) return;
        focusIndex = (focusIndex + delta + opts.length) % opts.length;
        opts.forEach((o, i) => o.classList.toggle('focus', i === focusIndex));
        opts[focusIndex].scrollIntoView({ block: 'nearest' });
    }

    async function loadHealthWorkers() {
        const params = new URLSearchParams();
        if (regionSelect.value) params.append('regionId', regionSelect.value);
        if (districtSelect.value) params.append('districtId', districtSelect.value);
        if (subcountySelect && subcountySelect.value) params.append('subcountyId', subcountySelect.value);
        if (facilitySelect.value) params.append('facilityId', facilitySelect.value);

        try {
            const healthWorkers = asList(await CL.api(`${API_BASE}/health-workers?${params.toString()}`));
            allHealthWorkers = healthWorkers.map(hw => ({
                id: hw.id,
                fullName: hw.fullName,
                email: hw.email || '',
                phoneNumber: hw.phoneNumber || '',
                facilityId: hw.facilityId,
                facilityName: hw.facilityName
            }));
            if (hwHelp) {
                hwHelp.textContent = allHealthWorkers.length
                    ? allHealthWorkers.length.toLocaleString() + ' health worker' + (allHealthWorkers.length === 1 ? '' : 's') + ' in the selected area. Start typing to search by name, phone, email or facility.'
                    : 'No health workers found in the selected area.';
            }
            if (healthWorkerSearch && healthWorkerSearch.value.trim() && document.activeElement === healthWorkerSearch) {
                filterHealthWorkers();
            }
            // Re-bind the selected worker after a reload if still available
            if (selectedHealthWorker && selectedHealthWorker.id) {
                const match = allHealthWorkers.find(hw => hw.id === selectedHealthWorker.id);
                if (match) {
                    selectedHealthWorker = Object.assign({}, match);
                    if (healthWorkerSearch && !healthWorkerSearch.value.trim()) healthWorkerSearch.value = match.fullName;
                    renderSelectedWorker();
                }
            }
        } catch (error) {
            console.error('Error loading health workers:', error.message);
            if (hwHelp) hwHelp.textContent = 'Could not load health workers: ' + error.message;
        }
    }

    function renderSelectedWorker() {
        const box = document.getElementById('selectedWorker');
        const s1 = document.getElementById('step1Badge');
        const s2 = document.getElementById('step2Badge');
        const grid = document.getElementById('assessmentTypesContainer');
        const hw = selectedHealthWorker;
        if (s1) { s1.className = 'cl-step-n' + (hw ? ' done' : ''); s1.innerHTML = hw ? '<i class="ti ti-check"></i>' : '1'; }
        if (s2) s2.className = 'cl-step-n' + (hw ? '' : ' idle');
        if (grid) grid.classList.toggle('locked', !hw);
        if (!box) return;
        if (!hw) { box.hidden = true; box.innerHTML = ''; return; }
        const contact = [hw.phoneNumber, hw.email].filter(Boolean).join(' · ');
        box.innerHTML =
            '<div class="hw-selected">' +
            '<div class="cl-cell-main"><span class="cl-avatar lg">' + CL.esc(CL.initials(hw.fullName)) + '</span>' +
            '<div><div class="t">' + CL.esc(hw.fullName) + '</div><div class="s">' + CL.esc(hw.facilityName || '') + (contact ? ' · ' + CL.esc(contact) : '') + '</div></div></div>' +
            '<div class="cl-row-flex"><span class="cl-pill good">Selected</span>' +
            '<button type="button" class="cl-btn cl-btn-quiet cl-btn-sm" data-clear-hw><i class="ti ti-x"></i>Change</button></div>' +
            '</div>';
        box.hidden = false;
        box.querySelector('[data-clear-hw]').addEventListener('click', () => {
            selectedHealthWorker = null;
            healthWorkerSearch.value = '';
            renderSelectedWorker();
            saveHomeSelectionState();
            healthWorkerSearch.focus();
        });
    }

    if (healthWorkerSearch) {
        let searchTimeout;
        healthWorkerSearch.addEventListener('input', function () {
            if (selectedHealthWorker && this.value !== selectedHealthWorker.fullName) {
                selectedHealthWorker = null;
                renderSelectedWorker();
            }
            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => {
                filterHealthWorkers();
                saveHomeSelectionState();
            }, 200);
        });
        healthWorkerSearch.addEventListener('focus', function () {
            if (this.value.trim() && allHealthWorkers.length > 0 && !selectedHealthWorker) filterHealthWorkers();
        });
        healthWorkerSearch.addEventListener('keydown', function (e) {
            const open = healthWorkerDropdown.classList.contains('show');
            if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) filterHealthWorkers(); moveFocus(1); }
            else if (e.key === 'ArrowUp' && open) { e.preventDefault(); moveFocus(-1); }
            else if (e.key === 'Enter') {
                e.preventDefault();
                const opts = healthWorkerDropdown.querySelectorAll('.hw-option');
                const pick = opts[focusIndex >= 0 ? focusIndex : (opts.length === 1 ? 0 : -1)];
                if (open && pick) pick.click();
            } else if (e.key === 'Escape') hideDropdown();
        });
        healthWorkerSearch.addEventListener('blur', () => setTimeout(hideDropdown, 120));
        document.addEventListener('click', function (e) {
            if (!healthWorkerDropdown.contains(e.target) && !healthWorkerSearch.contains(e.target)) hideDropdown();
        });
    }

    loadHealthWorkers();
    restoreHomeSelectionState();
    renderSelectedWorker();
}

// ---------------------------------------------------------------- assessment types
let isLoadingAssessmentTypes = false;
async function loadAssessmentTypes() {
    if (isLoadingAssessmentTypes) return;
    const container = document.getElementById('assessmentTypesContainer');
    if (!container) return;
    const countEl = document.getElementById('typeCount');

    isLoadingAssessmentTypes = true;
    try {
        const types = dedupeById(await CL.api(`${API_BASE}/assessment-types`));
        if (countEl) countEl.textContent = types.length + ' assessment type' + (types.length === 1 ? '' : 's');
        if (!types.length) {
            container.innerHTML = '<div style="grid-column:1/-1">' + CL.empty('No assessment types available', 'Ask an administrator to configure assessment types.', 'ti-clipboard-x') + '</div>';
            return;
        }
        container.innerHTML = types.map(type => `
            <button type="button" class="cl-option" data-type-id="${CL.esc(type.id)}" data-type-code="${CL.esc(type.code || '')}" data-type-name="${CL.esc(type.name)}">
                <span class="cl-option-title text-start">${CL.esc(type.name)}</span>
                <span class="cl-btn cl-btn-primary cl-btn-sm" aria-hidden="true">Start <i class="ti ti-arrow-right"></i></span>
            </button>`).join('');

        container.querySelectorAll('.cl-option').forEach(card => card.addEventListener('click', function () {
            if (!selectedHealthWorker) {
                CL.toast('Select a health worker first (Step 1).', 'warn');
                logEvent('assessment', 'start_failed', { reason: 'no_health_worker_selected' });
                const search = document.getElementById('healthWorkerSearch');
                if (search) { search.scrollIntoView({ behavior: 'smooth', block: 'center' }); search.focus({ preventScroll: true }); }
                return;
            }
            const healthWorkerId = selectedHealthWorker.id;
            const facilityId = selectedHealthWorker.facilityId;
            const facilityName = selectedHealthWorker.facilityName || '';
            const typeId = this.dataset.typeId;
            const typeCode = this.dataset.typeCode;
            const val = id => (document.getElementById(id) || {}).value || '';
            localStorage.setItem(HOME_SELECTION_STORAGE_KEY, JSON.stringify({
                regionId: val('regionSelect'),
                districtId: val('districtSelect'),
                subcountyId: val('subcountySelect'),
                facilityId: val('facilitySelect'),
                selectedHealthWorker: selectedHealthWorker,
                healthWorkerSearch: val('healthWorkerSearch')
            }));
            logEvent('assessment', 'start', { typeId, typeCode, healthWorkerId, facilityId, facilityName });
            window.location.href = `assessment.html?typeId=${typeId}&healthWorkerId=${healthWorkerId}&facilityId=${facilityId}&facilityName=${encodeURIComponent(facilityName)}&typeCode=${encodeURIComponent(typeCode)}&typeName=${encodeURIComponent(this.dataset.typeName || '')}`;
        }));
    } catch (error) {
        console.error('Error loading assessment types:', error.message);
        if (countEl) countEl.textContent = '';
        container.innerHTML = '<div class="alert alert-warning" style="grid-column:1/-1">Could not load assessment types: ' + CL.esc(error.message) + '</div>';
    } finally {
        isLoadingAssessmentTypes = false;
    }
}

// ---------------------------------------------------------------- history
let historyRows = [];
let historyHasScores = false;
let isLoadingAssessments = false;

function historyDateParams() {
    const params = new URLSearchParams();
    const startDate = (document.getElementById('startDate') || {}).value || '';
    const endDate = (document.getElementById('endDate') || {}).value || '';
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);
    return params;
}

async function loadAssessments() {
    if (isLoadingAssessments) return;
    const container = document.getElementById('assessmentsList');
    if (!container) return;

    isLoadingAssessments = true;
    container.innerHTML = CL.loading('Loading assessment history…');
    const qs = historyDateParams().toString();
    try {
        // Latest scores are best-effort: /api/assessments needs assessments.view
        const [workers, assessments] = await Promise.all([
            CL.api(`${API_BASE}/health-workers-with-assessments?${qs}`),
            CL.api(`${API_BASE}/assessments?${qs}`).catch(() => null)
        ]);
        historyHasScores = Array.isArray(assessments);
        const latest = {};
        asList(assessments).forEach(a => {
            const cur = latest[a.healthWorkerId];
            if (!cur || new Date(a.createdAt) > new Date(cur.createdAt)) latest[a.healthWorkerId] = a;
        });
        historyRows = dedupeById(workers).map(hw => Object.assign({}, hw, { latest: latest[hw.id] || null }));
        renderHistoryStats();
        renderHistory();
    } catch (error) {
        console.error('Error loading assessment history:', error.message);
        historyRows = [];
        renderHistoryStats();
        container.innerHTML = '<div class="cl-card-body"><div class="alert alert-danger mb-0">Could not load assessment history: ' + CL.esc(error.message) + '</div></div>';
        const countEl = document.getElementById('historyCount');
        if (countEl) countEl.textContent = '—';
    } finally {
        isLoadingAssessments = false;
    }
}

function renderHistoryStats() {
    const el = document.getElementById('historyStats');
    if (!el) return;
    if (!historyRows.length) { el.hidden = true; return; }
    const total = historyRows.reduce((s, r) => s + (Number(r.assessmentCount) || 0), 0);
    const scored = historyRows.filter(r => r.latest);
    const avg = scored.length ? scored.reduce((s, r) => s + (Number(r.latest.percentage) || 0), 0) / scored.length : null;
    const proficient = scored.filter(r => r.latest.performanceLevel === 'Proficient').length;
    const tiles = [
        { k: 'Health workers assessed', v: CL.fmtNum(historyRows.length), d: 'In your assigned areas' },
        { k: 'Assessments', v: CL.fmtNum(total), d: 'In the selected period' }
    ];
    if (historyHasScores && scored.length) {
        tiles.push({ k: 'Average latest score', v: CL.fmtPct(avg), d: CL.tone(avg).label + ' on average', cls: 'tone-' + CL.tone(avg).key });
        tiles.push({ k: 'Proficient now', v: CL.fmtNum(proficient), d: Math.round(proficient / scored.length * 100) + '% of workers, latest assessment' });
    }
    el.innerHTML = tiles.map(t => `<div class="cl-stat"><div class="k">${CL.esc(t.k)}</div><div class="v ${t.cls || ''}">${t.v}</div><div class="d">${CL.esc(t.d)}</div></div>`).join('');
    el.hidden = false;
}

function renderHistory() {
    const container = document.getElementById('assessmentsList');
    const countEl = document.getElementById('historyCount');
    if (!container) return;
    const term = ((document.getElementById('historySearch') || {}).value || '').toLowerCase().trim();
    const rows = term
        ? historyRows.filter(r => [r.fullName, r.facilityName, r.districtName, r.regionName, r.phoneNumber, r.email].some(v => String(v || '').toLowerCase().includes(term)))
        : historyRows;

    if (countEl) countEl.textContent = rows.length + (term ? ' of ' + historyRows.length : '') + ' health worker' + (historyRows.length === 1 ? '' : 's');

    if (!historyRows.length) {
        container.innerHTML = CL.empty('No assessments found', historyDateParams().toString() ? 'No assessments in this date range. Clear the filters to see all.' : 'Completed assessments will appear here.', 'ti-clipboard-heart');
        return;
    }
    if (!rows.length) {
        container.innerHTML = CL.empty('No matches', 'No health worker matches “' + term + '”.', 'ti-search');
        return;
    }

    container.innerHTML = `
        <div class="cl-table-wrap"><table class="cl-table hist-table">
            <thead><tr>
                <th>Health worker</th><th>Facility</th><th class="num">Assessments</th>
                ${historyHasScores ? '<th>Latest score</th><th>Level</th>' : ''}
                <th>Last assessed</th><th></th>
            </tr></thead>
            <tbody>${rows.map(hw => {
                const contact = [hw.phoneNumber, hw.email].filter(Boolean).join(' · ');
                const l = hw.latest;
                return `<tr class="clickable" data-id="${CL.esc(hw.id)}">
                    <td><div class="cl-cell-main"><span class="cl-avatar soft">${CL.esc(CL.initials(hw.fullName))}</span>
                        <div style="min-width:0"><div class="t">${CL.esc(hw.fullName)}</div>${contact ? `<div class="s">${CL.esc(contact)}</div>` : ''}</div></div></td>
                    <td><div>${CL.esc(hw.facilityName || '—')}</div><div class="hist-sub">${CL.esc([hw.subcountyName, hw.districtName, hw.regionName].filter(Boolean).join(' · '))}</div></td>
                    <td class="num strong">${CL.fmtNum(hw.assessmentCount)}</td>
                    ${historyHasScores ? `<td class="col-score">${l ? CL.scoreBar(l.percentage) : '<span class="muted">—</span>'}</td>
                    <td>${l ? CL.levelPill(l.performanceLevel || CL.tone(l.percentage).label) : ''}</td>` : ''}
                    <td class="muted" style="white-space:nowrap">${CL.fmtDate(hw.lastAssessment)}${l && l.assessmentType ? `<div class="hist-sub">${CL.esc(l.assessmentType)}</div>` : ''}</td>
                    <td style="white-space:nowrap;text-align:right">
                        ${l ? `<a class="cl-icon-btn" href="view-assessment.html?id=${encodeURIComponent(l.id)}" title="Open latest assessment" aria-label="Open latest assessment" data-stop><i class="ti ti-file-text"></i></a>` : ''}
                        <button type="button" class="cl-icon-btn view-performance" data-id="${CL.esc(hw.id)}" title="View performance" aria-label="View performance"><i class="ti ti-chart-line"></i></button>
                    </td>
                </tr>`;
            }).join('')}</tbody>
        </table></div>`;

    container.querySelectorAll('tr.clickable').forEach(tr => tr.addEventListener('click', function (e) {
        if (e.target.closest('[data-stop]')) return;
        openPerformance(this.dataset.id);
    }));
}

function openPerformance(healthWorkerId) {
    const params = historyDateParams();
    logEvent('navigation', 'view_performance', {
        healthWorkerId: healthWorkerId,
        startDate: params.get('startDate') || '',
        endDate: params.get('endDate') || ''
    });
    window.location.href = `health-worker-performance.html?id=${healthWorkerId}&${params.toString()}`;
}
