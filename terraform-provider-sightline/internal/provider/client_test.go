package provider

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

func TestClientReportCRUD(t *testing.T) {
	t.Parallel()
	var gotAuth string
	var posts, puts, deletes int
	store := map[string]Report{}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/reports":
			posts++
			raw, _ := io.ReadAll(r.Body)
			var body reportWrite
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Name == "" || body.Range.Kind == "" {
				http.Error(w, `{"error":"bad"}`, 400)
				return
			}
			rep := Report{ID: "rep-1", Name: body.Name, Params: body.Params, Range: body.Range, Chart: body.Chart, Forecast: body.Forecast, UpdatedAt: "2026-11-06T12:00:00Z"}
			if body.Description != nil {
				rep.Description = *body.Description
			}
			if body.Folder != nil {
				rep.Folder = *body.Folder
			}
			store[rep.ID] = rep
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"report": rep})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/v1/reports/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/reports/")
			rep, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Report not found"}`, 404)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"report": rep})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/v1/reports/"):
			puts++
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/reports/")
			raw, _ := io.ReadAll(r.Body)
			var body reportWrite
			_ = json.Unmarshal(raw, &body)
			rep := store[id]
			rep.Name = body.Name
			rep.Params = body.Params
			rep.Range = body.Range
			rep.Chart = body.Chart
			rep.Forecast = body.Forecast
			rep.UpdatedAt = "2026-11-06T13:00:00Z"
			store[id] = rep
			_ = json.NewEncoder(w).Encode(map[string]any{"report": rep})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/reports/"):
			deletes++
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/reports/")
			delete(store, id)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_test_secret", "test/1")
	days := 30
	created, err := c.CreateReport(context.Background(), reportWrite{
		Name:   "By service",
		Params: "groupBy=service",
		Range:  ReportRange{Kind: "last-days", Days: &days},
		Chart:  "stacked",
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.ID != "rep-1" || created.Name != "By service" {
		t.Fatalf("create: %+v", created)
	}
	if gotAuth != "Bearer slk_test_secret" {
		t.Fatalf("auth header: %q", gotAuth)
	}

	got, err := c.GetReport(context.Background(), "rep-1")
	if err != nil || got.Name != "By service" {
		t.Fatalf("get: %v %+v", err, got)
	}

	updated, err := c.UpdateReport(context.Background(), "rep-1", reportWrite{
		Name:   "By service (MTD)",
		Params: "groupBy=service",
		Range:  ReportRange{Kind: "month-to-date"},
		Chart:  "table",
	})
	if err != nil || updated.Name != "By service (MTD)" || updated.Chart != "table" {
		t.Fatalf("update: %v %+v", err, updated)
	}

	if err := c.DeleteReport(context.Background(), "rep-1"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetReport(context.Background(), "rep-1")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
	if posts != 1 || puts != 1 || deletes != 1 {
		t.Fatalf("counts post=%d put=%d del=%d", posts, puts, deletes)
	}
}

func TestClientVirtualTagCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]VirtualTag{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/virtual-tags":
			raw, _ := io.ReadAll(r.Body)
			var body virtualTagWrite
			_ = json.Unmarshal(raw, &body)
			vt := VirtualTag{
				ID: "vt-1", Key: body.Key, DefaultValue: body.DefaultValue, Backfill: body.Backfill,
				Rules:     []VtagRule{{ID: "r-1", Value: body.Rules[0].Value, Conditions: body.Rules[0].Conditions}},
				UpdatedAt: "2026-11-06T12:00:00Z",
			}
			store[vt.ID] = vt
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"virtualTag": vt})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/v1/virtual-tags/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/virtual-tags/")
			vt, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Virtual tag not found"}`, 404)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"virtualTag": vt})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/v1/virtual-tags/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/virtual-tags/")
			raw, _ := io.ReadAll(r.Body)
			var body virtualTagWrite
			_ = json.Unmarshal(raw, &body)
			vt := store[id]
			vt.Key = body.Key
			vt.Rules = body.Rules
			if len(vt.Rules) > 0 && vt.Rules[0].ID == "" {
				vt.Rules[0].ID = "r-1"
			}
			store[id] = vt
			_ = json.NewEncoder(w).Encode(map[string]any{"virtualTag": vt})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/virtual-tags/"):
			delete(store, strings.TrimPrefix(r.URL.Path, "/api/v1/virtual-tags/"))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_x", "test")
	created, err := c.CreateVirtualTag(context.Background(), virtualTagWrite{
		Key: "team", DefaultValue: "(unallocated)", Backfill: true,
		Rules: []VtagRule{{
			Value:      "platform",
			Conditions: []VtagCondition{{Dim: "tag", TagKey: "team", Op: "in", Values: []string{"platform", "plat"}}},
		}},
	})
	if err != nil || created.ID != "vt-1" || created.Rules[0].Conditions[0].TagKey != "team" {
		t.Fatalf("create: %v %+v", err, created)
	}
	got, err := c.GetVirtualTag(context.Background(), "vt-1")
	if err != nil || got.Key != "team" {
		t.Fatalf("get: %v %+v", err, got)
	}
	_, err = c.UpdateVirtualTag(context.Background(), "vt-1", virtualTagWrite{
		Key: "team", DefaultValue: "(unallocated)", Backfill: true,
		Rules: []VtagRule{{ID: "r-1", Value: "security", Conditions: []VtagCondition{{Dim: "account", Op: "in", Values: []string{"111"}}}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.DeleteVirtualTag(context.Background(), "vt-1"); err != nil {
		t.Fatal(err)
	}
}

func TestClientAPIError(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"The key lacks the required scope."}`, 403)
	}))
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL, "slk_x", "test")
	_, err := c.GetReport(context.Background(), "rep-x")
	ae, ok := err.(*apiError)
	if !ok || ae.Status != 403 || !strings.Contains(ae.Message, "scope") {
		t.Fatalf("got %v", err)
	}
}

func TestClientBudgetCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]Budget{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/budgets":
			raw, _ := io.ReadAll(r.Body)
			var body budgetWrite
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Name == "" || body.Amount <= 0 || body.Scope.Kind == "" {
				http.Error(w, `{"error":"bad"}`, 400)
				return
			}
			b := Budget{
				ID: "bud-1", Name: body.Name, Amount: body.Amount, AlertPercent: body.AlertPercent,
				Scope: body.Scope, CreatedAt: "2026-11-06T12:00:00Z",
			}
			store[b.ID] = b
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"budget": b})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/v1/budgets/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/budgets/")
			b, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Budget not found"}`, 404)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"budget": b})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/v1/budgets/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/budgets/")
			raw, _ := io.ReadAll(r.Body)
			var body budgetWrite
			_ = json.Unmarshal(raw, &body)
			b := store[id]
			b.Name = body.Name
			b.Amount = body.Amount
			b.AlertPercent = body.AlertPercent
			b.Scope = body.Scope
			store[id] = b
			_ = json.NewEncoder(w).Encode(map[string]any{"budget": b})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/budgets/"):
			delete(store, strings.TrimPrefix(r.URL.Path, "/api/v1/budgets/"))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_x", "test")
	created, err := c.CreateBudget(context.Background(), budgetWrite{
		Name: "Whole AWS bill", Amount: 400, AlertPercent: 80,
		Scope: BudgetScope{Kind: "total", Values: []string{}},
	})
	if err != nil || created.ID != "bud-1" || created.Amount != 400 {
		t.Fatalf("create: %v %+v", err, created)
	}
	got, err := c.GetBudget(context.Background(), "bud-1")
	if err != nil || got.Name != "Whole AWS bill" {
		t.Fatalf("get: %v %+v", err, got)
	}
	updated, err := c.UpdateBudget(context.Background(), "bud-1", budgetWrite{
		Name: "Team ml", Amount: 60, AlertPercent: 75,
		Scope: BudgetScope{Kind: "tag", Values: []string{"ml"}, TagKey: "team"},
	})
	if err != nil || updated.Name != "Team ml" || updated.Scope.TagKey != "team" || updated.AlertPercent != 75 {
		t.Fatalf("update: %v %+v", err, updated)
	}
	if err := c.DeleteBudget(context.Background(), "bud-1"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetBudget(context.Background(), "bud-1")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
}

func TestClientDashboardCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]Dashboard{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/dashboards":
			raw, _ := io.ReadAll(r.Body)
			var body dashboardWrite
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Name == "" {
				http.Error(w, `{"error":"bad"}`, 400)
				return
			}
			d := Dashboard{
				ID: "dash-1", Name: body.Name, Widgets: body.Widgets, UpdatedAt: "2026-11-07T02:00:00Z",
			}
			if d.Widgets == nil {
				d.Widgets = []DashboardWidget{}
			}
			store[d.ID] = d
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"dashboard": d})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/v1/dashboards/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/dashboards/")
			d, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Dashboard not found"}`, 404)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"dashboard": d})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/v1/dashboards/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/dashboards/")
			raw, _ := io.ReadAll(r.Body)
			var body dashboardWrite
			_ = json.Unmarshal(raw, &body)
			d := store[id]
			d.Name = body.Name
			d.Widgets = body.Widgets
			if d.Widgets == nil {
				d.Widgets = []DashboardWidget{}
			}
			d.UpdatedAt = "2026-11-07T03:00:00Z"
			store[id] = d
			_ = json.NewEncoder(w).Encode(map[string]any{"dashboard": d})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/dashboards/"):
			delete(store, strings.TrimPrefix(r.URL.Path, "/api/v1/dashboards/"))
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_x", "test")
	created, err := c.CreateDashboard(context.Background(), dashboardWrite{
		Name:    "FinOps overview",
		Widgets: []DashboardWidget{{Kind: "report", ReportID: "rep-1"}},
	})
	if err != nil || created.ID != "dash-1" || len(created.Widgets) != 1 || created.Widgets[0].ReportID != "rep-1" {
		t.Fatalf("create: %v %+v", err, created)
	}
	got, err := c.GetDashboard(context.Background(), "dash-1")
	if err != nil || got.Name != "FinOps overview" {
		t.Fatalf("get: %v %+v", err, got)
	}
	updated, err := c.UpdateDashboard(context.Background(), "dash-1", dashboardWrite{
		Name: "Empty board", Widgets: []DashboardWidget{},
	})
	if err != nil || updated.Name != "Empty board" || len(updated.Widgets) != 0 {
		t.Fatalf("update: %v %+v", err, updated)
	}
	if err := c.DeleteDashboard(context.Background(), "dash-1"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetDashboard(context.Background(), "dash-1")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
}

func TestProviderFactories(t *testing.T) {
	t.Parallel()
	p := New("test")()
	pr, ok := p.(*sightlineProvider)
	if !ok {
		t.Fatalf("unexpected provider type %T", p)
	}
	rs := pr.Resources(context.Background())
	if len(rs) != 8 {
		t.Fatalf("expected 8 resources, got %d", len(rs))
	}
	names := map[string]bool{}
	for _, f := range rs {
		var meta resource.MetadataResponse
		f().Metadata(context.Background(), resource.MetadataRequest{ProviderTypeName: "sightline"}, &meta)
		names[meta.TypeName] = true
	}
	if !names["sightline_report"] || !names["sightline_virtual_tag"] || !names["sightline_budget"] || !names["sightline_dashboard"] || !names["sightline_notification_channel"] || !names["sightline_notification_rule"] || !names["sightline_custom_provider"] || !names["sightline_unit_metric"] {
		t.Fatalf("resources: %v", names)
	}
	ds := pr.DataSources(context.Background())
	if len(ds) != 1 {
		t.Fatalf("expected 1 data source, got %d", len(ds))
	}
	var dmeta datasource.MetadataResponse
	ds[0]().Metadata(context.Background(), datasource.MetadataRequest{ProviderTypeName: "sightline"}, &dmeta)
	if dmeta.TypeName != "sightline_notification_channel" {
		t.Fatalf("data source: %s", dmeta.TypeName)
	}
}

