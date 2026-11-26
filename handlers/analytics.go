package handlers

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fpscore/database"

	"github.com/gofiber/fiber/v2"
)

// =============================================================================
// Analytics endpoints powering the Power BI–style dashboards.
//
//   GET /api/analytics/proficiency  — FP Proficiency Score Tool
//   GET /api/analytics/rhspars      — RH SPARS supervision visits
//
// Common query params: regionId, districtId, subcountyId, facilityId,
// from, to (YYYY-MM-DD). Proficiency adds typeId; RH SPARS adds supervisionType.
//
// Every query is restricted to the caller's admin areas (non-admins with no
// areas get an empty payload), matching the scoping used by the list endpoints.
// =============================================================================

// filterSet accumulates SQL conditions with positional ($n) args.
type filterSet struct {
	conds []string
	args  []interface{}
}

// add appends a condition; each "?" is replaced by the next positional arg.
func (f *filterSet) add(cond string, vals ...interface{}) {
	for _, v := range vals {
		f.args = append(f.args, v)
		cond = strings.Replace(cond, "?", fmt.Sprintf("$%d", len(f.args)), 1)
	}
	f.conds = append(f.conds, cond)
}

func (f *filterSet) inList(ids []int) string {
	ph := make([]string, len(ids))
	for i, id := range ids {
		f.args = append(f.args, id)
		ph[i] = fmt.Sprintf("$%d", len(f.args))
	}
	return strings.Join(ph, ",")
}

func (f *filterSet) where() string {
	if len(f.conds) == 0 {
		return "TRUE"
	}
	return strings.Join(f.conds, " AND ")
}

// getUserScopeAreas is like GetUserAdminAreas but keeps only the most specific
// level of each user_admin_areas row. Rows also store their parents (a district
// row carries region_id), so using every column would widen a district user to
// their whole region. GetUserAdminAreas keeps the parents because the location
// dropdown endpoints rely on them.
func getUserScopeAreas(userID int) (regionIDs, districtIDs, subcountyIDs, facilityIDs []int, err error) {
	rows, err := database.DB.Query(`SELECT region_id, district_id, subcounty_id, facility_id FROM user_admin_areas WHERE user_id = $1`, userID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r, d, s, f sql.NullInt64
		if err := rows.Scan(&r, &d, &s, &f); err != nil {
			return nil, nil, nil, nil, err
		}
		switch {
		case f.Valid:
			facilityIDs = append(facilityIDs, int(f.Int64))
		case s.Valid:
			subcountyIDs = append(subcountyIDs, int(s.Int64))
		case d.Valid:
			districtIDs = append(districtIDs, int(d.Int64))
		case r.Valid:
			regionIDs = append(regionIDs, int(r.Int64))
		}
	}
	return regionIDs, districtIDs, subcountyIDs, facilityIDs, rows.Err()
}

// applyAreaScope restricts to the user's admin areas. Returns false when the
// user is a non-admin with no assigned areas (they must see nothing).
func applyAreaScope(f *filterSet, userID int) (bool, error) {
	if IsAdmin(userID) {
		return true, nil
	}
	regionIDs, districtIDs, subcountyIDs, facilityIDs, err := getUserScopeAreas(userID)
	if err != nil {
		return false, err
	}
	if len(regionIDs)+len(districtIDs)+len(subcountyIDs)+len(facilityIDs) == 0 {
		return false, nil
	}
	ors := []string{}
	if len(regionIDs) > 0 {
		ors = append(ors, "r.id IN ("+f.inList(regionIDs)+")")
	}
	if len(districtIDs) > 0 {
		ors = append(ors, "d.id IN ("+f.inList(districtIDs)+")")
	}
	if len(subcountyIDs) > 0 {
		ors = append(ors, "s.id IN ("+f.inList(subcountyIDs)+")")
	}
	if len(facilityIDs) > 0 {
		ors = append(ors, "f.id IN ("+f.inList(facilityIDs)+")")
	}
	f.conds = append(f.conds, "("+strings.Join(ors, " OR ")+")")
	return true, nil
}

