// Single assessment report (view-assessment.html)

const API_BASE = '/api';

let report = { assessment: null, responses: [], areas: [] };

// sql.NullString arrives as {String, Valid}; plain strings pass through
function strVal(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    return value.Valid === false ? '' : (value.String || '');
}

function answerPill(response) {
    if (response === 'Yes') return '<span class="ans yes">Yes</span>';
    if (response === 'No') return '<span class="ans no">No</span>';
    return '<span class="ans na">N/A</span>';
}

function weightTag(weight) {
    if (weight >= 10) return '<span class="cl-tag crit">Critical · ' + weight + ' pts</span>';
    if (weight >= 5) return '<span class="cl-tag imp">Important · ' + weight + ' pts</span>';
    return '<span class="cl-tag">' + weight + ' pts</span>';
}

function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

document.addEventListener('DOMContentLoaded', function () {
    const assessmentId = new URLSearchParams(window.location.search).get('id');
    if (!assessmentId) {
        showError('No assessment selected', 'Open an assessment from the assessment history or a health worker’s performance page.');
        return;
    }
    setText('crumbId', 'Assessment #' + assessmentId);
    if (document.referrer && document.referrer.includes('health-worker-performance.html')) {
        document.getElementById('backLink').href = document.referrer;
    }
    document.getElementById('printBtn').addEventListener('click', () => window.print());
    document.getElementById('exportCsv').addEventListener('click', () => exportCsv(assessmentId));
    loadAssessment(assessmentId);
});

function showError(title, message) {
    const box = document.getElementById('loadError');
    box.innerHTML = '<section class="cl-card">' + CL.empty(title, message, 'ti-alert-octagon') +
        '<div class="text-center"><a class="cl-btn cl-btn-primary" href="home.html#history"><i class="ti ti-arrow-left"></i>Back to assessments</a></div></section>';
    box.hidden = false;
    document.querySelectorAll('.cl-page > section, .cl-page > .cl-grid').forEach(el => { el.hidden = true; });
    setText('healthWorkerName', 'Assessment unavailable');
}

async function loadAssessment(assessmentId) {
    let data;
    try {
        data = await CL.api(`${API_BASE}/assessments/${assessmentId}`);
        if (!data || !data.assessment) throw new Error('Invalid response format from server');
    } catch (error) {
        console.error('Error loading assessment:', error.message);
        showError('Could not load this assessment', error.message);
        return;
    }

    const a = data.assessment;
    report.assessment = a;

    // Deduplicate responses by question id
    const seenQ = new Set();
    report.responses = (data.responses || []).filter(r => {
        const qid = r.questionId || r.question_id;
        if (qid && seenQ.has(qid)) return false;
        if (qid) seenQ.add(qid);
        return true;
    });

    // Deduplicate area scores by id and attach their responses
    const seenA = new Set();
    report.areas = (data.thematicScores || []).filter(s => {
        if (seenA.has(s.id)) return false;
        seenA.add(s.id);
        return true;
    }).map(s => Object.assign({}, s, { responses: report.responses.filter(r => r.thematicAreaId === s.id) }));

    renderHeader(a);
    renderCounts();
    renderAreas();
    renderMisses();
    renderPrintList();
    document.getElementById('exportCsv').disabled = false;
}

