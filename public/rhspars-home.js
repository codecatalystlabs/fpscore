// RH SPARS — new visit (facility, visit details, supervision areas, submit)
// The whole visit lives in sessionStorage[rhspars_draft] until it is submitted.
// rhspars-assessment.js writes each domain's responses / notes / people / action plan into the same draft.
if (!localStorage.getItem('token')) window.location.href = '/';
sessionStorage.setItem('active_tool', 'rhspars');

const DRAFT_KEY = 'rhspars_draft';
const DOMAIN_RANK = { anc: 1, maternity: 2, fp: 3, commodities: 4, health_information: 5, general_facility: 6 };
const DOMAIN_ICONS = {
    anc: 'ti-heartbeat', maternity: 'ti-building-hospital', fp: 'ti-users',
    commodities: 'ti-pill', health_information: 'ti-notebook', general_facility: 'ti-building'
};
const VISIT_FIELDS = ['supervisionType', 'nextSupervisionDate', 'assessmentCompletionDate', 'rhSupplier', 'facilityOwnership',
    'primaryContactName', 'primaryContactPhone', 'primaryContactEmail', 'completedByName', 'completedByDesignation', 'completedByInstitution'];
const TEXT_FIELDS = ['primaryContactName', 'completedByName', 'completedByDesignation', 'completedByInstitution'];

let domainsCache = [];
let domainsLoaded = false;

// ------------------------------------------------------------------ draft
function getDraft() {
    try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); }
    catch (e) { return {}; }
}

function saveDraft(patch) {
    const draft = { ...getDraft(), ...patch };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    return draft;
}

// ------------------------------------------------------------------ structure
// Register (HIS) and infrastructure areas are stored under ANC / maternity / FP but are asked
// once under Health information and General facility. Mirrors rhspars-assessment.js.
function areaKind(area) {
    const name = (area.name || '').toLowerCase();
    if (name.includes('health information system')) return 'his';
    if (name.includes('infrastructure')) return 'infra';
    return 'normal';
}

function areasShownFor(domain) {
    const own = domain.thematicAreas || [];
    const borrowed = (kind) => {
        const out = [];
        domainsCache.forEach(d => {
            if (d.code === 'anc' || d.code === 'maternity' || d.code === 'fp') {
                (d.thematicAreas || []).forEach(area => { if (areaKind(area) === kind) out.push(area); });
            }
        });
        return out;
    };
    if (domain.code === 'health_information') return borrowed('his').concat(own.filter(a => areaKind(a) !== 'his'));
    if (domain.code === 'general_facility') return borrowed('infra').concat(own.filter(a => areaKind(a) !== 'infra'));
    if (domain.code === 'anc' || domain.code === 'maternity' || domain.code === 'fp') return own.filter(a => areaKind(a) === 'normal');
    return own;
}

function answeredCountForDomain(draft, domain) {
    const responses = draft.responses || {};
    let total = 0;
    let answered = 0;
    areasShownFor(domain).forEach(ta => {
        (ta.questions || []).forEach(q => {
            total++;
            if (responses[String(q.id)]) answered++;
        });
    });
    return { total, answered };
}

// ------------------------------------------------------------------ utils
async function apiList(path) {
    const data = await CL.api(path);
    return Array.isArray(data) ? data : [];
}

function fillSelect(el, items, placeholder, selectedValue) {
    el.innerHTML = `<option value="">${placeholder}</option>` +
        items.map(i => `<option value="${i.id}">${CL.esc(i.name)}</option>`).join('');
    el.disabled = false;
    if (selectedValue) el.value = String(selectedValue);
}

function resetSelect(el, placeholder) {
    el.innerHTML = `<option value="">${placeholder}</option>`;
    el.disabled = true;
}

function selectedText(el) {
    return el.value ? (el.selectedOptions[0]?.text || '') : '';
}

