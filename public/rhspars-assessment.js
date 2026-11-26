// RH SPARS — supervision checklist for one domain (rhspars-assessment.html?domainId=N)
// Reads/writes the visit draft in sessionStorage[rhspars_draft]; rhspars-home.js submits it.
if (!localStorage.getItem('token')) window.location.href = '/';
sessionStorage.setItem('active_tool', 'rhspars');

const DRAFT_KEY = 'rhspars_draft';
const DOMAIN_RANK = { anc: 1, maternity: 2, fp: 3, commodities: 4, health_information: 5, general_facility: 6 };
const domainId = new URLSearchParams(location.search).get('domainId');

const responses = {};          // this domain's answers (merged into the draft as you go)
const questionWeights = {};
let domainQuestionIds = [];
let totalQuestions = 0;
let domains = [];              // ordered structure
let currentDomain = null;
let shownAreas = [];           // areas displayed for this domain
const areaDbDomain = {};       // thematic area id -> owning domain id (scoring follows the DB domain)
const questionArea = {};       // question id -> thematic area id

// ------------------------------------------------------------------ draft
function getDraft() {
    try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); }
    catch (e) { return {}; }
}

function mergedResponses() {
    const merged = { ...(getDraft().responses || {}) };
    domainQuestionIds.forEach(id => { delete merged[String(id)]; delete merged[id]; });
    Object.keys(responses).forEach(qid => { merged[String(qid)] = responses[qid]; });
    return merged;
}

// Answers and the notes box are written to the draft on every change so nothing is lost on reload.
function persistAnswers() {
    const draft = getDraft();
    const observationNotes = { ...(draft.observationNotes || {}) };
    const noteEl = document.getElementById('observationNote');
    if (noteEl) observationNotes[domainId] = noteEl.value;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, responses: mergedResponses(), observationNotes }));
}

// ------------------------------------------------------------------ structure
function areaKind(area) {
    const name = (area.name || '').toLowerCase();
    if (name.includes('health information system')) return 'his';
    if (name.includes('infrastructure')) return 'infra';
    return 'normal';
}

