// Proficiency assessment scoring form (assessment.html)
// Scoring mirrors handlers/scoring.go: Yes earns the weight, No earns 0, NA and
// unanswered items are excluded. Weights: 10 critical, 5 important, 2 normal.
// Critical and important items (weight > 2) are mandatory.

const API_BASE = '/api';

let assessmentData = {
    typeId: null,
    facilityId: null,
    facilityName: null,
    healthWorkerId: null,
    healthWorker: null,
    typeName: '',
    thematicAreas: [],
    responses: {}
};
let isSubmittingAssessment = false;

function logEvent(category, action, data) {
    if (!window.EventLogger) return;
    window.EventLogger.log(category, action, Object.assign({}, data || {}, { timestamp: new Date().toISOString() }));
}

function getQuestionWeight(question) {
    const weight = Number(question.scoreWeight ?? question.score_weight ?? 0);
    return Number.isNaN(weight) ? 0 : weight;
}

function weightTag(weight, question) {
    if (question.isCritical || weight >= 10) return '<span class="cl-tag crit"><i class="ti ti-alert-square-rounded"></i>Critical · ' + weight + ' pts</span>';
    if (question.isImportant || weight >= 5) return '<span class="cl-tag imp">Important · ' + weight + ' pts</span>';
    return '<span class="cl-tag">' + weight + ' pts</span>';
}

function isMandatory(question) {
    return getQuestionWeight(question) > 2;
}

document.addEventListener('DOMContentLoaded', function () {
    const urlParams = new URLSearchParams(window.location.search);
    assessmentData.typeId = urlParams.get('typeId');
    assessmentData.healthWorkerId = urlParams.get('healthWorkerId');
    assessmentData.facilityId = urlParams.get('facilityId');
    assessmentData.facilityName = urlParams.get('facilityName') || '';
    assessmentData.typeName = urlParams.get('typeName') || urlParams.get('typeCode') || '';

    logEvent('assessment', 'page_load', {
        typeId: assessmentData.typeId,
        healthWorkerId: assessmentData.healthWorkerId,
        facilityId: assessmentData.facilityId
    });

    if (assessmentData.typeName) {
        document.getElementById('assessmentTypeName').textContent = assessmentData.typeName;
        document.getElementById('assessmentTypeDisplay').textContent = assessmentData.typeName;
        document.title = assessmentData.typeName + ' · Proficiency Score Tool';
    }
    document.getElementById('facilityName').textContent = assessmentData.facilityName || '—';

    const assessor = document.getElementById('assessorName');
    const me = CL.currentUser();
    if (assessor && !assessor.value && me.name) assessor.value = me.name;

    document.getElementById('submitAssessment').addEventListener('click', submitAssessment);
    document.getElementById('nextUnanswered').addEventListener('click', () => jumpToUnanswered(false));

    if (!assessmentData.typeId || !assessmentData.healthWorkerId) {
        document.getElementById('formView').innerHTML =
            '<section class="cl-card">' + CL.empty('No assessment selected', 'Go back and choose a health worker and an assessment type.', 'ti-clipboard-x') +
            '<div class="text-center"><a class="cl-btn cl-btn-primary" href="home.html"><i class="ti ti-arrow-left"></i>Back to assessments</a></div></section>';
        return;
    }

    resolveTypeName();
    loadHealthWorkerInfo().then(loadThematicAreas);

    // Warn before leaving with unsaved answers
    window.addEventListener('beforeunload', e => {
        if (!isSubmittingAssessment && Object.keys(assessmentData.responses).length) {
            e.preventDefault();
            e.returnValue = '';
        }
    });
});

// The landing page passes the type name; older links only carry the code.
async function resolveTypeName() {
    try {
        const types = await CL.api(`${API_BASE}/assessment-types`);
        const t = (Array.isArray(types) ? types : []).find(x => String(x.id) === String(assessmentData.typeId));
        if (t && t.name) {
            assessmentData.typeName = t.name;
            document.getElementById('assessmentTypeName').textContent = t.name;
            document.getElementById('assessmentTypeDisplay').textContent = t.name;
            document.title = t.name + ' · Proficiency Score Tool';
        }
    } catch (e) { /* keep URL value */ }
}