function inferFacilityType(name) {
    const n = (name || '').toLowerCase();
    if (!n) return '';
    if (n.includes('national referral')) return 'National Referral Hospital';
    if (n.includes('regional')) return 'Regional Referral Hospital';
    if (n.includes('hospital')) return 'Hospital';
    if (/\bhc\s*iv\b|health centre iv|health center iv/.test(n)) return 'HC IV';
    if (/\bhc\s*iii\b|health centre iii|health center iii/.test(n)) return 'HC III';
    if (/\bhc\s*ii\b|health centre ii|health center ii/.test(n)) return 'HC II';
    if (n.includes('health centre') || n.includes('health center')) return 'Health Centre';
    if (n.includes('clinic')) return 'Clinic';
    return '';
}

function applyFacilityType() {
    const typeEl = document.getElementById('facilityTypeDetail');
    const inferred = inferFacilityType(selectedText(document.getElementById('facilitySelect')));
    if (inferred) typeEl.value = inferred;
    else if (typeEl.readOnly) typeEl.value = '';
    typeEl.readOnly = !!inferred;
    typeEl.placeholder = document.getElementById('facilitySelect').value ? 'Type the facility level' : 'Filled when you select a facility';
}

const lettersOnly = (v) => String(v || '').replace(/[0-9]/g, '');
const digitsOnly = (v) => String(v || '').replace(/\D/g, '');
const isTextOnly = (v) => { const s = String(v || '').trim(); return /[A-Za-z]/.test(s) && !/[0-9]/.test(s); };
const isPhone = (v) => /^0\d{6,9}$/.test(String(v || '').trim());
const isEmail = (v) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(String(v || '').trim());

function todayISO() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function plusDaysISO(iso, days) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function syncDateLimits() {
    const today = todayISO();
    const completion = document.getElementById('assessmentCompletionDate');
    const next = document.getElementById('nextSupervisionDate');
    completion.min = today;
    if (completion.value && completion.value < today) completion.value = today;
    next.min = plusDaysISO(completion.value || today, 1);
    if (next.value && next.value < next.min) next.value = '';
}

// ------------------------------------------------------------------ choice controls (option cards / segmented)
// Buttons in [data-choice="<selectId>"] drive a hidden <select> so the draft code can keep reading .value by id.
function syncChoice(group) {
    const value = document.getElementById(group.dataset.choice).value;
    group.querySelectorAll('[data-value]').forEach(btn => {
        const on = btn.dataset.value === value;
        btn.classList.toggle('selected', on);
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
}

function bindChoices() {
    document.querySelectorAll('[data-choice]').forEach(group => {
        group.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-value]');
            if (!btn) return;
            const select = document.getElementById(group.dataset.choice);
            select.value = btn.dataset.value;
            select.dispatchEvent(new Event('change'));
            syncChoice(group);
        });
        syncChoice(group);
    });
}

// Multi-select toggle groups: [data-multi="<inputId>"] buttons write a comma-separated value into a hidden input.
function multiValues(input) {
    return String(input.value || '').split(',').map(s => s.trim()).filter(Boolean);
}

function syncMulti(group) {
    const picked = multiValues(document.getElementById(group.dataset.multi));
    group.querySelectorAll('[data-value]').forEach(btn => {
        const on = picked.includes(btn.dataset.value);
        btn.classList.toggle('selected', on);
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
}

function bindMulti() {
    document.querySelectorAll('[data-multi]').forEach(group => {
        group.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-value]');
            if (!btn) return;
            const input = document.getElementById(group.dataset.multi);
            const picked = new Set(multiValues(input));
            if (picked.has(btn.dataset.value)) picked.delete(btn.dataset.value); else picked.add(btn.dataset.value);
            // keep a stable order (the order the buttons appear in)
            input.value = [...group.querySelectorAll('[data-value]')].map(b => b.dataset.value).filter(v => picked.has(v)).join(',');
            input.dispatchEvent(new Event('change'));
            syncMulti(group);
        });
        syncMulti(group);
    });
}