func TestClientNotificationRuleCRUDAndChannels(t *testing.T) {
	t.Parallel()
	store := map[string]NotificationRule{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer slk_x" {
			http.Error(w, `{"error":"Unauthorized"}`, 401)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/notification-channels":
			_ = json.NewEncoder(w).Encode(map[string]any{"channels": []NotificationChannel{{ID: "c-1", Name: "FinOps Slack", Kind: "slack", Enabled: true}, {ID: "c-2", Name: "SIEM", Kind: "webhook", Enabled: false}}})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/notification-rules":
			raw, _ := io.ReadAll(r.Body)
			var body map[string]any
			_ = json.Unmarshal(raw, &body)
			if _, ok := body["severities"]; ok && body["event"] != "anomaly" {
				http.Error(w, `{"error":"severities only apply to anomaly rules"}`, 400)
				return
			}
			var wr notificationRuleWrite
			_ = json.Unmarshal(raw, &wr)
			rule := NotificationRule{ID: "r-1", Event: wr.Event, ChannelIDs: wr.ChannelIDs, MinAmount: wr.MinAmount, Severities: wr.Severities}
			if rule.Severities == nil {
				rule.Severities = []string{}
			}
			store[rule.ID] = rule
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"rule": rule})
		case strings.HasPrefix(r.URL.Path, "/api/v1/notification-rules/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/notification-rules/")
			rule, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Notification rule not found"}`, 404)
				return
			}
			switch r.Method {
			case http.MethodGet:
				_ = json.NewEncoder(w).Encode(map[string]any{"rule": rule})
			case http.MethodPut:
				var wr notificationRuleWrite
				raw, _ := io.ReadAll(r.Body)
				_ = json.Unmarshal(raw, &wr)
				rule = NotificationRule{ID: id, Event: wr.Event, ChannelIDs: wr.ChannelIDs, MinAmount: wr.MinAmount, Severities: []string{}}
				store[id] = rule
				_ = json.NewEncoder(w).Encode(map[string]any{"rule": rule})
			case http.MethodDelete:
				delete(store, id)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
			}
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_x", "test")
	chs, err := c.ListNotificationChannels(context.Background())
	if err != nil || len(chs) != 2 {
		t.Fatalf("channels: %v %+v", err, chs)
	}
	ch, err := findChannel(chs, "FinOps Slack")
	if err != nil || ch.ID != "c-1" {
		t.Fatalf("findChannel: %v %+v", err, ch)
	}
	if _, err := findChannel(chs, "Missing"); err == nil || !strings.Contains(err.Error(), "available: FinOps Slack, SIEM") {
		t.Fatalf("expected not-found error, got %v", err)
	}
	if _, err := findChannel(append(chs, NotificationChannel{ID: "c-3", Name: "SIEM"}), "SIEM"); err == nil {
		t.Fatal("expected ambiguity error")
	}

	min := 25.0
	created, err := c.CreateNotificationRule(context.Background(), notificationRuleWrite{Event: "anomaly", ChannelIDs: []string{"c-1"}, MinAmount: &min, Severities: []string{"high"}})
	if err != nil || created.ID != "r-1" || created.MinAmount == nil || *created.MinAmount != 25 || len(created.Severities) != 1 {
		t.Fatalf("create: %v %+v", err, created)
	}
	// omitempty: no severities / minAmount keys when unset (server rejects severities on non-anomaly).
	if _, err := c.CreateNotificationRule(context.Background(), notificationRuleWrite{Event: "budget.over", ChannelIDs: []string{"c-1"}}); err != nil {
		t.Fatalf("create budget.over: %v", err)
	}
	store["r-1"] = *created
	got, err := c.GetNotificationRule(context.Background(), "r-1")
	if err != nil || got.Event != "anomaly" {
		t.Fatalf("get: %v %+v", err, got)
	}
	updated, err := c.UpdateNotificationRule(context.Background(), "r-1", notificationRuleWrite{Event: "iac.pr-merged", ChannelIDs: []string{"c-1", "c-2"}})
	if err != nil || updated.Event != "iac.pr-merged" || updated.MinAmount != nil || len(updated.ChannelIDs) != 2 {
		t.Fatalf("update: %v %+v", err, updated)
	}
	if err := c.DeleteNotificationRule(context.Background(), "r-1"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetNotificationRule(context.Background(), "r-1")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
}

func TestClientNotificationChannelCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]NotificationChannel{}
	secrets := map[string]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer slk_x" {
			http.Error(w, `{"error":"Unauthorized"}`, 401)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/notification-channels":
			raw, _ := io.ReadAll(r.Body)
			var wr notificationChannelWrite
			_ = json.Unmarshal(raw, &wr)
			if wr.Kind != "email" && wr.URL == "" {
				http.Error(w, `{"error":"webhook URL is required"}`, 400)
				return
			}
			if strings.Contains(string(raw), "hooks.slack.com") {
				secrets["url"] = wr.URL
			}
			if wr.SigningSecret != "" {
				secrets["signing"] = wr.SigningSecret
			}
			ch := NotificationChannel{ID: "c-new", Name: wr.Name, Kind: wr.Kind, Enabled: true}
			if wr.Enabled != nil {
				ch.Enabled = *wr.Enabled
			}
			if wr.Email != nil {
				ch.Email = &NotificationChannelEmail{Transport: wr.Email.Transport, From: wr.Email.From, To: wr.Email.To}
				if wr.Email.SMTP != nil {
					ch.Email.SMTP = &NotificationChannelEmailSMTP{Host: wr.Email.SMTP.Host, Port: wr.Email.SMTP.Port, Secure: wr.Email.SMTP.Secure, User: wr.Email.SMTP.User}
					if wr.Email.SMTP.Password != "" {
						secrets["smtp"] = wr.Email.SMTP.Password
					}
				}
			}
			store[ch.ID] = ch
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"channel": ch})
		case strings.HasPrefix(r.URL.Path, "/api/v1/notification-channels/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/notification-channels/")
			ch, ok := store[id]
			if !ok {
				http.Error(w, `{"error":"Notification channel not found"}`, 404)
				return
			}
			switch r.Method {
			case http.MethodGet:
				_ = json.NewEncoder(w).Encode(map[string]any{"channel": ch})
			case http.MethodPut:
				raw, _ := io.ReadAll(r.Body)
				var wr notificationChannelWrite
				_ = json.Unmarshal(raw, &wr)
				ch.Name = wr.Name
				ch.Kind = wr.Kind
				if wr.Enabled != nil {
					ch.Enabled = *wr.Enabled
				}
				if wr.URL != "" {
					secrets["url"] = wr.URL
				}
				store[id] = ch
				_ = json.NewEncoder(w).Encode(map[string]any{"channel": ch})
			case http.MethodDelete:
				delete(store, id)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
			}
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	c := NewClient(srv.URL, "slk_x", "test")
	created, err := c.CreateNotificationChannel(context.Background(), notificationChannelWrite{Name: "FinOps Slack", Kind: "slack", URL: "https://hooks.slack.com/services/T000/B000/xxxxxxxxxxxxxxxxxxxxxxxx"})
	if err != nil || created.ID != "c-new" || created.Kind != "slack" {
		t.Fatalf("create: %v %+v", err, created)
	}
	raw, _ := json.Marshal(created)
	if strings.Contains(string(raw), "hooks.slack.com") {
		t.Fatalf("public channel leaked url: %s", raw)
	}
	got, err := c.GetNotificationChannel(context.Background(), "c-new")
	if err != nil || got.Name != "FinOps Slack" {
		t.Fatalf("get: %v %+v", err, got)
	}
	en := false
	updated, err := c.UpdateNotificationChannel(context.Background(), "c-new", notificationChannelWrite{Name: "FinOps Slack 2", Kind: "slack", Enabled: &en})
	if err != nil || updated.Name != "FinOps Slack 2" || updated.Enabled {
		t.Fatalf("update: %v %+v", err, updated)
	}
	if secrets["url"] == "" {
		t.Fatal("expected create to capture url secret server-side")
	}
	email, err := c.CreateNotificationChannel(context.Background(), notificationChannelWrite{
		Name: "Alerts", Kind: "email",
		Email: &notificationChannelEmailWrite{
			Transport: "smtp", From: "sightline@example.com", To: []string{"a@example.com"},
			SMTP: &notificationChannelEmailSMTPWrite{Host: "smtp.example.com", Port: 587, User: "u", Password: "smtp-password-SECRET"},
		},
	})
	if err != nil || email.Email == nil || email.Email.SMTP == nil || email.Email.SMTP.Host != "smtp.example.com" {
		t.Fatalf("email create: %v %+v", err, email)
	}
	eraw, _ := json.Marshal(email)
	if strings.Contains(string(eraw), "smtp-password-SECRET") || strings.Contains(string(eraw), `"password"`) {
		t.Fatalf("email response leaked password: %s", eraw)
	}
	if secrets["smtp"] != "smtp-password-SECRET" {
		t.Fatalf("smtp password not accepted on write: %v", secrets)
	}
	m, diags := channelFromAPI(email)
	if diags.HasError() || m.Email.IsNull() || !m.URL.IsNull() || !m.SMTPPassword.IsNull() {
		t.Fatalf("channelFromAPI: %v %+v", diags, m)
	}
	w := channelToWrite(notificationChannelResourceModel{
		Name: types.StringValue("Alerts"), Kind: types.StringValue("email"), Enabled: types.BoolValue(true),
		SMTPPassword: types.StringValue("new-secret"),
		Email:        m.Email,
	})
	if w.Email == nil || w.Email.SMTP == nil || w.Email.SMTP.Password != "new-secret" || w.URL != "" {
		t.Fatalf("channelToWrite: %+v", w)
	}
	if err := c.DeleteNotificationChannel(context.Background(), "c-new"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetNotificationChannel(context.Background(), "c-new")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
}

func TestNotificationRuleStateMapping(t *testing.T) {
	t.Parallel()
	min := 10.0
	// No severities from the API and none in config: state stays null (no perpetual diff).
	m, diags := ruleFromAPI(&NotificationRule{ID: "r", Event: "budget.over", ChannelIDs: []string{"b", "a"}, Severities: []string{}}, notificationRuleModel{Severities: types.SetNull(types.StringType)})
	if diags.HasError() || !m.Severities.IsNull() || !m.MinAmount.IsNull() || len(m.ChannelIDs.Elements()) != 2 {
		t.Fatalf("mapping: %v %+v", diags, m)
	}
	// Explicit empty set in config stays an empty set.
	empty, _ := toStringSet(nil)
	m, _ = ruleFromAPI(&NotificationRule{ID: "r", Event: "anomaly", ChannelIDs: []string{"a"}, Severities: []string{}, MinAmount: &min}, notificationRuleModel{Severities: empty})
	if m.Severities.IsNull() || len(m.Severities.Elements()) != 0 || m.MinAmount.ValueFloat64() != 10 {
		t.Fatalf("empty severities: %+v", m)
	}
	w := ruleToWrite(m)
	if w.Event != "anomaly" || len(w.ChannelIDs) != 1 || w.MinAmount == nil || *w.MinAmount != 10 {
		t.Fatalf("toWrite: %+v", w)
	}
	raw, _ := json.Marshal(ruleToWrite(notificationRuleModel{Event: types.StringValue("budget.over"), ChannelIDs: empty, MinAmount: types.Float64Null(), Severities: types.SetNull(types.StringType)}))
	if string(raw) != `{"event":"budget.over","channelIds":[]}` {
		t.Fatalf("write json: %s", raw)
	}
}

func TestClientCustomProviderCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]CustomProvider{}
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer slk_x" {
			http.Error(w, `{"error":"Unauthorized"}`, 401)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/custom-providers":
			list := []CustomProvider{}
			for _, p := range store {
				list = append(list, p)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"providers": list})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/custom-providers":
			raw, _ := io.ReadAll(r.Body)
			var generic map[string]any
			_ = json.Unmarshal(raw, &generic)
			bodies = append(bodies, generic)
			var body customProviderWrite
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if body.Name == "" || body.Name == "AWS" {
				http.Error(w, `{"error":"Name is required"}`, 400)
				return
			}
			p := CustomProvider{ID: "cp-abcd1234", Name: body.Name, Currency: body.Currency, CreatedAt: "2026-11-07T21:00:00Z", UpdatedAt: "2026-11-07T21:00:00Z", Months: map[string]CustomProviderMonth{}}
			if body.Description != "" {
				d := body.Description
				p.Description = &d
			}
			store[p.ID] = p
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"provider": p})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/v1/custom-providers/"):
			p, ok := store[strings.TrimPrefix(r.URL.Path, "/api/v1/custom-providers/")]
			if !ok {
				http.Error(w, `{"error":"Custom provider not found"}`, 404)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"provider": p})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/v1/custom-providers/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/custom-providers/")
			raw, _ := io.ReadAll(r.Body)
			var generic map[string]any
			_ = json.Unmarshal(raw, &generic)
			bodies = append(bodies, generic)
			var body customProviderWrite
			_ = json.Unmarshal(raw, &body)
			p := store[id]
			if len(p.Months) > 0 && body.Currency != p.Currency {
				http.Error(w, `{"error":"Currency can't change once data is imported; delete the provider's data first"}`, 400)
				return
			}
			p.Name, p.Currency, p.Description = body.Name, body.Currency, nil
			if body.Description != "" {
				d := body.Description
				p.Description = &d
			}
			store[id] = p
			_ = json.NewEncoder(w).Encode(map[string]any{"provider": p})
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/v1/custom-providers/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/custom-providers/")
			if _, ok := store[id]; !ok {
				http.Error(w, `{"error":"Custom provider not found"}`, 404)
				return
			}
			delete(store, id)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "monthsCleared": 0})
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	ctx := context.Background()
	c := NewClient(srv.URL, "slk_x", "test")
	created, err := c.CreateCustomProvider(ctx, customProviderWrite{Name: "Datadog", Currency: "USD", Description: "Monthly FOCUS export"})
	if err != nil || created.ID != "cp-abcd1234" || created.Description == nil || *created.Description != "Monthly FOCUS export" {
		t.Fatalf("create: %v %+v", err, created)
	}
	if _, err := c.CreateCustomProvider(ctx, customProviderWrite{Name: "AWS", Currency: "USD"}); err == nil || !strings.Contains(err.Error(), "Name is required") {
		t.Fatalf("expected 400, got %v", err)
	}
	list, err := c.ListCustomProviders(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v %+v", err, list)
	}
	// Removing the description sends "" so the server clears it.
	updated, err := c.UpdateCustomProvider(ctx, "cp-abcd1234", customProviderToWrite(customProviderModel{Name: types.StringValue("Datadog EU"), Currency: types.StringValue("EUR"), Description: types.StringNull()}))
	if err != nil || updated.Name != "Datadog EU" || updated.Currency != "EUR" || updated.Description != nil {
		t.Fatalf("update: %v %+v", err, updated)
	}
	if d, ok := bodies[len(bodies)-1]["description"]; !ok || d != "" {
		t.Fatalf("update must send description \"\" to clear, got %v", bodies[len(bodies)-1])
	}
	// Currency locked once months exist.
	p := store["cp-abcd1234"]
	p.Months = map[string]CustomProviderMonth{"2026-10": {Lines: 2, Billed: 53.95}, "2026-09": {Lines: 1, Billed: 1}}
	store["cp-abcd1234"] = p
	if _, err := c.UpdateCustomProvider(ctx, "cp-abcd1234", customProviderWrite{Name: "Datadog EU", Currency: "GBP"}); err == nil || !strings.Contains(err.Error(), "Currency can't change") {
		t.Fatalf("expected currency lock, got %v", err)
	}
	got, err := c.GetCustomProvider(ctx, "cp-abcd1234")
	if err != nil {
		t.Fatal(err)
	}
	m, diags := customProviderFromAPI(got)
	if diags.HasError() || !m.Description.IsNull() || m.Currency.ValueString() != "EUR" {
		t.Fatalf("mapping: %v %+v", diags, m)
	}
	if months := m.ImportedMonths.Elements(); len(months) != 2 || months[0].(types.String).ValueString() != "2026-09" {
		t.Fatalf("imported months sorted: %v", months)
	}
	if err := c.DeleteCustomProvider(ctx, "cp-abcd1234"); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetCustomProvider(ctx, "cp-abcd1234")
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
	if err := c.DeleteCustomProvider(ctx, "cp-abcd1234"); err == nil {
		t.Fatal("expected 404 on second delete")
	}
}

func TestCustomProviderValidation(t *testing.T) {
	t.Parallel()
	ok := customProviderModel{Name: types.StringValue("Snowflake (prod)"), Currency: types.StringValue("GBP"), Description: types.StringValue("Credits")}
	if d := validateCustomProvider(ok); d.HasError() {
		t.Fatalf("valid config rejected: %v", d)
	}
	cases := []customProviderModel{
		{Name: types.StringValue(""), Currency: types.StringValue("USD"), Description: types.StringNull()},
		{Name: types.StringValue("aws"), Currency: types.StringValue("USD"), Description: types.StringNull()},
		{Name: types.StringValue(strings.Repeat("x", 41)), Currency: types.StringValue("USD"), Description: types.StringNull()},
		{Name: types.StringValue("Datadog"), Currency: types.StringValue("usd"), Description: types.StringNull()},
		{Name: types.StringValue("Datadog"), Currency: types.StringValue("USD"), Description: types.StringValue(" padded ")},
		{Name: types.StringValue("Datadog"), Currency: types.StringValue("USD"), Description: types.StringValue(strings.Repeat("d", 301))},
	}
	for i, m := range cases {
		if d := validateCustomProvider(m); !d.HasError() {
			t.Fatalf("case %d should fail: %+v", i, m)
		}
	}
	// Unknown values (e.g. from other resources) are not validated at plan time.
	if d := validateCustomProvider(customProviderModel{Name: types.StringUnknown(), Currency: types.StringUnknown(), Description: types.StringUnknown()}); d.HasError() {
		t.Fatalf("unknown values: %v", d)
	}
	w := customProviderToWrite(customProviderModel{Name: types.StringValue("Datadog"), Currency: types.StringNull(), Description: types.StringNull()})
	if w.Currency != "USD" || w.Description != "" {
		t.Fatalf("defaults: %+v", w)
	}
}