async function loadHealthWorkerInfo() {
    const nameEl = document.getElementById('healthWorkerName');
    try {
        const hw = await CL.api(`${API_BASE}/health-workers/${assessmentData.healthWorkerId}`);
        assessmentData.healthWorker = hw;
        nameEl.textContent = hw.fullName || '—';
        document.getElementById('hwAvatar').textContent = CL.initials(hw.fullName);
        document.getElementById('healthWorkerContact').textContent = [hw.cadre, hw.phoneNumber, hw.email].filter(Boolean).join(' · ');
        // The assessment is recorded against the worker's current facility
        if (hw.facilityName) {
            assessmentData.facilityName = hw.facilityName;
            document.getElementById('facilityName').textContent = hw.facilityName;
        }
        if (hw.facilityId && !assessmentData.facilityId) assessmentData.facilityId = hw.facilityId;
    } catch (error) {
        console.error('Error loading health worker:', error.message);
        nameEl.textContent = 'Health worker #' + assessmentData.healthWorkerId;
        CL.toast('Could not load health worker details: ' + error.message, 'bad');
    }
}

let isLoadingThematicAreas = false;
async function loadThematicAreas() {
    if (isLoadingThematicAreas) return;
    isLoadingThematicAreas = true;
    const container = document.getElementById('thematicAreasAccordion');
    try {
        const thematicAreas = await CL.api(`${API_BASE}/assessment-types/${assessmentData.typeId}/thematic-areas`);
        if (!Array.isArray(thematicAreas)) throw new Error('Invalid response format: expected array of thematic areas');

        // Deduplicate by logical identity (name + display order) to guard against duplicate rows
        const seen = new Set();
        const areas = thematicAreas.filter(area => {
            const key = String(area.name || '').trim().toLowerCase() + '|' + (typeof area.displayOrder === 'number' ? area.displayOrder : '');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });

        const questionLists = await Promise.all(areas.map(a => loadQuestions(a.id)));
        areas.forEach((a, i) => { a.questions = questionLists[i]; });
        assessmentData.thematicAreas = areas;

        if (!areas.length) {
            container.innerHTML = '<section class="cl-card">' + CL.empty('No questions configured', 'This assessment type has no thematic areas yet.', 'ti-clipboard-x') + '</section>';
            return;
        }

        let n = 0;
        container.innerHTML = areas.map((area, i) => renderArea(area, i, () => ++n)).join('');
        container.addEventListener('change', onAnswer);
        document.getElementById('thematicProgress').addEventListener('click', e => {
            const chip = e.target.closest('[data-area]');
            if (chip) document.getElementById('area-' + chip.dataset.area).scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        updateProgress();
    } catch (error) {
        console.error('Error loading thematic areas:', error.message);
        assessmentData.thematicAreas = [];
        container.innerHTML = '<section class="cl-card"><div class="alert alert-danger mb-0">Could not load the assessment: ' + CL.esc(error.message) + '</div></section>';
    } finally {
        isLoadingThematicAreas = false;
    }
}

async function loadQuestions(thematicAreaId) {
    try {
        const questions = await CL.api(`${API_BASE}/thematic-areas/${thematicAreaId}/questions`);
        if (!Array.isArray(questions)) return [];
        // Deduplicate by text within a thematic area
        const seen = new Set();
        return questions.filter(q => {
            const key = String(q.text || '').trim().toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    } catch (error) {
        console.error('Error loading questions:', error.message);
        return [];
    }
}

function renderArea(area, index, nextNum) {
    const qs = area.questions || [];
    const mandatory = qs.filter(isMandatory).length;
    return `
        <section class="cl-card flush area-card" id="area-${area.id}">
            <div class="cl-card-head">
                <div class="cl-step">
                    <span class="idx">${index + 1}</span>
                    <div class="cl-stack" style="gap:2px">
                        <h2 class="cl-card-title">${CL.esc(area.name)}</h2>
                        <p class="cl-card-sub">${qs.length} item${qs.length === 1 ? '' : 's'}${mandatory ? ' · ' + mandatory + ' mandatory' : ''}</p>
                    </div>
                </div>
                <div class="cl-row-flex">
                    <span class="cl-card-meta" id="answered-${area.id}">0 / ${qs.length} answered</span>
                    <span id="badge-${area.id}"><span class="cl-pill nodot sm">Not scored</span></span>
                </div>
            </div>
            <div class="area-body" id="questions-${area.id}">
                ${qs.length ? qs.map(q => renderQuestion(q, area.id, nextNum())).join('') : CL.empty('No questions in this area', '', 'ti-circle-minus')}
            </div>
        </section>`;
}

function renderQuestion(question, thematicAreaId, num) {
    const id = question.id;
    const weight = getQuestionWeight(question);
    const crit = question.isCritical || weight >= 10;
    const name = 'q-' + id;
    const opt = (value, label, cls) =>
        `<input type="radio" name="${name}" id="${name}-${cls}" value="${value}" data-question-id="${id}" data-area-id="${thematicAreaId}">` +
        `<label for="${name}-${cls}" class="${cls}">${label}</label>`;
    return `
        <div class="cl-q" data-question-id="${id}" id="qrow-${id}">
            <div style="min-width:0">
                <div class="cl-q-text${crit ? ' critical' : ''}"><span class="q-num">${num}.</span>${CL.esc(question.text)}</div>
                <div class="cl-q-meta">${weightTag(weight, question)}${isMandatory(question) ? '<span>Required</span>' : '<span>Optional</span>'}</div>
            </div>
            <div class="cl-answer" role="radiogroup" aria-label="Response">
                ${opt('Yes', 'Yes', 'yes')}${opt('No', 'No', 'no')}${opt('NA', 'N/A', 'na')}
            </div>
        </div>`;
}

function onAnswer(e) {
    const input = e.target;
    if (!input.matches('input[type="radio"][data-question-id]')) return;
    const questionId = parseInt(input.dataset.questionId, 10);
    assessmentData.responses[questionId] = input.value;
    const row = document.getElementById('qrow-' + questionId);
    if (row) row.classList.remove('missing');
    logEvent('assessment', 'question_response', {
        questionId: questionId,
        response: input.value,
        thematicAreaId: parseInt(input.dataset.areaId, 10)
    });
    updateProgress();
}

// Compute totals with the same rules the server uses
function computeScores() {
    let total = 0, answered = 0, mandatoryLeft = 0, possible = 0, achieved = 0;
    const areas = {};
    (assessmentData.thematicAreas || []).forEach(area => {
        const a = { possible: 0, achieved: 0, answered: 0, total: 0, mandatoryLeft: 0 };
        (area.questions || []).forEach(q => {
            const w = getQuestionWeight(q);
            const r = assessmentData.responses[q.id];
            a.total++;
            if (r) a.answered++;
            else if (w > 2) a.mandatoryLeft++;
            if (w <= 0) return;
            if (r === 'Yes') { a.possible += w; a.achieved += w; }
            else if (r === 'No') { a.possible += w; }
        });
        a.percentage = a.possible > 0 ? (a.achieved / a.possible) * 100 : null;
        areas[area.id] = a;
        total += a.total; answered += a.answered; mandatoryLeft += a.mandatoryLeft;
        possible += a.possible; achieved += a.achieved;
    });
    return { total, answered, mandatoryLeft, possible, achieved, percentage: possible > 0 ? (achieved / possible) * 100 : null, areas };
}

function updateProgress() {
    const s = computeScores();
    document.getElementById('answeredCount').textContent = s.answered;
    document.getElementById('totalCount').textContent = s.total;
    document.getElementById('answeredBar').style.width = (s.total ? (s.answered / s.total) * 100 : 0).toFixed(1) + '%';

    const left = document.getElementById('mandatoryLeft');
    left.textContent = s.mandatoryLeft
        ? s.mandatoryLeft + ' required item' + (s.mandatoryLeft === 1 ? '' : 's') + ' left · ' + (s.total - s.answered) + ' unanswered in total'
        : (s.answered === s.total ? 'All items answered' : 'All required items answered · ' + (s.total - s.answered) + ' optional left');

    const scoreEl = document.getElementById('overallScore');
    const levelEl = document.getElementById('overallLevel');
    if (s.percentage == null) {
        scoreEl.textContent = '—';
        scoreEl.className = 'v';
        levelEl.innerHTML = '<span class="cl-pill nodot">Not scored</span>';
    } else {
        const t = CL.tone(s.percentage);
        scoreEl.textContent = s.percentage.toFixed(1) + '%';
        scoreEl.className = 'v tone-' + t.key;
        levelEl.innerHTML = CL.levelPill(t.label);
    }

    const chips = [];
    assessmentData.thematicAreas.forEach((area, i) => {
        const a = s.areas[area.id];
        const answeredEl = document.getElementById('answered-' + area.id);
        if (answeredEl) answeredEl.textContent = a.answered + ' / ' + a.total + ' answered';
        const badge = document.getElementById('badge-' + area.id);
        if (badge) {
            badge.innerHTML = a.percentage == null
                ? '<span class="cl-pill nodot sm">Not scored</span>'
                : '<span class="cl-pill sm ' + CL.tone(a.percentage).key + '">' + a.percentage.toFixed(0) + '%</span>';
        }
        const done = a.total > 0 && a.answered === a.total;
        chips.push(`<button type="button" class="area-chip${done ? ' complete' : ''}" data-area="${area.id}" title="${CL.esc(area.name)}">` +
            (done ? '<i class="ti ti-circle-check"></i>' : '') +
            `${i + 1}. ${CL.esc(area.name.length > 28 ? area.name.slice(0, 27) + '…' : area.name)} <span class="n">${a.answered}/${a.total}</span></button>`);
    });
    document.getElementById('thematicProgress').innerHTML = chips.join('');

    const status = document.getElementById('actionStatus');
    status.innerHTML = s.mandatoryLeft
        ? '<i class="ti ti-alert-circle tone-warn"></i><span><b>' + s.mandatoryLeft + '</b> required item' + (s.mandatoryLeft === 1 ? '' : 's') + ' still to answer</span>'
        : '<i class="ti ti-circle-check tone-good"></i><span>Ready to submit' + (s.percentage != null ? ' · score <b>' + s.percentage.toFixed(1) + '%</b>' : '') + '</span>';
    return s;
}

// Scroll to the next unanswered item (or next required one when onlyMandatory)
function jumpToUnanswered(onlyMandatory) {
    for (const area of assessmentData.thematicAreas) {
        for (const q of area.questions || []) {
            if (assessmentData.responses[q.id]) continue;
            if (onlyMandatory && !isMandatory(q)) continue;
            const row = document.getElementById('qrow-' + q.id);
            if (row) {
                row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                const first = row.querySelector('input');
                if (first) first.focus({ preventScroll: true });
            }
            return true;
        }
    }
    CL.toast('Every item has an answer.', 'good');
    return false;
}

async function submitAssessment(event) {
    if (event) { event.preventDefault(); event.stopPropagation(); }
    if (isSubmittingAssessment) return; // guard against double submit

    logEvent('assessment', 'submit_start', {
        typeId: assessmentData.typeId,
        healthWorkerId: assessmentData.healthWorkerId,
        responseCount: Object.keys(assessmentData.responses).length
    });

    if (!assessmentData.thematicAreas.length) {
        CL.toast('Assessment questions are not loaded. Refresh the page and try again.', 'bad');
        logEvent('assessment', 'submit_failed', { reason: 'data_not_loaded' });
        return;
    }

    // All critical and important items (weight > 2) need a response
    let mandatoryUnanswered = 0;
    assessmentData.thematicAreas.forEach(area => (area.questions || []).forEach(q => {
        const missing = isMandatory(q) && !assessmentData.responses[q.id];
        const row = document.getElementById('qrow-' + q.id);
        if (row) row.classList.toggle('missing', missing);
        if (missing) mandatoryUnanswered++;
    }));
    if (mandatoryUnanswered > 0) {
        CL.toast(mandatoryUnanswered + ' required item' + (mandatoryUnanswered === 1 ? ' is' : 's are') + ' unanswered. They are highlighted in red.', 'warn');
        logEvent('assessment', 'submit_failed', { reason: 'mandatory_questions_unanswered', count: mandatoryUnanswered });
        jumpToUnanswered(true);
        return;
    }

    const healthWorkerId = parseInt(assessmentData.healthWorkerId, 10);
    if (!Number.isInteger(healthWorkerId) || healthWorkerId <= 0) {
        CL.toast('Health worker information is invalid. Go back and select the health worker again.', 'bad');
        return;
    }

    const submitBtn = document.getElementById('submitAssessment');
    isSubmittingAssessment = true;
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-busy', 'true');
    submitBtn.innerHTML = '<span class="cl-spinner" style="border-color:rgba(255,255,255,.4);border-top-color:#fff"></span>Submitting…';

    try {
        const result = await CL.api(`${API_BASE}/assessments`, {
            method: 'POST',
            body: {
                healthWorkerId: healthWorkerId,
                facilityId: parseInt(assessmentData.facilityId, 10),
                assessmentTypeId: parseInt(assessmentData.typeId, 10),
                assessorName: document.getElementById('assessorName').value,
                notes: document.getElementById('notes').value,
                responses: assessmentData.responses
            }
        });
        logEvent('assessment', 'submit_success', {
            assessmentId: result.id,
            percentage: result.percentage,
            performanceLevel: result.performanceLevel
        });
        showResult(result);
    } catch (error) {
        console.error('Error submitting assessment:', error.message);
        logEvent('assessment', 'submit_error', { error: error.message });
        CL.toast('Could not submit the assessment: ' + error.message, 'bad');
        isSubmittingAssessment = false;
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
        submitBtn.innerHTML = '<i class="ti ti-circle-check"></i>Submit assessment';
    }
}

function showResult(result) {
    const s = computeScores();
    const pct = Number(result.percentage) || 0;
    const t = CL.tone(pct);
    const level = result.performanceLevel || t.label;
    const hw = assessmentData.healthWorker || {};
    const counts = { Yes: 0, No: 0, NA: 0 };
    Object.values(assessmentData.responses).forEach(r => { if (counts[r] != null) counts[r]++; });

    const areaRows = assessmentData.thematicAreas.map(area => {
        const a = s.areas[area.id];
        const scored = a.percentage != null;
        return `<div class="cl-row area-result">
            <div style="font-weight:600">${CL.esc(area.name)}</div>
            <div>${scored ? CL.scoreBar(a.percentage) : '<span class="text-faint">All N/A</span>'}</div>
            <div class="num text-muted">${a.achieved}/${a.possible}</div>
            <div>${scored ? CL.pctPill(a.percentage, true) : '<span class="cl-pill nodot sm">Not scored</span>'}</div>
        </div>`;
    }).join('');

    const view = document.getElementById('resultView');
    view.innerHTML = `
        <section class="cl-card" style="padding:28px 32px">
            <div class="cl-row-flex"><span class="cl-pill good"><i class="ti ti-check"></i>Assessment submitted</span>
                ${result.deduplicated ? '<span class="cl-pill info nodot">Matched an assessment saved in the last minute — no duplicate was created</span>' : ''}</div>
            <div class="cl-hero-score">
                <div class="cl-stack">
                    <div class="cl-label" style="color:var(--cl-muted)">Overall proficiency · ${CL.esc(hw.fullName || '')}</div>
                    <div class="cl-row-flex" style="align-items:baseline;gap:16px">
                        <div class="big tone-${t.key}">${pct.toFixed(1)}%</div>
                        ${CL.levelPill(level)}
                    </div>
                    <div class="text-muted">${CL.fmtNum(result.achieved)} of ${CL.fmtNum(result.totalPossible)} points · ${counts.Yes} Yes · ${counts.No} No · ${counts.NA} N/A</div>
                    <div class="cl-bar lg"><span class="${t.key}" style="width:${Math.min(100, pct).toFixed(1)}%"></span></div>
                </div>
                <div class="side">
                    <div class="cl-label" style="color:var(--cl-muted)">Scoring bands</div>
                    <div class="cl-band"><span><span class="sw" style="background:var(--cl-good)"></span>Proficient</span><span class="rng">&gt; 90%</span></div>
                    <div class="cl-band"><span><span class="sw" style="background:var(--cl-warn-bar)"></span>Competent</span><span class="rng">70 – 90%</span></div>
                    <div class="cl-band"><span><span class="sw" style="background:var(--cl-bad)"></span>Not Acceptable</span><span class="rng">&lt; 70%</span></div>
                </div>
            </div>
        </section>
        <section class="cl-card flush">
            <div class="cl-card-head"><div><h2 class="cl-card-title">Score by thematic area</h2><p class="cl-card-sub">${CL.esc(assessmentData.typeName)} · ${CL.esc(assessmentData.facilityName || '')}</p></div></div>
            <div class="cl-rows-head area-result"><div>Thematic area</div><div>Score</div><div>Points</div><div>Level</div></div>
            ${areaRows}
        </section>
        <div class="cl-row-flex" style="justify-content:flex-end">
            <a class="cl-btn cl-btn-ghost" href="home.html"><i class="ti ti-plus"></i>New assessment</a>
            <a class="cl-btn cl-btn-primary" href="view-assessment.html?id=${encodeURIComponent(result.id)}"><i class="ti ti-file-text"></i>Open full report</a>
        </div>`;

    document.getElementById('formView').hidden = true;
    document.getElementById('pageSub').textContent = 'Submitted ' + CL.fmtDateTime(new Date()) + '.';
    document.getElementById('backBtn').hidden = true;
    view.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
}