// ------------------------------------------------------------------ validation
function visitProblems(draft) {
    const problems = [];
    [
        ['facilityId', 'Facility'],
        ['supervisionType', 'Supervision type'],
        ['supervisionDate', 'Supervision date'],
        ['nextSupervisionDate', 'Next supervision date'],
        ['assessmentCompletionDate', 'Assessment completion date'],
        ['rhSupplier', 'RH supplier / warehouse'],
        ['facilityTypeDetail', 'Facility type'],
        ['facilityOwnership', 'Facility ownership'],
        ['primaryContactName', 'Primary contact person at site'],
        ['primaryContactPhone', 'Telephone'],
        ['primaryContactEmail', 'Email'],
        ['completedByName', 'Completed by name'],
        ['completedByDesignation', 'Designation of the Assessor'],
        ['completedByInstitution', 'Institution / organisation of the Assessor']
    ].forEach(([key, label]) => { if (!draft[key]) problems.push(label + ' is required'); });

    if (draft.assessmentCompletionDate && draft.assessmentCompletionDate < todayISO()) {
        problems.push('Assessment completion date cannot be before today');
    }
    if (draft.nextSupervisionDate && draft.assessmentCompletionDate && draft.nextSupervisionDate <= draft.assessmentCompletionDate) {
        problems.push('Next supervision date must be after the assessment completion date');
    }
    [
        ['primaryContactName', 'Primary contact person at site'],
        ['completedByName', 'Completed by name'],
        ['completedByDesignation', 'Designation of the Assessor'],
        ['completedByInstitution', 'Institution / organisation of the Assessor']
    ].forEach(([key, label]) => {
        if (draft[key] && !isTextOnly(draft[key])) problems.push(label + ' must be text only');
    });
    if (draft.primaryContactPhone && !isPhone(draft.primaryContactPhone)) {
        problems.push('Telephone must start with 0 and have 7 to 10 digits');
    }
    if (draft.primaryContactEmail && !isEmail(draft.primaryContactEmail)) {
        problems.push('Email must be a valid address');
    }
    if (draft.rhSupplier && !String(draft.rhSupplier).split(',').every(s => s === 'NMS' || s === 'JMS')) {
        problems.push('RH supplier / warehouse must be NMS, JMS or both');
    }
    return problems;
}