function renderHeader(a) {
    const pct = Number(a.Percentage) || 0;
    const t = CL.tone(pct);
    const name = a.HealthWorkerName || 'Health worker';
    setText('healthWorkerName', name);
    setText('hwName', name);
    setText('facilityName', a.FacilityName || '—');
    setText('assessmentType', a.AssessmentType || '—');
    setText('assessmentDate', CL.fmtDateTime(a.CreatedAt));
    setText('assessorName', strVal(a.AssessorName) || '—');
    setText('clientName', strVal(a.ClientName) || '—');
    setText('notes', strVal(a.Notes) || 'None');
    document.title = name + ' · ' + (a.AssessmentType || 'Assessment') + ' · Proficiency Score Tool';

    const big = document.getElementById('percentageScore');
    big.textContent = pct.toFixed(1) + '%';
    big.className = 'big tone-' + t.key;
    document.getElementById('performanceLevel').innerHTML = CL.levelPill(a.PerformanceLevel || t.label);
    setText('achievedScore', CL.fmtNum(a.Achieved || 0));
    setText('totalPossibleScore', CL.fmtNum(a.TotalPossible || 0));
    setText('areaCount', report.areas.length);
    const bar = document.getElementById('overallBar');
    bar.className = t.key;
    bar.style.width = Math.min(100, pct).toFixed(1) + '%';
}

function renderCounts() {
    const c = { Yes: 0, No: 0, NA: 0 };
    report.responses.forEach(r => { c[r.response === 'Yes' || r.response === 'No' ? r.response : 'NA']++; });
    setText('countYes', c.Yes);
    setText('countNo', c.No);
    setText('countNa', c.NA);
    const critMiss = report.responses.filter(r => r.response === 'No' && Number(r.scoreWeight) >= 10).length;
    const note = document.getElementById('criticalNote');
    note.innerHTML = critMiss
        ? '<span class="tone-bad"><i class="ti ti-alert-square-rounded"></i> ' + critMiss + ' critical item' + (critMiss === 1 ? ' was' : 's were') + ' answered No.</span>'
        : (report.responses.length ? '<span class="tone-good"><i class="ti ti-circle-check"></i> No critical items were missed.</span>' : '');
}

function renderAreas() {
    const container = document.getElementById('thematicScoresContainer');
    if (!report.areas.length) {
        container.innerHTML = CL.empty('No thematic area scores', 'This assessment has no scored areas.', 'ti-chart-bar');
        return;
    }
    container.innerHTML = report.areas.map((s, i) => {
        const pct = Number(s.percentage) || 0;
        const scored = Number(s.possible) > 0;
        const no = s.responses.filter(r => r.response === 'No').length;
        return `<div class="cl-row clickable area-grid" data-idx="${i}" tabindex="0" role="button" aria-label="${CL.esc(s.name)} details">
            <div style="min-width:0"><div class="name">${CL.esc(s.name)}</div>
                <div class="tag">${s.responses.length} question${s.responses.length === 1 ? '' : 's'}${no ? ' · ' + no + ' answered No' : ''}</div></div>
            <div>${scored ? CL.scoreBar(pct) : '<span class="text-faint">All N/A</span>'}</div>
            <div class="num text-muted">${CL.fmtNum(s.achieved)}/${CL.fmtNum(s.possible)}</div>
            <div>${scored ? CL.pctPill(pct) : '<span class="cl-pill nodot">Not scored</span>'}</div>
            <i class="ti ti-chevron-right chev"></i>
        </div>`;
    }).join('');
    container.querySelectorAll('[data-idx]').forEach(row => {
        const open = () => openArea(report.areas[Number(row.dataset.idx)]);
        row.addEventListener('click', open);
        row.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
}

function questionRow(r, showArea) {
    const w = Number(r.scoreWeight) || 0;
    const earned = r.response === 'NA' ? 'Excluded' : (Number(r.pointsEarned) || 0) + ' / ' + w + ' earned';
    return `<div class="cl-q">
        <div style="min-width:0">
            <div class="cl-q-text${w >= 10 ? ' critical' : ''}">${CL.esc(r.questionText)}</div>
            <div class="cl-q-meta">${weightTag(w)}<span>${earned}</span>${showArea ? '<span>' + CL.esc(r.thematicAreaName || '') + '</span>' : ''}</div>
        </div>
        ${answerPill(r.response)}
    </div>`;
}

function openArea(area) {
    if (!area) return;
    const pct = Number(area.percentage) || 0;
    const scored = Number(area.possible) > 0;
    const t = CL.tone(pct);
    const filters = ['All', 'Yes', 'No', 'NA'];
    const drawer = CL.drawer({
        eyebrow: (report.assessment.AssessmentType || 'Thematic area'),
        title: area.name,
        head: `<div class="cl-row-flex" style="gap:16px">
                <div style="font-size:32px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums" class="${scored ? 'tone-' + t.key : 'text-faint'}">${scored ? pct.toFixed(1) + '%' : '—'}</div>
                <div class="text-muted">${CL.fmtNum(area.achieved)} / ${CL.fmtNum(area.possible)} points</div>
                ${scored ? CL.pctPill(pct) : '<span class="cl-pill nodot">Not scored</span>'}
            </div>
            <div class="cl-seg sm" role="tablist">${filters.map((f, i) => `<button type="button" data-filter="${f}" class="${i === 0 ? 'active' : ''}">${f === 'NA' ? 'N/A' : f} <span class="text-faint">${f === 'All' ? area.responses.length : area.responses.filter(r => (r.response === 'Yes' || r.response === 'No' ? r.response : 'NA') === f).length}</span></button>`).join('')}</div>`,
        body: '<div class="cl-section-label">All questions and responses</div><div data-list></div>'
    });
    const list = drawer.querySelector('[data-list]');
    const paint = (f) => {
        const rows = area.responses.filter(r => f === 'All' || (r.response === 'Yes' || r.response === 'No' ? r.response : 'NA') === f);
        list.innerHTML = rows.length ? rows.map(r => questionRow(r, false)).join('') : CL.empty('No questions', 'Nothing matches this filter.', 'ti-filter');
    };
    drawer.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
        drawer.querySelectorAll('[data-filter]').forEach(x => x.classList.toggle('active', x === b));
        paint(b.dataset.filter);
    }));
    paint('All');
    logEvent('assessment', 'view_thematic_area', { assessmentId: report.assessment.ID, thematicAreaId: area.id });
}