// facilityInScope reports whether a facility lies inside the user's admin areas
// (always true for admins). Used to guard single-record endpoints.
func facilityInScope(userID, facilityID int) (bool, error) {
	f := &filterSet{}
	ok, err := applyAreaScope(f, userID)
	if err != nil || !ok {
		return false, err
	}
	f.add("f.id = ?", facilityID)
	var n int
	err = database.DB.QueryRow(`SELECT COUNT(*) FROM facilities f
		JOIN subcounties s ON s.id = f.subcounty_id
		JOIN districts d ON d.id = s.district_id
		JOIN regions r ON r.id = d.region_id
		WHERE `+f.where(), f.args...).Scan(&n)
	return n > 0, err
}

// applyGeoFilters adds the optional region/district/subcounty/facility filters.
func applyGeoFilters(c *fiber.Ctx, f *filterSet) {
	for _, p := range []struct{ q, col string }{
		{"regionId", "r.id"}, {"districtId", "d.id"}, {"subcountyId", "s.id"}, {"facilityId", "f.id"},
	} {
		if v, err := strconv.Atoi(c.Query(p.q)); err == nil && v > 0 {
			f.add(p.col+" = ?", v)
		}
	}
}

func applyDateFilters(c *fiber.Ctx, f *filterSet, col string) {
	if v := c.Query("from"); v != "" {
		if _, err := time.Parse("2006-01-02", v); err == nil {
			f.add(col+" >= ?::date", v)
		}
	}
	if v := c.Query("to"); v != "" {
		if _, err := time.Parse("2006-01-02", v); err == nil {
			f.add(col+" < (?::date + INTERVAL '1 day')", v)
		}
	}
}