function showErrors(title, items) {
    const box = document.getElementById('visitErrors');
    if (!items || !items.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = `<b>${CL.esc(title)}</b><ul>${items.map(i => `<li>${CL.esc(i)}</li>`).join('')}</ul>`;
    box.hidden = false;
}

// ------------------------------------------------------------------ draft sync
function flattenDomainAttendees(draft) {
    const extras = draft.domainExtras || {};
    const rows = [];
    Object.keys(extras).forEach(domainId => {
        const extra = extras[domainId] || {};
        (extra.present || []).forEach(p => {
            if (p.fullName) rows.push({ ...p, personType: 'present', domainId: parseInt(domainId, 10) });
        });
        (extra.supervisors || []).forEach(p => {
            if (p.fullName) rows.push({ ...p, personType: 'supervisor', domainId: parseInt(domainId, 10) });
        });
    });
    return rows;
}

function flattenDomainActionPlans(draft) {
    const extras = draft.domainExtras || {};
    const rows = [];
    Object.keys(extras).forEach(domainId => {
        ((extras[domainId] || {}).actionPlan || []).forEach(item => {
            if (Object.values(item).some(Boolean)) rows.push({ ...item, domainId: parseInt(domainId, 10) });
        });
    });
    return rows;
}

function syncVisitFieldsToDraft() {
    const val = (id) => document.getElementById(id).value;
    const facilityEl = document.getElementById('facilitySelect');
    const observation = getDraft().observationNotes || {};
    saveDraft({
        regionId: val('regionSelect') || '',
        districtId: val('districtSelect') || '',
        subcountyId: val('subcountySelect') || '',
        facilityId: facilityEl.value ? parseInt(facilityEl.value, 10) : null,
        facilityName: selectedText(facilityEl),
        regionName: selectedText(document.getElementById('regionSelect')),
        districtName: selectedText(document.getElementById('districtSelect')),
        supervisionType: val('supervisionType'),
        supervisionDate: val('supervisionDate'),
        nextSupervisionDate: val('nextSupervisionDate'),
        assessmentCompletionDate: val('assessmentCompletionDate'),
        rhSupplier: val('rhSupplier'),
        facilityTypeDetail: val('facilityTypeDetail'),
        facilityOwnership: val('facilityOwnership'),
        primaryContactName: val('primaryContactName'),
        primaryContactPhone: val('primaryContactPhone'),
        primaryContactEmail: val('primaryContactEmail'),
        completedByName: val('completedByName'),
        completedByDesignation: val('completedByDesignation'),
        completedByInstitution: val('completedByInstitution'),
        notes: Object.values(observation).filter(Boolean).join('\n')
    });
    renderDomainCards();
}

// ------------------------------------------------------------------ rendering
function setStep(id, state) {
    const el = document.getElementById(id);
    el.classList.toggle('done', state === 'done');
    el.classList.toggle('idle', state === 'idle');
    el.innerHTML = state === 'done' ? '<i class="ti ti-check"></i>' : el.id.replace(/\D/g, '');
}

function renderDomainCards() {
    const draft = getDraft();
    const hasFacility = !!draft.facilityId;
    const detailsOk = hasFacility && visitProblems(draft).length === 0;
    const box = document.getElementById('domainCards');
    const responses = draft.responses || {};
    const answeredTotal = Object.keys(responses).length;

    setStep('step1N', hasFacility ? 'done' : 'active');
    setStep('step2N', detailsOk ? 'done' : (hasFacility ? 'active' : 'idle'));

    if (!domainsLoaded) return;
    if (!domainsCache.length) {
        box.innerHTML = `<div style="grid-column:1/-1">${CL.empty('No supervision areas loaded', 'The RH SPARS structure could not be loaded.', 'ti-hierarchy-2')}</div>`;
        return;
    }

    const ordered = [...domainsCache].sort((a, b) => (DOMAIN_RANK[a.code] || 99) - (DOMAIN_RANK[b.code] || 99));
    let domainsDone = 0;
    let qTotal = 0;
    box.innerHTML = ordered.map((d, i) => {
        const { total, answered } = answeredCountForDomain(draft, d);
        qTotal += total;
        const pct = total ? (answered / total) * 100 : 0;
        let pill = '<span class="cl-pill nodot sm">Not started</span>';
        let cta = 'Start';
        if (total && answered >= total) { pill = '<span class="cl-pill good sm">Complete</span>'; cta = 'Review'; domainsDone++; }
        else if (answered > 0) { pill = '<span class="cl-pill warn sm">In progress</span>'; cta = 'Continue'; }
        const tile = i % 2 ? 'cl-icon-tile sm' : 'cl-icon-tile sm teal';
        return `
            <button type="button" class="rs-domain${hasFacility ? '' : ' locked'}" data-domain-id="${d.id}" data-domain-code="${CL.esc(d.code)}"
                ${hasFacility ? '' : 'aria-disabled="true" title="Select a facility first"'}>
                <div class="top">
                    <span class="${tile}"><i class="ti ${DOMAIN_ICONS[d.code] || 'ti-folder-open'}"></i></span>
                    ${pill}
                </div>
                <div class="cl-stack" style="gap:4px">
                    <h3>${CL.esc(d.name)}</h3>
                    <div class="meta">${areasShownFor(d).length} thematic areas · ${total} questions</div>
                </div>
                <div class="prog"><div class="cl-bar sm"><span style="width:${pct.toFixed(1)}%"></span></div>${answered}/${total}</div>
                <div class="cta">${hasFacility ? cta : 'Select a facility first'} ${hasFacility ? '<i class="ti ti-arrow-right"></i>' : ''}</div>
            </button>`;
    }).join('');

    setStep('step3N', domainsDone === ordered.length ? 'done' : (detailsOk ? 'active' : 'idle'));

    document.getElementById('domainProgress').textContent = hasFacility
        ? `${domainsDone} of ${ordered.length} areas complete${draft.facilityName ? ' · ' + draft.facilityName : ''}`
        : 'Select a facility first';
    document.getElementById('answerProgress').textContent = answeredTotal
        ? `${answeredTotal} of ${qTotal} questions answered`
        : 'No answers yet';
    document.getElementById('answerBar').style.width = (qTotal ? Math.min(100, answeredTotal / qTotal * 100) : 0).toFixed(1) + '%';
    document.getElementById('submitVisitBtn').disabled = !(hasFacility && answeredTotal > 0);

    renderDraftNotice(draft, answeredTotal);
}

function renderDraftNotice(draft, answeredTotal) {
    const hasDraft = answeredTotal > 0 || !!draft.facilityId;
    document.getElementById('discardDraftBtn').hidden = !hasDraft;
    const notice = document.getElementById('draftNotice');
    if (answeredTotal > 0) {
        document.getElementById('draftNoticeText').textContent =
            `Draft in progress${draft.facilityName ? ' for ' + draft.facilityName : ''}: ${answeredTotal} answers saved in this browser tab. Submit the visit to record it — closing the tab discards the draft.`;
        notice.hidden = false;
    } else {
        notice.hidden = true;
    }
}

function openDomain(card) {
    syncVisitFieldsToDraft();
    if (!getDraft().facilityId) {
        CL.toast('Select a facility first.', 'warn');
        document.getElementById('facilitySelect').focus();
        return;
    }
    window.location.href = 'rhspars-assessment.html?domainId=' + card.getAttribute('data-domain-id');
}

async function loadDomains() {
    try {
        domainsCache = await apiList('/api/rhspars/structure');
    } catch (e) {
        domainsCache = [];
        CL.toast('Could not load supervision areas: ' + e.message, 'bad');
    }
    domainsLoaded = true;
    renderDomainCards();
}

// ------------------------------------------------------------------ geography + fields
async function initGeo() {
    const draft = getDraft();
    const regionSelect = document.getElementById('regionSelect');
    const districtSelect = document.getElementById('districtSelect');
    const subcountySelect = document.getElementById('subcountySelect');
    const facilitySelect = document.getElementById('facilitySelect');

    const today = todayISO();
    const supervisionDate = document.getElementById('supervisionDate');
    supervisionDate.value = today;
    supervisionDate.readOnly = true;
    if (!draft.assessmentCompletionDate) document.getElementById('assessmentCompletionDate').value = today;
    VISIT_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        if (el && draft[id]) el.value = draft[id];
    });
    if (draft.facilityTypeDetail) document.getElementById('facilityTypeDetail').value = draft.facilityTypeDetail;
    syncDateLimits();
    bindChoices();
    bindMulti();

    // Listeners
    regionSelect.addEventListener('change', async function () {
        resetSelect(districtSelect, 'Select district');
        resetSelect(subcountySelect, 'Select subcounty');
        resetSelect(facilitySelect, 'Select facility');
        applyFacilityType();
        saveDraft({ regionId: this.value || '', districtId: '', subcountyId: '', facilityId: null, facilityName: '' });
        renderDomainCards();
        if (!this.value) return;
        fillSelect(districtSelect, await apiList('/api/districts/' + this.value), 'Select district');
    });
    districtSelect.addEventListener('change', async function () {
        resetSelect(subcountySelect, 'Select subcounty');
        resetSelect(facilitySelect, 'Select facility');
        applyFacilityType();
        saveDraft({ districtId: this.value || '', subcountyId: '', facilityId: null, facilityName: '' });
        renderDomainCards();
        if (!this.value) return;
        fillSelect(subcountySelect, await apiList('/api/subcounties/' + this.value), 'Select subcounty');
    });
    subcountySelect.addEventListener('change', async function () {
        resetSelect(facilitySelect, 'Select facility');
        applyFacilityType();
        saveDraft({ subcountyId: this.value || '', facilityId: null, facilityName: '' });
        renderDomainCards();
        if (!this.value) return;
        fillSelect(facilitySelect, await apiList('/api/facilities/' + this.value), 'Select facility');
    });
    facilitySelect.addEventListener('change', () => {
        applyFacilityType();
        syncVisitFieldsToDraft();
    });
    document.getElementById('assessmentCompletionDate').addEventListener('change', () => {
        syncDateLimits();
        syncVisitFieldsToDraft();
    });
    ['supervisionType', 'supervisionDate', 'nextSupervisionDate', 'rhSupplier', 'facilityOwnership', 'facilityTypeDetail',
        'primaryContactName', 'primaryContactPhone', 'primaryContactEmail', 'completedByName', 'completedByDesignation', 'completedByInstitution']
        .forEach(id => document.getElementById(id).addEventListener('change', syncVisitFieldsToDraft));
    TEXT_FIELDS.forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => { el.value = lettersOnly(el.value); });
    });
    const phone = document.getElementById('primaryContactPhone');
    // Telephone: digits only, must begin with 0, at most 10 digits
    phone.addEventListener('input', () => {
        let v = digitsOnly(phone.value).slice(0, 10);
        if (v && v[0] !== '0') v = '0' + v.slice(0, 9);
        phone.value = v;
    });

    // Load + restore cascade from draft
    fillSelect(regionSelect, await apiList('/api/regions'), 'Select region', draft.regionId);
    if (draft.regionId) {
        fillSelect(districtSelect, await apiList('/api/districts/' + draft.regionId), 'Select district', draft.districtId);
        if (draft.districtId) {
            fillSelect(subcountySelect, await apiList('/api/subcounties/' + draft.districtId), 'Select subcounty', draft.subcountyId);
            if (draft.subcountyId) {
                fillSelect(facilitySelect, await apiList('/api/facilities/' + draft.subcountyId), 'Select facility', draft.facilityId);
                applyFacilityType();
                if (draft.facilityTypeDetail && !document.getElementById('facilityTypeDetail').value) {
                    document.getElementById('facilityTypeDetail').value = draft.facilityTypeDetail;
                }
            }
        }
    }
    renderDomainCards();

    // Admin-area lock (needs the options to exist). Restrictions set values without firing change,
    // so capture a locked facility into the draft afterwards.
    if (typeof applyAdminRestrictions === 'function') {
        window.restrictionsApplied = false;
        await applyAdminRestrictions();
        if (facilitySelect.value && String(facilitySelect.value) !== String(getDraft().facilityId || '')) {
            applyFacilityType();
            syncVisitFieldsToDraft();
        }
    }
}