function renderMisses() {
    const misses = report.responses.filter(r => r.response === 'No')
        .sort((x, y) => (Number(y.scoreWeight) || 0) - (Number(x.scoreWeight) || 0));
    setText('noCount', misses.length + ' item' + (misses.length === 1 ? '' : 's'));
    document.getElementById('noResponses').innerHTML = misses.length
        ? misses.map(r => questionRow(r, true)).join('')
        : CL.empty('Nothing to improve', 'No questions were answered No.', 'ti-rosette-discount-check');
}

function renderPrintList() {
    document.getElementById('printResponses').innerHTML =
        '<h2 class="cl-card-title">All responses</h2>' +
        report.areas.map(a => '<div class="cl-section-label">' + CL.esc(a.name) + ' · ' + CL.fmtPct(a.percentage) + '</div>' +
            a.responses.map(r => questionRow(r, false)).join('')).join('');
}

function exportCsv(assessmentId) {
    const a = report.assessment || {};
    const rows = [
        ['Health worker', a.HealthWorkerName || ''],
        ['Facility', a.FacilityName || ''],
        ['Assessment type', a.AssessmentType || ''],
        ['Date', a.CreatedAt || ''],
        ['Assessor', strVal(a.AssessorName)],
        ['Score (%)', (Number(a.Percentage) || 0).toFixed(1)],
        ['Performance level', a.PerformanceLevel || ''],
        [],
        ['Thematic area', 'Question', 'Weight', 'Response', 'Points earned']
    ];
    report.responses.forEach(r => rows.push([r.thematicAreaName, r.questionText, r.scoreWeight, r.response, r.pointsEarned]));
    CL.downloadCSV('assessment-' + assessmentId + '.csv', rows);
    logEvent('assessment', 'export_csv', { assessmentId: assessmentId });
}

function logEvent(category, action, data) {
    if (!window.EventLogger) return;
    window.EventLogger.log(category, action, Object.assign({}, data || {}, { timestamp: new Date().toISOString() }));
}
