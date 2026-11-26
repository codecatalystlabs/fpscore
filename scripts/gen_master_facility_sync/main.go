// gen_master_facility_sync turns the master facility list (xlsx) into a
// self-contained SQL script that synchronises the geography and facilities of a
// database with that list.
//
//	go run ./scripts/gen_master_facility_sync -in "MasterFacility.xlsx" -out sync-master-facilities.sql
//
// Required columns (header row): uid, name, subcounty, district, region.
package main

import (
	"archive/zip"
	"encoding/xml"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	_ "embed"
)

//go:embed template.sql
var template string

func main() {
	in := flag.String("in", "", "master facility list (.xlsx)")
	out := flag.String("out", "sync-master-facilities.sql", "SQL file to write")
	flag.Parse()
	if *in == "" {
		fmt.Fprintln(os.Stderr, "usage: gen_master_facility_sync -in MasterFacility.xlsx [-out sync-master-facilities.sql]")
		os.Exit(2)
	}
	if err := run(*in, *out); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func run(in, out string) error {
	rows, err := readFirstSheet(in)
	if err != nil {
		return err
	}
	if len(rows) < 2 {
		return fmt.Errorf("no data rows found")
	}
	idx := map[string]int{}
	for i, h := range rows[0] {
		idx[strings.ToLower(strings.TrimSpace(h))] = i
	}
	for _, c := range []string{"uid", "name", "subcounty", "district", "region"} {
		if _, ok := idx[c]; !ok {
			return fmt.Errorf("column %q not found in header %q", c, rows[0])
		}
	}
	get := func(r []string, c string) string {
		i := idx[c]
		if i < len(r) {
			return strings.TrimSpace(r[i])
		}
		return ""
	}

	type rec struct{ uid, name, sc, dist, region string }
	var recs []rec
	seen := map[string]int{}
	var problems []string
	for i, r := range rows[1:] {
		line := i + 2
		x := rec{get(r, "uid"), get(r, "name"), get(r, "subcounty"), get(r, "district"), get(r, "region")}
		if x.uid == "" && x.name == "" && x.sc == "" && x.dist == "" && x.region == "" {
			continue // empty row
		}
		switch {
		case x.uid == "" || x.name == "" || x.sc == "" || x.dist == "" || x.region == "":
			problems = append(problems, fmt.Sprintf("row %d has an empty uid/name/subcounty/district/region: %q", line, r))
		case utf8.RuneCountInString(x.name) > 255 || utf8.RuneCountInString(x.sc) > 255 || utf8.RuneCountInString(x.dist) > 255 || utf8.RuneCountInString(x.region) > 255:
			problems = append(problems, fmt.Sprintf("row %d has a value longer than 255 characters", line))
		case utf8.RuneCountInString(x.uid) > 20:
			problems = append(problems, fmt.Sprintf("row %d uid %q is longer than 20 characters", line, x.uid))
		}
		if p, ok := seen[x.uid]; ok {
			problems = append(problems, fmt.Sprintf("uid %q appears on rows %d and %d", x.uid, p, line))
		}
		seen[x.uid] = line
		recs = append(recs, x)
	}
	if len(problems) > 0 {
		for i, p := range problems {
			if i == 20 {
				fmt.Fprintf(os.Stderr, "... and %d more\n", len(problems)-20)
				break
			}
			fmt.Fprintln(os.Stderr, p)
		}
		return fmt.Errorf("%d problems in %s", len(problems), in)
	}

	sort.SliceStable(recs, func(i, j int) bool {
		a, b := recs[i], recs[j]
		if a.region != b.region {
			return a.region < b.region
		}
		if a.dist != b.dist {
			return a.dist < b.dist
		}
		if a.sc != b.sc {
			return a.sc < b.sc
		}
		if a.name != b.name {
			return a.name < b.name
		}
		return a.uid < b.uid
	})

	var sb strings.Builder
	for i, x := range recs {
		if i > 0 {
			sb.WriteString(",\n")
		}
		fmt.Fprintf(&sb, "(%s, %s, %s, %s, %s)", q(x.uid), q(x.name), q(x.sc), q(x.dist), q(x.region))
	}
	sql := template
	sql = strings.ReplaceAll(sql, "__SOURCE__", filepath.Base(in))
	sql = strings.ReplaceAll(sql, "__COUNT__", strconv.Itoa(len(recs)))
	sql = strings.ReplaceAll(sql, "__VALUES__", sb.String())
	if err := os.WriteFile(out, []byte(sql), 0o644); err != nil {
		return err
	}
	regions, dists, scs := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, x := range recs {
		regions[x.region] = true
		dists[x.dist] = true
		scs[x.dist+"|"+x.sc] = true
	}
	fmt.Printf("wrote %s: %d facilities, %d subcounties, %d districts, %d regions\n", out, len(recs), len(scs), len(dists), len(regions))
	return nil
}

func q(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

// ---- minimal xlsx reader (first worksheet, shared strings and inline strings) ----

func readFirstSheet(path string) ([][]string, error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	files := map[string]*zip.File{}
	var sheets []string
	for _, f := range zr.File {
		files[f.Name] = f
		if strings.HasPrefix(f.Name, "xl/worksheets/") && strings.HasSuffix(f.Name, ".xml") {
			sheets = append(sheets, f.Name)
		}
	}
	if len(sheets) == 0 {
		return nil, fmt.Errorf("no worksheet found in %s", path)
	}
	sort.Strings(sheets)

	var ss []string
	if f, ok := files["xl/sharedStrings.xml"]; ok {
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		ss = parseSharedStrings(rc)
		rc.Close()
	}
	rc, err := files[sheets[0]].Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return parseSheet(rc, ss), nil
}

func parseSharedStrings(r io.Reader) []string {
	d := xml.NewDecoder(r)
	var out []string
	var cur strings.Builder
	inSI, inT := false, false
	for {
		t, err := d.Token()
		if err != nil {
			break
		}
		switch e := t.(type) {
		case xml.StartElement:
			if e.Name.Local == "si" {
				inSI = true
				cur.Reset()
			} else if e.Name.Local == "t" && inSI {
				inT = true
			}
		case xml.EndElement:
			if e.Name.Local == "si" {
				inSI = false
				out = append(out, cur.String())
			} else if e.Name.Local == "t" {
				inT = false
			}
		case xml.CharData:
			if inT {
				cur.Write(e)
			}
		}
	}
	return out
}

func colIndex(ref string) int {
	n := 0
	for _, c := range ref {
		if c >= 'A' && c <= 'Z' {
			n = n*26 + int(c-'A') + 1
		} else {
			break
		}
	}
	return n - 1
}

func parseSheet(r io.Reader, ss []string) [][]string {
	d := xml.NewDecoder(r)
	var rows [][]string
	var row []string
	var ref, typ string
	var inV, inT bool
	var val strings.Builder
	for {
		t, err := d.Token()
		if err != nil {
			break
		}
		switch e := t.(type) {
		case xml.StartElement:
			switch e.Name.Local {
			case "row":
				row = nil
			case "c":
				ref, typ = "", ""
				for _, a := range e.Attr {
					if a.Name.Local == "r" {
						ref = a.Value
					} else if a.Name.Local == "t" {
						typ = a.Value
					}
				}
				val.Reset()
			case "v":
				inV = true
			case "t":
				inT = true
			}
		case xml.EndElement:
			switch e.Name.Local {
			case "v":
				inV = false
			case "t":
				inT = false
			case "c":
				s := val.String()
				if typ == "s" {
					if i, err := strconv.Atoi(s); err == nil && i < len(ss) {
						s = ss[i]
					}
				}
				ci := colIndex(ref)
				if ci < 0 {
					ci = len(row)
				}
				for len(row) <= ci {
					row = append(row, "")
				}
				row[ci] = s
			case "row":
				rows = append(rows, row)
			}
		case xml.CharData:
			if inV || inT {
				val.Write(e)
			}
		}
	}
	return rows
}