function areasForDomain(domain) {
    const own = domain.thematicAreas || [];
    const borrowed = (kind) => {
        const out = [];
        domains.forEach(d => {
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

function displayAreaName(name) {
    if (/essential equipment/i.test(name)) return 'Essential equipment: assess for availability and functionality of the following';
    if (/emergency medicines/i.test(name)) return 'Emergency medicines: assess for availability of the following';
    return name;
}

function guideFor(area) {
    const name = area.name || '';
    if (/job aid|protocol/i.test(name)) return 'Check that each protocol or job aid is available at the workstation. Protocols such as PPH, hypertension in pregnancy, PPFP, PAC FP, HIV EMTCT and the cervical and breast cancer charts and protocols are each scored on their own. Observe use of the job aids, or ask the provider to demonstrate if no client is present, and write what you saw in the notes box.';
    if (/essential equipment/i.test(name)) return 'Score Yes only when the item is available and functional. Score NA if this service is not provided.';
    if (/emergency medicines/i.test(name)) return 'Score Yes if the medicine is available and No if it is not. Score NA if this service is not provided.';
    if (/committee/i.test(name)) return 'This section assesses the presence and functionality of facility committees. Review minutes from the previous quarter for meetings held and for discussion of RH services.';
    if (/infection/i.test(name)) return 'Check that infection prevention measures are in place at this service point.';
    if (/commodit|stock|drug/i.test(name)) return 'This section assesses stock management practices, including availability of essential commodities, correct use of stock cards, and risk of expiry.';
    if (/health information|hmis|register/i.test(name)) return 'Assess the paper register, the eRegister and the EMR functional module (e.g., eAFYA, Clinic Master, Ug-EMR) separately. If the register is available, review ten random entries for completeness and check that monthly summaries are present. These register checks are asked here so they are not repeated under each service.';
    if (/signage|poster/i.test(name)) return 'Check signage in English and a local language, including the day and time of the service and directions inside the facility.';
    if (/infrastructure/i.test(name)) return 'These space and privacy questions are asked once here, for the service they belong to, so they are not repeated inside each program area.';
    return '';
}

// ------------------------------------------------------------------ scoring (mirrors handlers/rhspars.go)
// Thematic area % = Yes weight ÷ (Yes+No weight); NA excluded.
// Domain % = mean of its scored thematic areas (grouped by the area's own domain).
// Facility % = mean of the scored domains.
function scoreAll(allResponses) {
    const area = {};
    Object.keys(allResponses).forEach(qid => {
        const taId = questionArea[qid];
        const r = allResponses[qid];
        if (taId == null || (r !== 'Yes' && r !== 'No')) return;
        const w = questionWeights[qid] || 1;
        const a = area[taId] || (area[taId] = { possible: 0, achieved: 0 });
        a.possible += w;
        if (r === 'Yes') a.achieved += w;
    });
    const areaPct = {};
    const byDomain = {};
    Object.keys(area).forEach(taId => {
        const pct = area[taId].achieved / area[taId].possible * 100;
        areaPct[taId] = pct;
        (byDomain[areaDbDomain[taId]] = byDomain[areaDbDomain[taId]] || []).push(pct);
    });
    const domainPct = {};
    Object.keys(byDomain).forEach(d => { domainPct[d] = byDomain[d].reduce((s, p) => s + p, 0) / byDomain[d].length; });
    const vals = Object.values(domainPct);
    const overall = vals.length ? vals.reduce((s, p) => s + p, 0) / vals.length : null;
    return { areaPct, domainPct, overall, scoredDomains: vals.length };
}

// Score for the areas shown on this page (what the supervisor is looking at).
function displayedScore(areaPct) {
    const pcts = shownAreas.map(a => areaPct[a.id]).filter(p => p != null);
    return pcts.length ? pcts.reduce((s, p) => s + p, 0) / pcts.length : null;
}

// ------------------------------------------------------------------ live updates
function updateProgress() {
    const answered = domainQuestionIds.filter(id => responses[id]).length;
    const pct = totalQuestions ? (answered / totalQuestions) * 100 : 0;
    document.getElementById('progressBar').style.width = pct.toFixed(1) + '%';
    document.getElementById('progressLabel').textContent = `${answered}/${totalQuestions} answered`;
    document.getElementById('answeredStat').innerHTML = `${answered}<span class="text-faint" style="font-size:15px;font-weight:500"> / ${totalQuestions}</span>`;

    const all = mergedResponses();
    const s = scoreAll(all);

    // Area cards
    let areasDone = 0;
    shownAreas.forEach(a => {
        const qs = a.questions || [];
        const done = qs.filter(q => responses[q.id]).length;
        if (qs.length && done === qs.length) areasDone++;
        const el = document.getElementById('areaScore-' + a.id);
        if (el) {
            const p = s.areaPct[a.id];
            el.innerHTML = `<span class="cl-card-meta">${done}/${qs.length}</span>` +
                (p == null ? '<span class="cl-pill nodot sm">Not scored</span>' : `<span class="cl-pill ${CL.tone(p).key} sm">${p.toFixed(0)}%</span>`);
        }
    });
    document.getElementById('areaDoneStat').textContent = `${areasDone} complete`;

    // Domain score (as displayed here)
    const dp = displayedScore(s.areaPct);
    const valEl = document.getElementById('domainScoreValue');
    const lblEl = document.getElementById('domainScoreLabel');
    if (dp == null) {
        valEl.textContent = '—';
        valEl.className = 'v';
        lblEl.textContent = 'Answer Yes or No to see the score';
    } else {
        const t = CL.tone(dp);
        valEl.textContent = dp.toFixed(1) + '%';
        valEl.className = 'v tone-' + t.key;
        lblEl.innerHTML = CL.levelPill(t.label, true);
    }

    // Overall
    const ov = s.overall;
    document.getElementById('overallPct').textContent = ov == null ? '—' : ov.toFixed(1) + '%';
    document.getElementById('overallPct').className = 'big' + (ov == null ? '' : ' tone-' + CL.tone(ov).key);
    document.getElementById('overallLevel').innerHTML = ov == null ? '' : CL.pctPill(ov, true);
    const bar = document.getElementById('overallBar');
    bar.style.width = (ov || 0).toFixed(1) + '%';
    bar.className = ov == null ? '' : CL.tone(ov).key;
    document.getElementById('overallMeta').textContent = ov == null
        ? 'Mean of scored areas, as calculated on submit'
        : `${s.scoredDomains} of ${domains.length} areas scored · mean of scored areas`;

    renderStepper(all, s);
}

function renderStepper(all, s) {
    const box = document.getElementById('domainStepper');
    box.innerHTML = domains.map((d, i) => {
        const areas = areasForDomain(d);
        let total = 0, answered = 0;
        areas.forEach(a => (a.questions || []).forEach(q => { total++; if (all[String(q.id)]) answered++; }));
        const current = String(d.id) === String(domainId);
        const complete = total && answered >= total;
        const pct = s.domainPct[d.id];
        const n = complete ? '<i class="ti ti-check"></i>' : (i + 1);
        const nCls = complete ? 'done' : (current || answered ? '' : 'idle');
        return `<button type="button" class="rs-stepper-item${current ? ' current' : ''}" data-goto="${d.id}" ${current ? 'aria-current="step"' : ''}>
            <span class="cl-step-n ${nCls}">${n}</span>
            <span class="nm">${CL.esc(d.name)}</span>
            <span class="sub"><span class="cl-bar sm"><span style="width:${total ? (answered / total * 100).toFixed(1) : 0}%"></span></span>${answered}/${total}<span class="sc">${pct == null ? '—' : pct.toFixed(0) + '%'}</span></span>
        </button>`;
    }).join('');
}

function setResponse(qid, value) {
    responses[qid] = value;
    const row = document.querySelector(`.cl-q[data-qid="${qid}"]`);
    if (row) row.classList.remove('unanswered');
    persistAnswers();
    updateProgress();
}

// ------------------------------------------------------------------ rendering
function questionRow(q, n) {
    const w = questionWeights[q.id];
    const tag = w >= 10 ? '<span class="cl-tag crit">Critical</span>' : w >= 5 ? '<span class="cl-tag imp">Important</span>' : '';
    const val = responses[q.id];
    const opt = (v, cls, label) => {
        const id = `q${q.id}_${cls}`;
        return `<input type="radio" name="q_${q.id}" id="${id}" value="${v}" ${val === v ? 'checked' : ''}><label for="${id}" class="${cls}">${label}</label>`;
    };
    return `<div class="cl-q${val ? '' : ' unanswered'}" data-qid="${q.id}">
        <div class="cl-q-left"><span class="cl-q-n">${n}</span>
            <div class="cl-q-text${w >= 10 ? ' critical' : ''}">${CL.esc(q.text)}${tag ? `<div class="cl-q-meta">${tag}</div>` : ''}</div>
        </div>
        <div class="cl-answer" role="radiogroup" aria-label="Response">${opt('Yes', 'yes', 'Yes')}${opt('No', 'no', 'No')}${opt('NA', 'na', 'N/A')}</div>
    </div>`;
}

function areaCard(area) {
    const qs = area.questions || [];
    const guide = guideFor(area);
    return `<section class="cl-card" data-area="${area.id}">
        <div class="rs-area-head">
            <div class="cl-stack" style="gap:4px;min-width:0;flex:1">
                <h2 class="cl-card-title">${CL.esc(displayAreaName(area.name))}</h2>
                <p class="cl-card-sub">${qs.length} question${qs.length === 1 ? '' : 's'}</p>
            </div>
            <div class="r">
                <span class="r" id="areaScore-${area.id}"></span>
                <button type="button" class="cl-btn cl-btn-quiet cl-btn-xs" data-na-area="${area.id}" title="Mark every unanswered question in this section as N/A"><i class="ti ti-ban"></i> Rest N/A</button>
            </div>
        </div>
        ${guide ? `<details class="rs-guide"><summary><i class="ti ti-info-circle"></i> Guidance</summary><p>${CL.esc(guide)}</p></details>` : ''}
        <div class="rs-qs">${qs.map((q, i) => questionRow(q, i + 1)).join('')}</div>
    </section>`;
}

function personFields(person) {
    const p = person || {};
    const v = (x) => CL.esc(x || '');
    return `<div class="person-row">
        <input class="form-control p-name text-only" placeholder="Name" aria-label="Name" value="${v(p.fullName)}">
        <input class="form-control p-cadre text-only" placeholder="Cadre / position" aria-label="Cadre / position" value="${v(p.cadrePosition)}">
        <button type="button" class="cl-icon-btn danger remove-row" aria-label="Remove"><i class="ti ti-x"></i></button>
        <input class="form-control p-aff text-only" placeholder="Affiliation" aria-label="Affiliation" value="${v(p.affiliation)}">
        <input class="form-control p-contact digits-only" inputmode="numeric" placeholder="Phone (numbers only)" aria-label="Contact" value="${v(p.contact)}">
    </div>`;
}

function actionFields(item) {
    const a = item || {};
    const v = (x) => CL.esc(x || '');
    return `<div class="action-row">
        <input class="form-control ap-gap words-required" placeholder="Gap identified" aria-label="Gap identified" value="${v(a.gapIdentified)}">
        <input class="form-control ap-action words-required" placeholder="Action / recommendation" aria-label="Action / recommendation" value="${v(a.actionRecommendation)}">
        <input class="form-control ap-mov words-required" placeholder="Means of verification" aria-label="Means of verification" value="${v(a.meansOfVerification)}">
        <input class="form-control ap-person words-required" placeholder="Responsible person" aria-label="Responsible person" value="${v(a.responsiblePerson)}">
        <input class="form-control ap-time words-required" placeholder="e.g. 2 weeks" aria-label="Time frame" value="${v(a.timeFrame)}">
        <button type="button" class="cl-icon-btn danger remove-row" aria-label="Remove"><i class="ti ti-x"></i></button>
    </div>`;
}

// People entered under another area of this visit (to save re-typing the same team)
function otherDomainPeople() {
    const extras = getDraft().domainExtras || {};
    for (const d of domains) {
        if (String(d.id) === String(domainId)) continue;
        const e = extras[d.id];
        if (e && ((e.present || []).length || (e.supervisors || []).length)) return { name: d.name, extra: e };
    }
    return null;
}

function domainFollowUpCard(domain) {
    const extra = ((getDraft().domainExtras || {})[domain.id]) || {};
    const present = extra.present && extra.present.length ? extra.present : [{}];
    const supervisors = extra.supervisors && extra.supervisors.length ? extra.supervisors : [{}];
    const actions = extra.actionPlan && extra.actionPlan.length ? extra.actionPlan : [{}];
    const source = otherDomainPeople();
    return `<section class="cl-card" id="domainFollowUp">
        <div class="cl-card-head">
            <div><h2 class="cl-card-title">People present and supervisors</h2><p class="cl-card-sub">Recorded for ${CL.esc(domain.name)}.</p></div>
            ${source ? `<button type="button" class="cl-btn cl-btn-ghost cl-btn-sm" id="copyPeopleBtn" title="Copy from ${CL.esc(source.name)}"><i class="ti ti-copy"></i> Copy from ${CL.esc(source.name)}</button>` : ''}
        </div>
        <div class="rs-people">
            <div>
                <div class="rs-list-head"><span class="cl-label">Individuals present</span><button type="button" class="cl-btn cl-btn-quiet cl-btn-xs" id="addPresentBtn"><i class="ti ti-plus"></i> Add person</button></div>
                <div id="presentList">${present.map(personFields).join('')}</div>
            </div>
            <div>
                <div class="rs-list-head"><span class="cl-label">Supervisors</span><button type="button" class="cl-btn cl-btn-quiet cl-btn-xs" id="addSupervisorBtn"><i class="ti ti-plus"></i> Add supervisor</button></div>
                <div id="supervisorList">${supervisors.map(personFields).join('')}</div>
            </div>
        </div>
        <div class="cl-divider"></div>
        <div class="cl-card-head">
            <div><h2 class="cl-card-title">Action plan</h2><p class="cl-card-sub">Gaps found in this area and what will be done about them.</p></div>
            <button type="button" class="cl-btn cl-btn-ghost cl-btn-sm" id="addActionBtn"><i class="ti ti-plus"></i> Add action</button>
        </div>
        <div>
            <div class="rs-ap-head"><span>Gap identified</span><span>Action / recommendation</span><span>Means of verification</span><span>Responsible person</span><span>Time frame</span><span></span></div>
            <div id="actionPlanList">${actions.map(actionFields).join('')}</div>
        </div>
    </section>`;
}

function bindDomainFollowUp() {
    const card = document.getElementById('domainFollowUp');
    document.getElementById('addPresentBtn').addEventListener('click', () => {
        document.getElementById('presentList').insertAdjacentHTML('beforeend', personFields());
    });
    document.getElementById('addSupervisorBtn').addEventListener('click', () => {
        document.getElementById('supervisorList').insertAdjacentHTML('beforeend', personFields());
    });
    document.getElementById('addActionBtn').addEventListener('click', () => {
        document.getElementById('actionPlanList').insertAdjacentHTML('beforeend', actionFields());
    });
    const copyBtn = document.getElementById('copyPeopleBtn');
    if (copyBtn) copyBtn.addEventListener('click', () => {
        const src = otherDomainPeople();
        if (!src) return;
        const fill = (listId, people) => {
            if (!people || !people.length) return;
            const list = document.getElementById(listId);
            const existing = readPeople(listId);
            list.innerHTML = existing.concat(people).map(personFields).join('');
        };
        fill('presentList', src.extra.present);
        fill('supervisorList', src.extra.supervisors);
        CL.toast('Copied people from ' + src.name);
    });
    card.addEventListener('click', (event) => {
        const btn = event.target.closest('.remove-row');
        if (!btn) return;
        const row = btn.closest('.person-row, .action-row');
        if (row.parentElement.children.length > 1) row.remove();
        else row.querySelectorAll('input').forEach(input => { input.value = ''; });
    });
    card.addEventListener('input', (event) => {
        const input = event.target;
        if (input.classList.contains('text-only')) input.value = input.value.replace(/[0-9]/g, '');
        if (input.classList.contains('digits-only')) input.value = input.value.replace(/\D/g, '');
    });
}

function followUpProblems(follow) {
    const problems = [];
    (follow.present || []).concat(follow.supervisors || []).forEach(person => {
        ['fullName', 'cadrePosition', 'affiliation'].forEach(key => {
            if (person[key] && /[0-9]/.test(person[key])) problems.push('Name, cadre, and affiliation must be text only');
        });
        if (person.contact && /\D/.test(person.contact)) problems.push('Contact must be numbers only');
    });
    (follow.actionPlan || []).forEach(item => {
        ['gapIdentified', 'actionRecommendation', 'meansOfVerification', 'responsiblePerson', 'timeFrame'].forEach(key => {
            if (item[key] && !/[A-Za-z]/.test(item[key])) problems.push('Action plan entries must include words, not numbers alone');
        });
    });
    return [...new Set(problems)];
}

function readPeople(listId) {
    return [...document.querySelectorAll('#' + listId + ' .person-row')].map(row => ({
        fullName: row.querySelector('.p-name').value.trim(),
        cadrePosition: row.querySelector('.p-cadre').value.trim(),
        affiliation: row.querySelector('.p-aff').value.trim(),
        contact: row.querySelector('.p-contact').value.trim()
    })).filter(p => p.fullName || p.cadrePosition || p.affiliation || p.contact);
}

function readDomainFollowUp() {
    return {
        present: readPeople('presentList'),
        supervisors: readPeople('supervisorList'),
        actionPlan: [...document.querySelectorAll('#actionPlanList .action-row')].map(row => ({
            gapIdentified: row.querySelector('.ap-gap').value.trim(),
            actionRecommendation: row.querySelector('.ap-action').value.trim(),
            meansOfVerification: row.querySelector('.ap-mov').value.trim(),
            responsiblePerson: row.querySelector('.ap-person').value.trim(),
            timeFrame: row.querySelector('.ap-time').value.trim()
        })).filter(item => Object.values(item).some(Boolean))
    };
}

// ------------------------------------------------------------------ save + navigate
// Saves answers, notes and this domain's people / action plan into the draft. Returns false if invalid.
function saveDomain() {
    if (!currentDomain) return true;
    const followUp = readDomainFollowUp();
    const problems = followUpProblems(followUp);
    if (problems.length) {
        problems.forEach(p => CL.toast(p, 'bad'));
        document.getElementById('domainFollowUp').scrollIntoView({ behavior: 'smooth', block: 'start' });
        return false;
    }
    persistAnswers();
    const draft = getDraft();
    const domainExtras = { ...(draft.domainExtras || {}) };
    domainExtras[domainId] = followUp;
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, domainExtras }));
    return true;
}

function goTo(url) {
    if (saveDomain()) window.location.href = url;
}

function neighbour(offset) {
    const i = domains.findIndex(d => String(d.id) === String(domainId));
    return domains[i + offset] || null;
}

function setupNav() {
    const prev = neighbour(-1);
    const next = neighbour(1);
    const prevBtn = document.getElementById('prevBtn');
    const nextBtn = document.getElementById('nextBtn');
    if (prev) {
        prevBtn.hidden = false;
        prevBtn.title = prev.name;
        prevBtn.addEventListener('click', () => goTo('rhspars-assessment.html?domainId=' + prev.id));
    }
    if (next) {
        nextBtn.hidden = false;
        nextBtn.querySelector('span').textContent = 'Next: ' + next.name;
        nextBtn.addEventListener('click', () => goTo('rhspars-assessment.html?domainId=' + next.id));
    } else {
        document.getElementById('saveBtn').className = 'cl-btn cl-btn-primary';
        document.getElementById('saveBtn').innerHTML = '<i class="ti ti-check"></i> Save &amp; review visit';
    }
}

// ------------------------------------------------------------------ load
async function loadForm() {
    const draft = getDraft();
    if (!draft.facilityId) {
        window.location.href = 'rhspars-home.html';
        return;
    }
    if (!domainId) {
        window.location.href = 'rhspars-home.html';
        return;
    }

    document.getElementById('facilityLabel').textContent = draft.facilityName || ('Facility #' + draft.facilityId);
    const typeLabel = draft.supervisionType === 'self' ? 'Self assessment' : draft.supervisionType === 'external' ? 'External supervision' : '';
    document.getElementById('visitMeta').textContent =
        [draft.districtName, typeLabel, draft.supervisionDate ? CL.fmtDate(draft.supervisionDate) : ''].filter(Boolean).map(s => ' · ' + s).join('');

    const structure = await CL.api('/api/rhspars/structure');
    domains = (Array.isArray(structure) ? structure : []).sort((a, b) => (DOMAIN_RANK[a.code] || 99) - (DOMAIN_RANK[b.code] || 99));
    domains.forEach(d => (d.thematicAreas || []).forEach(a => {
        areaDbDomain[a.id] = d.id;
        (a.questions || []).forEach(q => {
            questionArea[q.id] = a.id;
            questionWeights[q.id] = q.scoreWeight || q.score_weight || 1;
        });
    }));

    currentDomain = domains.find(d => String(d.id) === String(domainId));
    const root = document.getElementById('formRoot');
    if (!currentDomain) {
        root.innerHTML = `<div class="cl-card">${CL.empty('Supervision area not found', 'Return to the visit and pick an area.', 'ti-help-circle')}</div>`;
        return;
    }

    document.getElementById('domainTitle').textContent = currentDomain.name;
    document.getElementById('crumbDomain').textContent = currentDomain.name;
    document.title = currentDomain.name + ' · RH SPARS';

    const saved = draft.responses || {};
    shownAreas = areasForDomain(currentDomain);
    shownAreas.forEach(area => (area.questions || []).forEach(q => {
        domainQuestionIds.push(q.id);
        totalQuestions++;
        if (saved[String(q.id)]) responses[q.id] = saved[String(q.id)];
    }));
    document.getElementById('areaCountStat').textContent = shownAreas.length;

    const priorNote = (draft.observationNotes || {})[currentDomain.id] || '';
    root.innerHTML =
        (shownAreas.length ? shownAreas.map(areaCard).join('') : `<div class="cl-card">${CL.empty('No thematic areas', 'This supervision area has no questions configured.', 'ti-list-check')}</div>`) +
        `<section class="cl-card">
            <div><h2 class="cl-card-title">Observation notes</h2><p class="cl-card-sub">Observe use of job aids, or request a demonstration if no client is available.</p></div>
            <textarea class="form-control" id="observationNote" rows="3" placeholder="What you observed">${CL.esc(priorNote)}</textarea>
        </section>` +
        domainFollowUpCard(currentDomain);

    bindDomainFollowUp();
    root.addEventListener('change', (e) => {
        const input = e.target;
        if (input.type === 'radio' && input.name.startsWith('q_')) setResponse(parseInt(input.name.slice(2), 10), input.value);
    });
    root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-na-area]');
        if (!btn) return;
        const area = shownAreas.find(a => String(a.id) === btn.dataset.naArea);
        let n = 0;
        (area.questions || []).forEach(q => {
            if (responses[q.id]) return;
            responses[q.id] = 'NA';
            const radio = document.getElementById(`q${q.id}_na`);
            if (radio) radio.checked = true;
            const row = document.querySelector(`.cl-q[data-qid="${q.id}"]`);
            if (row) row.classList.remove('unanswered');
            n++;
        });
        persistAnswers();
        updateProgress();
        CL.toast(n ? `${n} question${n === 1 ? '' : 's'} marked N/A` : 'All questions in this section are already answered', n ? 'good' : 'warn');
    });
    let noteTimer;
    document.getElementById('observationNote').addEventListener('input', () => {
        clearTimeout(noteTimer);
        noteTimer = setTimeout(persistAnswers, 400);
    });

    setupNav();
    updateProgress();
}

// ------------------------------------------------------------------ wire up
document.getElementById('saveBtn').addEventListener('click', () => goTo('rhspars-home.html'));
document.getElementById('domainStepper').addEventListener('click', (e) => {
    const item = e.target.closest('[data-goto]');
    if (item && item.dataset.goto !== String(domainId)) goTo('rhspars-assessment.html?domainId=' + item.dataset.goto);
});
document.querySelector('[data-nav-home]').addEventListener('click', (e) => {
    e.preventDefault();
    goTo('rhspars-home.html');
});

loadForm().catch(err => {
    document.getElementById('formRoot').innerHTML =
        `<div class="cl-card">${CL.empty('Could not load the checklist', err.message, 'ti-alert-triangle')}</div>`;
});