func TestClientUnitMetricCRUD(t *testing.T) {
	t.Parallel()
	store := map[string]UnitMetric{}
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer slk_x" {
			http.Error(w, `{"error":"Unauthorized"}`, 401)
			return
		}
		decode := func() unitMetricWrite {
			raw, _ := io.ReadAll(r.Body)
			var generic map[string]any
			_ = json.Unmarshal(raw, &generic)
			bodies = append(bodies, generic)
			var body unitMetricWrite
			if err := json.Unmarshal(raw, &body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			return body
		}
		toMetric := func(id string, b unitMetricWrite) UnitMetric {
			m := UnitMetric{ID: id, Name: b.Name, Unit: b.Unit, Source: b.Source, Scope: UnitMetricScope{Filters: b.Scope.Filters}}
			if b.Source == "cloudwatch" {
				m.CloudWatch = b.CloudWatch
			}
			if m.Scope.Filters == nil {
				m.Scope.Filters = map[string][]string{}
			}
			if b.Scope.TagKey != "" {
				k := b.Scope.TagKey
				m.Scope.TagKey = &k
			}
			if b.Scope.VtagID != "" {
				v := b.Scope.VtagID
				m.Scope.VtagID = &v
			}
			return m
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/unit-metrics":
			list := []UnitMetric{}
			for _, m := range store {
				list = append(list, m)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"metrics": list})
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/unit-metrics":
			b := decode()
			if b.Source == "sql" {
				http.Error(w, `{"error":"source must be csv, api or cloudwatch"}`, 400)
				return
			}
			m := toMetric("um-abcd1234", b)
			store[m.ID] = m
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"metric": m})
		case strings.HasPrefix(r.URL.Path, "/api/v1/unit-metrics/"):
			id := strings.TrimPrefix(r.URL.Path, "/api/v1/unit-metrics/")
			if _, ok := store[id]; !ok {
				http.Error(w, `{"error":"Unit metric not found"}`, 404)
				return
			}
			switch r.Method {
			case http.MethodGet:
				_ = json.NewEncoder(w).Encode(map[string]any{"metric": store[id]})
			case http.MethodPut:
				m := toMetric(id, decode())
				store[id] = m
				_ = json.NewEncoder(w).Encode(map[string]any{"metric": m})
			case http.MethodDelete:
				delete(store, id)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
			}
		default:
			http.Error(w, "nope", 404)
		}
	}))
	t.Cleanup(srv.Close)

	ctx := context.Background()
	c := NewClient(srv.URL, "slk_x", "test")
	plan := unitMetricModel{
		Name: types.StringValue("ALB requests"), Unit: types.StringValue("request"), Source: types.StringValue("cloudwatch"),
		CloudWatch: &unitMetricCloudWatchModel{
			Region: types.StringValue("eu-west-2"), Namespace: types.StringValue("AWS/ApplicationELB"), MetricName: types.StringValue("RequestCount"), Stat: types.StringValue("Sum"),
			Dimensions: []unitMetricDimensionModel{{Name: types.StringValue("LoadBalancer"), Value: types.StringValue("app/web/1")}},
		},
		Scope: &unitMetricScopeModel{
			Filters: types.MapValueMust(types.ListType{ElemType: types.StringType}, map[string]attr.Value{
				"service": types.ListValueMust(types.StringType, []attr.Value{types.StringValue("Elastic Load Balancing")}),
			}),
			TagKey: types.StringNull(), VtagID: types.StringNull(),
		},
	}
	body, diags := unitMetricToWrite(ctx, plan)
	if diags.HasError() {
		t.Fatalf("to write: %v", diags)
	}
	created, err := c.CreateUnitMetric(ctx, body)
	if err != nil || created.ID != "um-abcd1234" || created.CloudWatch == nil || created.CloudWatch.MetricName != "RequestCount" {
		t.Fatalf("create: %v %+v", err, created)
	}
	if cw, ok := bodies[0]["cloudwatch"].(map[string]any); !ok || cw["metricName"] != "RequestCount" || cw["stat"] != "Sum" {
		t.Fatalf("cloudwatch body uses API field names: %v", bodies[0])
	}
	if _, err := c.CreateUnitMetric(ctx, unitMetricWrite{Name: "x", Unit: "u", Source: "sql"}); err == nil || !strings.Contains(err.Error(), "source must be") {
		t.Fatalf("expected 400, got %v", err)
	}
	got, err := c.GetUnitMetric(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, diags := unitMetricFromAPI(got)
	if diags.HasError() || state.CloudWatch == nil || len(state.CloudWatch.Dimensions) != 1 || state.Scope == nil || state.Scope.TagKey.ValueString() != "" || !state.Scope.TagKey.IsNull() {
		t.Fatalf("mapping: %v %+v", diags, state)
	}
	if !state.Scope.Filters.Equal(plan.Scope.Filters) {
		t.Fatalf("filters round-trip: %v vs %v", state.Scope.Filters, plan.Scope.Filters)
	}
	// Switch to an API-fed metric with no scope: cloudwatch and scope come back null (no drift).
	upd, diags := unitMetricToWrite(ctx, unitMetricModel{Name: types.StringValue("Orders"), Unit: types.StringValue("order"), Source: types.StringValue("api")})
	if diags.HasError() {
		t.Fatal(diags)
	}
	if bodies := upd; bodies.CloudWatch != nil || bodies.Scope.Filters == nil {
		t.Fatalf("write without scope sends empty filters and no cloudwatch: %+v", upd)
	}
	updated, err := c.UpdateUnitMetric(ctx, created.ID, upd)
	if err != nil {
		t.Fatal(err)
	}
	st2, diags := unitMetricFromAPI(updated)
	if diags.HasError() || st2.CloudWatch != nil || st2.Scope != nil || st2.Source.ValueString() != "api" {
		t.Fatalf("update mapping: %v %+v", diags, st2)
	}
	list, err := c.ListUnitMetrics(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v %+v", err, list)
	}
	if err := c.DeleteUnitMetric(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	_, err = c.GetUnitMetric(ctx, created.ID)
	if ae, ok := err.(*apiError); !ok || ae.Status != 404 {
		t.Fatalf("expected 404 after delete, got %v", err)
	}
}

func TestUnitMetricValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	filters := func(kv map[string][]string) types.Map {
		m := map[string]attr.Value{}
		for k, vs := range kv {
			vals := []attr.Value{}
			for _, v := range vs {
				vals = append(vals, types.StringValue(v))
			}
			m[k] = types.ListValueMust(types.StringType, vals)
		}
		return types.MapValueMust(types.ListType{ElemType: types.StringType}, m)
	}
	cw := func() *unitMetricCloudWatchModel {
		return &unitMetricCloudWatchModel{Region: types.StringValue("us-east-1"), Namespace: types.StringValue("Shop"), MetricName: types.StringValue("Orders"), Stat: types.StringValue("Sum")}
	}
	scope := func(f types.Map, tagKey, vtagID string) *unitMetricScopeModel {
		s := &unitMetricScopeModel{Filters: f, TagKey: types.StringNull(), VtagID: types.StringNull()}
		if tagKey != "" {
			s.TagKey = types.StringValue(tagKey)
		}
		if vtagID != "" {
			s.VtagID = types.StringValue(vtagID)
		}
		return s
	}
	base := func() unitMetricModel {
		return unitMetricModel{Name: types.StringValue("Orders"), Unit: types.StringValue("order"), Source: types.StringValue("api")}
	}
	good := []unitMetricModel{base()}
	g := base()
	g.Source, g.CloudWatch = types.StringValue("cloudwatch"), cw()
	good = append(good, g)
	g = base()
	g.Scope = scope(filters(map[string][]string{"tag": {"shop"}, "service": {"AmazonEC2", "AmazonRDS"}}), "app", "")
	good = append(good, g)
	g = base()
	g.Scope = scope(filters(map[string][]string{"vtag": {"Web"}}), "", "vt-abc12345")
	good = append(good, g)
	// AI spend dimensions (reconciled LLM usage) and AI vendors as providers.
	g = base()
	g.Scope = scope(filters(map[string][]string{"provider": {"OpenAI"}, "ai_team": {"payments"}, "ai_model": {"gpt-4.1"}, "ai_developer": {"ada@example.com"}, "ai_app": {"checkout"}, "ai_source": {"OpenTelemetry"}}), "", "")
	good = append(good, g)
	for i, m := range good {
		if d := validateUnitMetric(ctx, m); d.HasError() {
			t.Fatalf("good %d rejected: %v", i, d)
		}
	}
	bad := map[string]func(m *unitMetricModel){
		"empty name":         func(m *unitMetricModel) { m.Name = types.StringValue("") },
		"long name":          func(m *unitMetricModel) { m.Name = types.StringValue(strings.Repeat("n", 101)) },
		"padded name":        func(m *unitMetricModel) { m.Name = types.StringValue(" Orders") },
		"bad unit":           func(m *unitMetricModel) { m.Unit = types.StringValue("orders!") },
		"long unit":          func(m *unitMetricModel) { m.Unit = types.StringValue(strings.Repeat("u", 41)) },
		"bad source":         func(m *unitMetricModel) { m.Source = types.StringValue("sql") },
		"cloudwatch missing": func(m *unitMetricModel) { m.Source = types.StringValue("cloudwatch") },
		"cloudwatch on api":  func(m *unitMetricModel) { m.CloudWatch = cw() },
		"bad region": func(m *unitMetricModel) {
			m.Source, m.CloudWatch = types.StringValue("cloudwatch"), cw()
			m.CloudWatch.Region = types.StringValue("mars")
		},
		"bad stat": func(m *unitMetricModel) {
			m.Source, m.CloudWatch = types.StringValue("cloudwatch"), cw()
			m.CloudWatch.Stat = types.StringValue("p99")
		},
		"empty dimensions": func(m *unitMetricModel) {
			m.Source, m.CloudWatch = types.StringValue("cloudwatch"), cw()
			m.CloudWatch.Dimensions = []unitMetricDimensionModel{}
		},
		"empty dimension value": func(m *unitMetricModel) {
			m.Source, m.CloudWatch = types.StringValue("cloudwatch"), cw()
			m.CloudWatch.Dimensions = []unitMetricDimensionModel{{Name: types.StringValue("A"), Value: types.StringValue("")}}
		},
		"unknown filter":    func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"colour": {"red"}}), "", "") },
		"empty filter list": func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"service": {}}), "", "") },
		"duplicate values":  func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"service": {"A", "A"}}), "", "") },
		"padded value":      func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"service": {" A"}}), "", "") },
		"tag without key":   func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"tag": {"x"}}), "", "") },
		"vtag without id":   func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{"vtag": {"x"}}), "", "") },
		"empty scope": func(m *unitMetricModel) {
			m.Scope = scope(types.MapNull(types.ListType{ElemType: types.StringType}), "", "")
		},
		"empty filters map": func(m *unitMetricModel) { m.Scope = scope(filters(map[string][]string{}), "", "") },
	}
	for name, mut := range bad {
		m := base()
		mut(&m)
		if d := validateUnitMetric(ctx, m); !d.HasError() {
			t.Fatalf("%s should fail: %+v", name, m)
		}
	}
	// Unknown values (e.g. from other resources) are not validated at plan time.
	u := unitMetricModel{Name: types.StringUnknown(), Unit: types.StringUnknown(), Source: types.StringUnknown()}
	if d := validateUnitMetric(ctx, u); d.HasError() {
		t.Fatalf("unknown values: %v", d)
	}
}

func TestUnitMetricRevenueAndImportsValidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const conn = "mc-abcdef0123"
	const bm = "9570e4f3-d1da-4b95-ba81-bd40ee002727"
	const cust = "11111111-1111-4111-8111-111111111111"
	rev := func() unitMetricModel {
		return unitMetricModel{Name: types.StringValue("Revenue"), Unit: types.StringValue("USD"), Kind: types.StringValue("revenue"), Currency: types.StringValue("USD"), Source: types.StringValue("api")}
	}
	cnt := func() unitMetricModel {
		return unitMetricModel{Name: types.StringValue("Orders"), Unit: types.StringValue("order"), Kind: types.StringValue("count"), Currency: types.StringNull(), Source: types.StringValue("api")}
	}
	dd := func(q string) *unitMetricDatadogModel {
		return &unitMetricDatadogModel{ConnectionID: types.StringValue(conn), Query: types.StringValue(q), Rollup: types.StringValue("sum")}
	}
	mt := func(measure string, billable string, customers ...string) *unitMetricMetronomeModel {
		x := &unitMetricMetronomeModel{ConnectionID: types.StringValue(conn), Measure: types.StringValue(measure), BillableMetricID: types.StringNull()}
		if billable != "" {
			x.BillableMetricID = types.StringValue(billable)
		}
		for _, c := range customers {
			x.CustomerIDs = append(x.CustomerIDs, types.StringValue(c))
		}
		return x
	}
	good := []unitMetricModel{rev(), cnt()}
	g := cnt()
	g.Source, g.Datadog = types.StringValue("datadog"), dd("sum:shop.orders{env:prod}.as_count()")
	good = append(good, g)
	g = rev()
	g.Source, g.Metronome = types.StringValue("metronome"), mt("revenue", "", cust)
	good = append(good, g)
	g = cnt()
	g.Source, g.Metronome = types.StringValue("metronome"), mt("usage", bm)
	good = append(good, g)
	for i, m := range good {
		if d := validateUnitMetric(ctx, m); d.HasError() {
			t.Fatalf("good[%d] rejected: %v", i, d)
		}
	}
	bad := []unitMetricModel{}
	b := rev()
	b.Currency = types.StringNull()
	bad = append(bad, b) // revenue without currency
	b = rev()
	b.Currency = types.StringValue("usd")
	bad = append(bad, b) // lower-case currency
	b = cnt()
	b.Currency = types.StringValue("USD")
	bad = append(bad, b) // currency on a count
	b = cnt()
	b.Kind = types.StringValue("profit")
	bad = append(bad, b)
	b = cnt()
	b.Source = types.StringValue("datadog")
	bad = append(bad, b) // missing block
	b = cnt()
	b.Datadog = dd("sum:x{*}")
	bad = append(bad, b) // block without source
	b = cnt()
	b.Source, b.Datadog = types.StringValue("datadog"), dd("sum:x{*}.rollup(sum, 3600)")
	bad = append(bad, b)
	b = cnt()
	b.Source, b.Datadog = types.StringValue("datadog"), dd("sum:x{*}")
	b.Datadog.ConnectionID = types.StringValue("sc-abcdef0123")
	bad = append(bad, b)
	b = cnt()
	b.Source, b.Metronome = types.StringValue("metronome"), mt("revenue", "")
	bad = append(bad, b) // revenue measure on a count
	b = cnt()
	b.Source, b.Metronome = types.StringValue("metronome"), mt("usage", "")
	bad = append(bad, b) // usage without billable metric
	b = cnt()
	b.Source, b.Metronome = types.StringValue("metronome"), mt("usage", strings.ToUpper(bm))
	bad = append(bad, b) // upper-case uuid would not round-trip
	b = rev()
	b.Source, b.Metronome = types.StringValue("metronome"), mt("revenue", "", cust, cust)
	bad = append(bad, b) // duplicate customer
	b = rev()
	b.Source, b.Metronome = types.StringValue("metronome"), mt("revenue", "")
	b.Metronome.CustomerIDs = []types.String{}
	bad = append(bad, b) // empty list
	for i, m := range bad {
		if d := validateUnitMetric(ctx, m); !d.HasError() {
			t.Fatalf("bad[%d] accepted", i)
		}
	}

	// Round trip: the write body carries kind/currency/import settings and the API shape reads back unchanged.
	g = rev()
	g.Source, g.Metronome = types.StringValue("metronome"), mt("revenue", "", cust)
	body, diags := unitMetricToWrite(ctx, g)
	if diags.HasError() || body.Kind != "revenue" || body.Currency != "USD" || body.Metronome == nil || body.Metronome.CustomerIDs[0] != cust || body.Metronome.BillableMetricID != nil {
		t.Fatalf("bad write body %+v %v", body, diags)
	}
	raw, _ := json.Marshal(body)
	if strings.Contains(string(raw), "billableMetricId") || strings.Contains(string(raw), "datadog") {
		t.Fatalf("unset blocks must be omitted: %s", raw)
	}
	cur := "USD"
	api := &UnitMetric{ID: "um-x", Name: "Revenue", Unit: "USD", Kind: "revenue", Currency: &cur, Source: "metronome", Metronome: &UnitMetricMetronome{ConnectionID: conn, Measure: "revenue", CustomerIDs: []string{cust}}}
	st, diags := unitMetricFromAPI(api)
	if diags.HasError() || st.Kind.ValueString() != "revenue" || st.Currency.ValueString() != "USD" || st.Metronome == nil || !st.Metronome.BillableMetricID.IsNull() || len(st.Metronome.CustomerIDs) != 1 {
		t.Fatalf("bad state %+v", st)
	}
	legacy, _ := unitMetricFromAPI(&UnitMetric{ID: "um-y", Name: "Orders", Unit: "order", Source: "csv"})
	if legacy.Kind.ValueString() != "count" || !legacy.Currency.IsNull() || legacy.Datadog != nil || legacy.Metronome != nil {
		t.Fatalf("legacy metric should read as count with no currency: %+v", legacy)
	}
}