// queryMaps runs a query and returns rows as JSON-friendly maps keyed by column name.
func queryMaps(query string, args ...interface{}) ([]map[string]interface{}, error) {
	rows, err := database.DB.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]interface{}, 0)
	for rows.Next() {
		vals := make([]interface{}, len(cols))
		ptrs := make([]interface{}, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := make(map[string]interface{}, len(cols))
		for i, col := range cols {
			switch v := vals[i].(type) {
			case []byte:
				s := string(v)
				var js interface{}
				if fv, err := strconv.ParseFloat(s, 64); err == nil {
					m[col] = fv
				} else if (strings.HasPrefix(s, "{") || strings.HasPrefix(s, "[")) && json.Unmarshal(v, &js) == nil {
					m[col] = js
				} else {
					m[col] = s
				}
			case time.Time:
				m[col] = v.Format("2006-01-02")
			default:
				m[col] = v
			}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// analyticsRunner executes named queries sharing one CTE + args and collects results.
type analyticsRunner struct {
	cte  string
	args []interface{}
	out  fiber.Map
	err  error
}

func (a *analyticsRunner) run(key, body string) {
	if a.err != nil {
		return
	}
	rows, err := queryMaps(a.cte+" "+body, a.args...)
	if err != nil {
		a.err = fmt.Errorf("analytics %s: %w", key, err)
		return
	}
	a.out[key] = rows
}

func (a *analyticsRunner) one(key, body string) {
	if a.err != nil {
		return
	}
	rows, err := queryMaps(a.cte+" "+body, a.args...)
	if err != nil {
		a.err = fmt.Errorf("analytics %s: %w", key, err)
		return
	}
	if len(rows) > 0 {
		a.out[key] = rows[0]
	} else {
		a.out[key] = fiber.Map{}
	}
}

// pickGranularity returns "week" for short spans and "month" otherwise.
func pickGranularity(cte string, args []interface{}, dateCol string) string {
	var days sql.NullFloat64
	q := cte + " SELECT EXTRACT(EPOCH FROM (MAX(" + dateCol + ") - MIN(" + dateCol + ")))/86400 FROM base"
	if err := database.DB.QueryRow(q, args...).Scan(&days); err != nil || !days.Valid {
		return "month"
	}
	if days.Float64 <= 120 {
		return "week"
	}
	return "month"
}

const levelCase = `CASE WHEN pct > 90 THEN 'Proficient' WHEN pct >= 70 THEN 'Competent' ELSE 'Not Acceptable' END`

const levelCounts = `
	COUNT(*) FILTER (WHERE pct > 90) AS proficient,
	COUNT(*) FILTER (WHERE pct >= 70 AND pct <= 90) AS competent,
	COUNT(*) FILTER (WHERE pct < 70) AS not_acceptable`

// RH SPARS bands: Below Acceptable <= 50, Average 51-79, Good >= 80 (see RHSParsLevelFromPercentage).
const rhLevelCase = `CASE WHEN pct >= 80 THEN 'Good' WHEN pct > 50 THEN 'Average' ELSE 'Below Acceptable' END`

const rhLevelCounts = `
	COUNT(*) FILTER (WHERE pct >= 80) AS good,
	COUNT(*) FILTER (WHERE pct > 50 AND pct < 80) AS average,
	COUNT(*) FILTER (WHERE pct <= 50) AS below_acceptable`

// -----------------------------------------------------------------------------
// FP Proficiency
// -----------------------------------------------------------------------------

func GetProficiencyAnalytics(c *fiber.Ctx) error {
	userID := c.Locals("userID").(int)

	f := &filterSet{}
	ok, err := applyAreaScope(f, userID)
	if err != nil {
		return err
	}
	if !ok {
		return c.JSON(fiber.Map{"scoped": true, "empty": true})
	}

	// Options for the filter bar come from the scoped data, before other filters.
	optScope := &filterSet{conds: append([]string{}, f.conds...), args: append([]interface{}{}, f.args...)}

	applyGeoFilters(c, f)
	applyDateFilters(c, f, "a.created_at")
	if v, err := strconv.Atoi(c.Query("typeId")); err == nil && v > 0 {
		f.add("a.assessment_type_id = ?", v)
	}

	cte := `WITH base AS (
		SELECT a.id, a.health_worker_id, hw.full_name AS worker_name,
		       a.assessment_type_id AS type_id, at.name AS type_name,
		       COALESCE(NULLIF(TRIM(a.assessor_name), ''), 'Not recorded') AS assessor,
		       a.percentage_score::float8 AS pct, a.created_at,
		       f.id AS facility_id, f.name AS facility_name,
		       s.id AS subcounty_id, s.name AS subcounty_name,
		       d.id AS district_id, d.name AS district_name,
		       r.id AS region_id, r.name AS region_name
		FROM assessments a
		JOIN assessment_types at ON at.id = a.assessment_type_id
		JOIN health_workers hw ON hw.id = a.health_worker_id
		JOIN facilities f ON f.id = a.facility_id
		JOIN subcounties s ON s.id = f.subcounty_id
		JOIN districts d ON d.id = s.district_id
		JOIN regions r ON r.id = d.region_id
		WHERE ` + f.where() + `)`

	gran := pickGranularity(cte, f.args, "created_at")
	ar := &analyticsRunner{cte: cte, args: f.args, out: fiber.Map{"granularity": gran}}

	ar.one("kpis", `SELECT COUNT(*) AS assessments,
		COUNT(DISTINCT health_worker_id) AS workers,
		COUNT(DISTINCT facility_id) AS facilities,
		COUNT(DISTINCT district_id) AS districts,
		COUNT(DISTINCT assessor) AS assessors,
		COALESCE(AVG(pct), 0) AS avg_score,
		COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY pct), 0) AS median_score,
		COALESCE(STDDEV_POP(pct), 0) AS stddev,
		MIN(created_at)::date AS first_date, MAX(created_at)::date AS last_date,
		`+levelCounts+` FROM base`)

	// Workers whose most recent assessment is below 70%
	ar.one("risk", `SELECT COUNT(*) AS at_risk_workers FROM (
		SELECT DISTINCT ON (health_worker_id) health_worker_id, pct FROM base
		ORDER BY health_worker_id, created_at DESC) l WHERE pct < 70`)

	ar.run("trend", `SELECT date_trunc('`+gran+`', created_at)::date AS period,
		COUNT(*) AS n, AVG(pct) AS avg, `+levelCounts+`
		FROM base GROUP BY 1 ORDER BY 1`)

	ar.run("byType", `SELECT type_id, type_name, COUNT(*) AS n, AVG(pct) AS avg,
		MIN(pct) AS min, MAX(pct) AS max, `+levelCounts+`
		FROM base GROUP BY 1,2 ORDER BY avg DESC`)

	ar.run("byRegion", `SELECT region_id, region_name, COUNT(*) AS n, AVG(pct) AS avg,
		COUNT(DISTINCT health_worker_id) AS workers, COUNT(DISTINCT facility_id) AS facilities, `+levelCounts+`
		FROM base GROUP BY 1,2 ORDER BY avg DESC`)

	ar.run("byDistrict", `SELECT district_id, district_name, region_name, COUNT(*) AS n, AVG(pct) AS avg,
		COUNT(DISTINCT health_worker_id) AS workers, COUNT(DISTINCT facility_id) AS facilities, `+levelCounts+`
		FROM base GROUP BY 1,2,3 ORDER BY avg DESC`)

	ar.run("byFacility", `SELECT facility_id, facility_name, district_name, region_name,
		COUNT(*) AS n, COUNT(DISTINCT health_worker_id) AS workers, AVG(pct) AS avg,
		MAX(created_at)::date AS last_date, `+levelCounts+`
		FROM base GROUP BY 1,2,3,4 ORDER BY avg DESC LIMIT 300`)

	ar.run("distribution", `SELECT LEAST(FLOOR(pct/10), 9)::int AS bucket, COUNT(*) AS n
		FROM base GROUP BY 1 ORDER BY 1`)

	ar.run("heatmap", `SELECT b.type_id, b.type_name, ta.id AS area_id, ta.name AS area_name,
		ta.display_order, AVG(tas.percentage_score)::float8 AS avg, COUNT(*) AS n
		FROM base b
		JOIN thematic_area_scores tas ON tas.assessment_id = b.id
		JOIN thematic_areas ta ON ta.id = tas.thematic_area_id
		WHERE tas.possible_score > 0
		GROUP BY 1,2,3,4,5 ORDER BY b.type_name, ta.display_order`)

	ar.run("gaps", `SELECT q.id, q.question_text, q.score_weight AS weight, ta.name AS area_name, b.type_name,
		COUNT(*) FILTER (WHERE ar.response = 'Yes') AS yes,
		COUNT(*) FILTER (WHERE ar.response = 'No') AS no,
		COUNT(*) FILTER (WHERE ar.response = 'NA') AS na,
		(COUNT(*) FILTER (WHERE ar.response = 'No'))::float8
		  / NULLIF(COUNT(*) FILTER (WHERE ar.response IN ('Yes','No')), 0) * 100 AS miss_rate
		FROM base b
		JOIN assessment_responses ar ON ar.assessment_id = b.id
		JOIN questions q ON q.id = ar.question_id
		JOIN thematic_areas ta ON ta.id = q.thematic_area_id
		GROUP BY 1,2,3,4,5
		HAVING COUNT(*) FILTER (WHERE ar.response IN ('Yes','No')) >= 2
		   AND COUNT(*) FILTER (WHERE ar.response = 'No') > 0
		ORDER BY (q.score_weight >= 10) DESC, miss_rate DESC, no DESC LIMIT 25`)

	ar.run("byWeight", `SELECT q.score_weight AS weight,
		COUNT(*) FILTER (WHERE ar.response = 'Yes') AS yes,
		COUNT(*) FILTER (WHERE ar.response = 'No') AS no,
		COUNT(*) FILTER (WHERE ar.response = 'NA') AS na
		FROM base b JOIN assessment_responses ar ON ar.assessment_id = b.id
		JOIN questions q ON q.id = ar.question_id
		GROUP BY 1 ORDER BY 1 DESC`)

	ar.run("assessors", `SELECT assessor, COUNT(*) AS n, AVG(pct) AS avg,
		COALESCE(STDDEV_POP(pct), 0) AS sd, COUNT(DISTINCT health_worker_id) AS workers,
		COUNT(DISTINCT facility_id) AS facilities, `+levelCounts+`
		FROM base GROUP BY 1 ORDER BY n DESC LIMIT 40`)

	// Re-assessment: first vs latest score per worker + type with >= 2 assessments
	ar.run("improvement", `SELECT worker_name, health_worker_id, type_name, facility_name, district_name, n,
		first_pct, last_pct, last_pct - first_pct AS delta, first_date, last_date FROM (
		  SELECT health_worker_id, worker_name, type_id, type_name, facility_name, district_name,
		    COUNT(*) OVER w AS n,
		    FIRST_VALUE(pct) OVER w AS first_pct, LAST_VALUE(pct) OVER w AS last_pct,
		    FIRST_VALUE(created_at::date) OVER w AS first_date, LAST_VALUE(created_at::date) OVER w AS last_date,
		    ROW_NUMBER() OVER (PARTITION BY health_worker_id, type_id ORDER BY created_at DESC) AS rn
		  FROM base
		  WINDOW w AS (PARTITION BY health_worker_id, type_id ORDER BY created_at
		               ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
		) x WHERE rn = 1 AND n >= 2 ORDER BY delta DESC LIMIT 200`)

	ar.run("calendar", `SELECT created_at::date AS day, COUNT(*) AS n, AVG(pct) AS avg
		FROM base WHERE created_at >= (SELECT MAX(created_at) FROM base) - INTERVAL '365 days'
		GROUP BY 1 ORDER BY 1`)

	ar.run("workers", `SELECT health_worker_id, worker_name, facility_name, district_name,
		COUNT(*) AS n, AVG(pct) AS avg, MAX(created_at)::date AS last_date,
		(ARRAY_AGG(pct ORDER BY created_at DESC))[1] AS latest
		FROM base GROUP BY 1,2,3,4 ORDER BY latest ASC, avg ASC LIMIT 300`)

	ar.run("recent", `SELECT id, worker_name, health_worker_id, type_name, facility_name, district_name,
		assessor, pct, `+levelCase+` AS level, created_at::date AS date
		FROM base ORDER BY created_at DESC LIMIT 15`)

	if ar.err != nil {
		return ar.err
	}

	// Filter options (scoped to the user's areas, independent of current filters)
	optCTE := `SELECT DISTINCT r.id AS region_id, r.name AS region_name, d.id AS district_id, d.name AS district_name,
		f.id AS facility_id, f.name AS facility_name
		FROM assessments a
		JOIN facilities f ON f.id = a.facility_id
		JOIN subcounties s ON s.id = f.subcounty_id
		JOIN districts d ON d.id = s.district_id
		JOIN regions r ON r.id = d.region_id
		WHERE ` + optScope.where() + ` ORDER BY r.name, d.name, f.name`
	geo, err := queryMaps(optCTE, optScope.args...)
	if err != nil {
		return err
	}
	types, err := queryMaps(`SELECT id, name FROM assessment_types ORDER BY name`)
	if err != nil {
		return err
	}
	ar.out["options"] = fiber.Map{"geo": geo, "types": types}
	return c.JSON(ar.out)
}

// -----------------------------------------------------------------------------
// RH SPARS
// -----------------------------------------------------------------------------

func GetRHSParsAnalytics(c *fiber.Ctx) error {
	userID := c.Locals("userID").(int)

	f := &filterSet{}
	ok, err := applyAreaScope(f, userID)
	if err != nil {
		return err
	}
	if !ok {
		return c.JSON(fiber.Map{"scoped": true, "empty": true})
	}
	optScope := &filterSet{conds: append([]string{}, f.conds...), args: append([]interface{}{}, f.args...)}

	applyGeoFilters(c, f)
	applyDateFilters(c, f, "COALESCE(a.supervision_date, a.created_at::date)")
	if v := strings.ToLower(strings.TrimSpace(c.Query("supervisionType"))); v == "self" || v == "external" {
		f.add("a.supervision_type = ?", v)
	}

	// Grand % = mean of the domain scores present on the visit (mirrors meanPresent in rhspars.go).
	cte := `WITH base AS (
		SELECT a.id, a.facility_id, f.name AS facility_name,
		       s.id AS subcounty_id, s.name AS subcounty_name,
		       d.id AS district_id, d.name AS district_name,
		       r.id AS region_id, r.name AS region_name,
		       COALESCE(NULLIF(a.supervision_type, ''), 'unspecified') AS sup_type,
		       COALESCE(a.supervision_date, a.created_at::date) AS vdate,
		       a.next_supervision_date,
		       COALESCE(NULLIF(TRIM(a.facility_ownership), ''), 'Not recorded') AS ownership,
		       COALESCE(NULLIF(TRIM(a.facility_type_detail), ''), 'Not recorded') AS ftype,
		       COALESCE(NULLIF(TRIM(a.completed_by_name), ''), 'Not recorded') AS completed_by,
		       COALESCE((SELECT AVG(ds.percentage_score) FROM rhspars_domain_scores ds WHERE ds.assessment_id = a.id),
		                a.grand_percentage)::float8 AS pct,
		       a.created_at
		FROM rhspars_assessments a
		JOIN facilities f ON f.id = a.facility_id
		JOIN subcounties s ON s.id = f.subcounty_id
		JOIN districts d ON d.id = s.district_id
		JOIN regions r ON r.id = d.region_id
		WHERE ` + f.where() + `)`

	gran := pickGranularity(cte, f.args, "vdate::timestamp")
	ar := &analyticsRunner{cte: cte, args: f.args, out: fiber.Map{"granularity": gran}}

	ar.one("kpis", `SELECT COUNT(*) AS visits,
		COUNT(DISTINCT facility_id) AS facilities,
		COUNT(DISTINCT district_id) AS districts,
		COALESCE(AVG(pct), 0) AS avg_score,
		COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY pct), 0) AS median_score,
		COUNT(*) FILTER (WHERE sup_type = 'self') AS self_visits,
		COUNT(*) FILTER (WHERE sup_type = 'external') AS external_visits,
		MIN(vdate) AS first_date, MAX(vdate) AS last_date,
		(SELECT COUNT(*) FROM rhspars_action_plan_items ap JOIN base b2 ON b2.id = ap.assessment_id) AS action_items,
		`+rhLevelCounts+` FROM base`)

	ar.one("followup", `SELECT
		COUNT(*) FILTER (WHERE next_supervision_date < CURRENT_DATE) AS overdue,
		COUNT(*) FILTER (WHERE next_supervision_date >= CURRENT_DATE AND next_supervision_date < CURRENT_DATE + 30) AS due_30,
		COUNT(*) FILTER (WHERE next_supervision_date IS NULL) AS unscheduled
		FROM (SELECT DISTINCT ON (facility_id) facility_id, next_supervision_date FROM base
		      ORDER BY facility_id, vdate DESC, created_at DESC) l`)

	ar.run("domains", `SELECT dom.id, dom.code, dom.name, dom.display_order,
		AVG(ds.percentage_score)::float8 AS avg, MIN(ds.percentage_score)::float8 AS min,
		MAX(ds.percentage_score)::float8 AS max, COUNT(*) AS n,
		COUNT(*) FILTER (WHERE ds.percentage_score <= 50) AS below
		FROM base b JOIN rhspars_domain_scores ds ON ds.assessment_id = b.id
		JOIN rhspars_domains dom ON dom.id = ds.domain_id
		GROUP BY 1,2,3,4 ORDER BY dom.display_order`)

	ar.run("trend", `SELECT date_trunc('`+gran+`', vdate)::date AS period, COUNT(*) AS n, AVG(pct) AS avg, `+rhLevelCounts+`
		FROM base GROUP BY 1 ORDER BY 1`)

	ar.run("domainTrend", `SELECT date_trunc('`+gran+`', b.vdate)::date AS period, dom.code,
		AVG(ds.percentage_score)::float8 AS avg
		FROM base b JOIN rhspars_domain_scores ds ON ds.assessment_id = b.id
		JOIN rhspars_domains dom ON dom.id = ds.domain_id
		GROUP BY 1,2 ORDER BY 1`)

	ar.run("byRegion", `SELECT region_id, region_name, COUNT(*) AS n, COUNT(DISTINCT facility_id) AS facilities,
		AVG(pct) AS avg, `+rhLevelCounts+` FROM base GROUP BY 1,2 ORDER BY avg DESC`)

	ar.run("byDistrict", `SELECT district_id, district_name, region_name, COUNT(*) AS n,
		COUNT(DISTINCT facility_id) AS facilities, AVG(pct) AS avg, `+rhLevelCounts+`
		FROM base GROUP BY 1,2,3 ORDER BY avg DESC`)

	// Latest visit per facility with its domain profile and change vs the previous visit
	ar.run("facilities", `SELECT l.id, l.facility_id, l.facility_name, l.district_name, l.region_name,
		l.vdate, l.pct, l.sup_type, l.next_supervision_date, l.visits, l.prev_pct,
		(SELECT json_object_agg(dom.code, ROUND(ds.percentage_score::numeric, 1))
		   FROM rhspars_domain_scores ds JOIN rhspars_domains dom ON dom.id = ds.domain_id
		  WHERE ds.assessment_id = l.id) AS domains
		FROM (
		  SELECT b.*, COUNT(*) OVER (PARTITION BY facility_id) AS visits,
		         LEAD(pct) OVER (PARTITION BY facility_id ORDER BY vdate DESC, created_at DESC) AS prev_pct,
		         ROW_NUMBER() OVER (PARTITION BY facility_id ORDER BY vdate DESC, created_at DESC) AS rn
		  FROM base b
		) l WHERE rn = 1 ORDER BY l.pct ASC LIMIT 300`)

	ar.run("areas", `SELECT ta.id, ta.name, dom.code AS domain_code, dom.name AS domain_name, ta.display_order,
		AVG(ss.percentage_score)::float8 AS avg, COUNT(*) AS n
		FROM base b JOIN rhspars_section_scores ss ON ss.assessment_id = b.id
		JOIN rhspars_thematic_areas ta ON ta.id = ss.thematic_area_id
		JOIN rhspars_domains dom ON dom.id = ta.domain_id
		WHERE ss.possible_score > 0
		GROUP BY 1,2,3,4,5,dom.display_order ORDER BY dom.display_order, ta.display_order`)

	ar.run("gaps", `SELECT q.id, q.question_text, ta.name AS area_name, dom.name AS domain_name, dom.code AS domain_code,
		COUNT(*) FILTER (WHERE r.response = 'Yes') AS yes,
		COUNT(*) FILTER (WHERE r.response = 'No') AS no,
		COUNT(*) FILTER (WHERE r.response = 'NA') AS na,
		(COUNT(*) FILTER (WHERE r.response = 'No'))::float8
		  / NULLIF(COUNT(*) FILTER (WHERE r.response IN ('Yes','No')), 0) * 100 AS miss_rate
		FROM base b JOIN rhspars_responses r ON r.assessment_id = b.id
		JOIN rhspars_questions q ON q.id = r.question_id
		JOIN rhspars_thematic_areas ta ON ta.id = q.thematic_area_id
		JOIN rhspars_domains dom ON dom.id = ta.domain_id
		GROUP BY 1,2,3,4,5
		HAVING COUNT(*) FILTER (WHERE r.response = 'No') > 0
		ORDER BY miss_rate DESC, no DESC LIMIT 25`)

	ar.run("bySupervisionType", `SELECT b.sup_type, dom.code, dom.name, AVG(ds.percentage_score)::float8 AS avg, COUNT(*) AS n
		FROM base b JOIN rhspars_domain_scores ds ON ds.assessment_id = b.id
		JOIN rhspars_domains dom ON dom.id = ds.domain_id
		GROUP BY 1,2,3,dom.display_order ORDER BY dom.display_order`)

	ar.run("byOwnership", `SELECT ownership, COUNT(*) AS n, COUNT(DISTINCT facility_id) AS facilities, AVG(pct) AS avg
		FROM base GROUP BY 1 ORDER BY n DESC`)

	ar.run("distribution", `SELECT LEAST(FLOOR(pct/10), 9)::int AS bucket, COUNT(*) AS n FROM base GROUP BY 1 ORDER BY 1`)

	ar.run("actionsByDomain", `SELECT COALESCE(dom.name, 'General') AS domain_name, COALESCE(dom.code, 'general') AS code, COUNT(*) AS n
		FROM base b JOIN rhspars_action_plan_items ap ON ap.assessment_id = b.id
		LEFT JOIN rhspars_domains dom ON dom.id = ap.domain_id
		GROUP BY 1,2 ORDER BY n DESC`)

	ar.run("actions", `SELECT b.id AS assessment_id, b.facility_name, b.district_name, b.vdate,
		COALESCE(dom.name, 'General') AS domain_name, ap.gap_identified, ap.action_recommendation,
		ap.responsible_person, ap.time_frame, ap.means_of_verification
		FROM base b JOIN rhspars_action_plan_items ap ON ap.assessment_id = b.id
		LEFT JOIN rhspars_domains dom ON dom.id = ap.domain_id
		ORDER BY b.vdate DESC, ap.display_order LIMIT 100`)

	ar.run("overdue", `SELECT facility_id, facility_name, district_name, id AS assessment_id, vdate AS last_visit,
		next_supervision_date AS due, pct, (CURRENT_DATE - next_supervision_date) AS days_overdue
		FROM (SELECT DISTINCT ON (facility_id) * FROM base ORDER BY facility_id, vdate DESC, created_at DESC) l
		WHERE next_supervision_date IS NOT NULL AND next_supervision_date < CURRENT_DATE + 30
		ORDER BY next_supervision_date ASC LIMIT 100`)

	ar.run("recent", `SELECT id, facility_name, district_name, sup_type, vdate, pct, `+rhLevelCase+` AS level, completed_by
		FROM base ORDER BY vdate DESC, created_at DESC LIMIT 15`)

	if ar.err != nil {
		return ar.err
	}

	geo, err := queryMaps(`SELECT DISTINCT r.id AS region_id, r.name AS region_name, d.id AS district_id, d.name AS district_name,
		f.id AS facility_id, f.name AS facility_name
		FROM rhspars_assessments a
		JOIN facilities f ON f.id = a.facility_id
		JOIN subcounties s ON s.id = f.subcounty_id
		JOIN districts d ON d.id = s.district_id
		JOIN regions r ON r.id = d.region_id
		WHERE `+optScope.where()+` ORDER BY r.name, d.name, f.name`, optScope.args...)
	if err != nil {
		return err
	}
	domains, err := queryMaps(`SELECT id, code, name FROM rhspars_domains ORDER BY display_order`)
	if err != nil {
		return err
	}
	ar.out["options"] = fiber.Map{"geo": geo, "domains": domains}
	return c.JSON(ar.out)
}
