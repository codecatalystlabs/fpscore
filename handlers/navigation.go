package handlers

import (
	"strings"

	"github.com/gofiber/fiber/v2"
)

// NavigationItem represents a navigation menu item
type NavigationItem struct {
	Label string `json:"label"`
	URL   string `json:"url"`
	Icon  string `json:"icon"`
	Group string `json:"group"` // workspace | admin | switch
}

// GetNavigationItems returns nav items for the selected tool only.
// Query: ?tool=proficiency | rhspars (required for tool pages; empty returns []).
func GetNavigationItems(c *fiber.Ctx) error {
	userID := c.Locals("userID").(int)
	isAdmin := IsAdmin(userID)
	permissions, err := GetUserPermissions(userID)
	if err != nil {
		permissions = []string{}
	}

	hasPermission := func(code string) bool {
		if isAdmin {
			return true
		}
		for _, p := range permissions {
			if p == code {
				return true
			}
		}
		return false
	}

	tool := strings.ToLower(strings.TrimSpace(c.Query("tool")))
	items := []NavigationItem{}

	canProficiency := hasPermission("tools.proficiency.access") || hasPermission("assessments.view") || hasPermission("assessments.create")
	canRHSPars := hasPermission("tools.rh_spars.access") || hasPermission("rhspars.view") || hasPermission("rhspars.create")
	if (tool == "proficiency" || tool == "rhspars") && canProficiency && canRHSPars {
		items = append(items, NavigationItem{
			Label: "All tools",
			URL:   "tools.html",
			Icon:  "ti-grid-dots",
			Group: "switch",
		})
	}

	switch tool {
	case "proficiency":
		if !hasPermission("tools.proficiency.access") && !hasPermission("assessments.view") && !hasPermission("assessments.create") {
			return c.JSON(items)
		}
		items = append(items, NavigationItem{
			Label: "Assessments",
			URL:   "home.html",
			Icon:  "ti-clipboard-check",
			Group: "workspace",
		})
		if hasPermission("dashboard.view") || hasPermission("assessments.view") {
			items = append(items, NavigationItem{
				Label: "Dashboard",
				URL:   "dashboard.html",
				Icon:  "ti-gauge",
				Group: "workspace",
			})
		}
		if hasPermission("reports.view") || hasPermission("reports.export") {
			items = append(items, NavigationItem{
				Label: "Reports",
				URL:   "reports.html",
				Icon:  "ti-file-text",
				Group: "workspace",
			})
		}
		if hasPermission("health_workers.view") || hasPermission("health_workers.create") {
			items = append(items, NavigationItem{
				Label: "Health Workers",
				URL:   "health-workers.html",
				Icon:  "ti-id-badge-2",
				Group: "workspace",
			})
		}
		appendAdminNav(&items, hasPermission)

	case "rhspars":
		if !hasPermission("tools.rh_spars.access") && !hasPermission("rhspars.view") && !hasPermission("rhspars.create") {
			return c.JSON(items)
		}
		items = append(items, NavigationItem{
			Label: "New visit",
			URL:   "rhspars-home.html",
			Icon:  "ti-building-hospital",
			Group: "workspace",
		})
		if hasPermission("rhspars.view") || hasPermission("dashboard.view") {
			items = append(items, NavigationItem{
				Label: "Dashboard",
				URL:   "rhspars-dashboard.html",
				Icon:  "ti-gauge",
				Group: "workspace",
			})
		}
		if hasPermission("rhspars.view") {
			items = append(items, NavigationItem{
				Label: "History",
				URL:   "rhspars-history.html",
				Icon:  "ti-history",
				Group: "workspace",
			})
		}
		appendAdminNav(&items, hasPermission)

	default:
		// tools.html and unknown contexts: no sidebar items
		return c.JSON([]NavigationItem{})
	}

	return c.JSON(items)
}

func appendAdminNav(items *[]NavigationItem, hasPermission func(string) bool) {
	if hasPermission("users.view") {
		*items = append(*items, NavigationItem{
			Label: "Users",
			URL:   "users.html",
			Icon:  "ti-users",
			Group: "admin",
		})
	}
	if hasPermission("roles.view") {
		*items = append(*items, NavigationItem{
			Label: "Roles & permissions",
			URL:   "roles.html",
			Icon:  "ti-shield-check",
			Group: "admin",
		})
	}
	if hasPermission("facilities.view") || hasPermission("admin.areas.view") {
		*items = append(*items, NavigationItem{
			Label: "Geography & facilities",
			URL:   "facilities.html",
			Icon:  "ti-map-pin",
			Group: "admin",
		})
	}
	if hasPermission("logs.view") {
		*items = append(*items, NavigationItem{
			Label: "Audit Trail",
			URL:   "logs.html",
			Icon:  "ti-notebook",
			Group: "admin",
		})
	}
}