// ------------------------------------------------------------------ submit
async function submitVisit() {
    const btn = document.getElementById('submitVisitBtn');
    syncVisitFieldsToDraft();
    const draft = getDraft();

    const problems = visitProblems(draft);
    if (problems.length) {
        showErrors('Complete the visit details before submitting', problems);
        document.getElementById('visitDetailsCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
    }
    const responses = draft.responses || {};
    if (!Object.keys(responses).length) {
        showErrors('Nothing to submit yet', ['Answer at least one supervision area before submitting.']);
        return;
    }
    showErrors();

    const incomplete = domainsCache.filter(d => {
        const { total, answered } = answeredCountForDomain(draft, d);
        return answered < total;
    }).length;
    if (incomplete > 0 &&
        !confirm(`${incomplete} supervision area(s) are still incomplete. Unanswered questions are left out of scoring. Submit anyway?`)) {
        return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="cl-spinner" style="border-color:rgba(255,255,255,.35);border-top-color:#fff"></span> Submitting…';

    try {
        const body = {
            facilityId: draft.facilityId,
            supervisionType: draft.supervisionType,
            supervisionDate: draft.supervisionDate,
            nextSupervisionDate: draft.nextSupervisionDate,
            rhSupplier: draft.rhSupplier,
            rhSuppliers: String(draft.rhSupplier || '').split(',').filter(Boolean),
            facilityTypeDetail: draft.facilityTypeDetail,
            facilityOwnership: draft.facilityOwnership,
            primaryContactName: draft.primaryContactName,
            primaryContactPhone: draft.primaryContactPhone,
            primaryContactEmail: draft.primaryContactEmail,
            completedByName: draft.completedByName || '',
            completedByDesignation: draft.completedByDesignation || '',
            completedByInstitution: draft.completedByInstitution || '',
            assessmentCompletionDate: draft.assessmentCompletionDate || '',
            notes: draft.notes || '',
            responses,
            actionPlan: flattenDomainActionPlans(draft),
            attendees: flattenDomainAttendees(draft)
        };
        const data = await CL.api('/api/rhspars/assessments', { method: 'POST', body });
        sessionStorage.removeItem(DRAFT_KEY);
        window.location.href = 'rhspars-view.html?id=' + data.id;
    } catch (e) {
        showErrors('Submit failed', [e.message || 'Submit failed']);
        CL.toast(e.message || 'Submit failed', 'bad');
        btn.disabled = false;
        btn.innerHTML = '<i class="ti ti-check"></i> Submit visit';
    }
}

// ------------------------------------------------------------------ recent visits
async function loadRecent() {
    const box = document.getElementById('recentList');
    try {
        const rows = (await apiList('/api/rhspars/assessments')).slice(0, 5);
        if (!rows.length) {
            box.innerHTML = CL.empty('No RH SPARS visits yet', 'Submitted visits will appear here.', 'ti-clipboard-heart');
            return;
        }
        box.innerHTML = `<div class="cl-table-wrap"><table class="cl-table">
            <thead><tr><th>Date</th><th>Facility</th><th style="min-width:180px">Facility score</th><th>Level</th><th></th></tr></thead>
            <tbody>${rows.map(r => {
                const pct = Number(r.grandPercentage) || 0;
                return `<tr class="clickable" data-href="rhspars-view.html?id=${r.id}">
                    <td class="muted">${CL.fmtDate(r.supervisionDate || r.createdAt)}</td>
                    <td><div class="cl-cell-main"><div><div class="t">${CL.esc(r.facilityName)}</div><div class="s">${CL.esc(r.districtName || '')}</div></div></div></td>
                    <td>${CL.scoreBar(pct, { size: 'sm' })}</td>
                    <td>${CL.levelPill(r.performanceLevel || CL.tone(pct).label, true)}</td>
                    <td class="num"><a class="cl-icon-btn" href="rhspars-view.html?id=${r.id}" aria-label="Open visit"><i class="ti ti-chevron-right"></i></a></td>
                </tr>`;
            }).join('')}</tbody></table></div>`;
        box.querySelectorAll('tr[data-href]').forEach(tr => tr.addEventListener('click', (e) => {
            if (!e.target.closest('a')) window.location.href = tr.dataset.href;
        }));
    } catch (e) {
        box.innerHTML = CL.empty('Unable to load recent visits', e.message, 'ti-alert-triangle');
    }
}

// ------------------------------------------------------------------ wire up
document.getElementById('submitVisitBtn').addEventListener('click', submitVisit);
document.getElementById('domainCards').addEventListener('click', (e) => {
    const card = e.target.closest('.rs-domain');
    if (card && !card.classList.contains('locked')) openDomain(card);
});
document.getElementById('discardDraftBtn').addEventListener('click', () => {
    if (!confirm('Discard this draft visit? All answers, people and action plan entries entered so far will be removed.')) return;
    sessionStorage.removeItem(DRAFT_KEY);
    window.location.reload();
});

Promise.all([initGeo(), loadDomains(), loadRecent()]).catch(err => CL.toast(err.message || 'Failed to load page', 'bad'));
