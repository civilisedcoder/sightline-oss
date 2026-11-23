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
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/tfsdk"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

// fakeValidator mimics POST /api/v1/filters/validate: anything ending in an
// operator or containing "BAD" is a 400 with a positioned message; " OR "
// makes two branches; vtags[ sets virtualTagId.
func fakeValidator(t *testing.T, calls *int) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/filters/validate" || r.Method != http.MethodPost {
			http.Error(w, `{"error":"Not found"}`, 404)
			return
		}
		if r.Header.Get("Authorization") != "Bearer slk_test" {
			http.Error(w, `{"error":"Unauthorized"}`, 401)
			return
		}
		*calls++
		raw, _ := io.ReadAll(r.Body)
		var body struct {
			Filter string `json:"filter"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatalf("decode: %v", err)
		}
		if strings.Contains(body.Filter, "BAD") || strings.HasSuffix(strings.TrimSpace(body.Filter), "=") {
			w.WriteHeader(400)
			_ = json.NewEncoder(w).Encode(map[string]any{"valid": false, "error": "Invalid filter: Expected a quoted value (e.g. 'AmazonEC2') or NULL but the filter ended (column 17)", "position": 16, "line": 1, "column": 17})
			return
		}
		res := map[string]any{"valid": true, "canonical": body.Filter, "branches": 1 + strings.Count(body.Filter, " OR "), "usesClassicFilters": !strings.Contains(body.Filter, " OR ")}
		if strings.Contains(body.Filter, "vtags[") {
			res["virtualTagId"] = "vt-1"
		}
		_ = json.NewEncoder(w).Encode(res)
	}))
}

func TestClientValidateFilter(t *testing.T) {
	t.Parallel()
	calls := 0
	srv := fakeValidator(t, &calls)
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL, "slk_test", "test")
	ok, err := c.ValidateFilter(context.Background(), "costs.service = 'AmazonEC2' OR tags.team = 'x'")
	if err != nil || !ok.Valid || ok.Branches != 2 {
		t.Fatalf("valid: %+v %v", ok, err)
	}
	_, err = c.ValidateFilter(context.Background(), "costs.service = ")
	ae, isAPI := err.(*apiError)
	if !isAPI || ae.Status != 400 || !strings.Contains(ae.Message, "column 17") {
		t.Fatalf("expected positioned 400, got %v", err)
	}
}

func TestValidateFilterAtPlan(t *testing.T) {
	t.Parallel()
	calls := 0
	srv := fakeValidator(t, &calls)
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL, "slk_test", "test")
	p := path.Root("filter")
	run := func(client *Client, v types.String, checks ...filterCheck) diag.Diagnostics {
		var d diag.Diagnostics
		validateFilterAtPlan(context.Background(), client, v, p, &d, checks...)
		return d
	}
	if d := run(c, types.StringValue("costs.service = 'AmazonEC2'")); d.HasError() || d.WarningsCount() != 0 {
		t.Fatalf("valid filter: %v", d)
	}
	d := run(c, types.StringValue("costs.service = "))
	if !d.HasError() || !strings.Contains(d.Errors()[0].Detail(), "column 17") {
		t.Fatalf("expected positioned error: %v", d)
	}
	before := calls
	for _, v := range []types.String{types.StringNull(), types.StringUnknown(), types.StringValue("")} {
		if d := run(c, v); d.HasError() {
			t.Fatalf("skip %v: %v", v, d)
		}
	}
	if calls != before {
		t.Fatalf("null/unknown/empty must not call the API")
	}
	if d := run(nil, types.StringValue("costs.service = ")); d.HasError() {
		t.Fatalf("no client: skip, got %v", d)
	}
	if d := run(c, types.StringValue(strings.Repeat("x", MaxFilterChars+1))); !d.HasError() {
		t.Fatalf("too long must fail locally")
	}
	// An older server without the endpoint (404) or a bad key only warns.
	old := NewClient(srv.URL, "slk_wrong", "test")
	if d := run(old, types.StringValue("costs.service = 'A'")); d.HasError() || d.WarningsCount() != 1 {
		t.Fatalf("auth failure should warn: %v", d)
	}
	if d := run(c, types.StringValue("costs.service = 'A' OR costs.region = 'r'"), singleGroupRule); !d.HasError() {
		t.Fatalf("rule filter with OR must fail")
	}
	if d := run(c, types.StringValue("vtags['vt-1'] = 'x'"), singleGroupRule); !d.HasError() {
		t.Fatalf("rule filter with vtag must fail")
	}
	if d := run(c, types.StringValue("costs.service = 'A' AND tags.team = 'x'"), singleGroupRule); d.HasError() {
		t.Fatalf("single group: %v", d)
	}
}

func TestReportFilterMapping(t *testing.T) {
	t.Parallel()
	r := &reportResource{}
	days := 7
	m, err := r.fromAPI(&Report{ID: "rep-1", Name: "x", Params: "groupBy=service", Filter: "costs.service = 'AmazonEC2' OR tags.team LIKE 'pay%'", Range: ReportRange{Kind: "last-days", Days: &days}, Chart: "stacked"})
	if err != nil {
		t.Fatal(err)
	}
	if m.Filter.ValueString() != "costs.service = 'AmazonEC2' OR tags.team LIKE 'pay%'" || m.Params.ValueString() != "groupBy=service" {
		t.Fatalf("fromAPI: %+v", m)
	}
	w, err := r.toWrite(context.Background(), m)
	if err != nil || w.Filter == nil || *w.Filter != m.Filter.ValueString() {
		t.Fatalf("toWrite: %+v %v", w, err)
	}
	noFilter, _ := r.fromAPI(&Report{ID: "rep-2", Name: "y", Params: "groupBy=service", Range: ReportRange{Kind: "month-to-date"}, Chart: "table"})
	if !noFilter.Filter.IsNull() {
		t.Fatalf("absent filter must be null in state")
	}
	if w2, _ := r.toWrite(context.Background(), noFilter); w2.Filter != nil {
		t.Fatalf("null filter must be omitted")
	}
	if !paramsHaveFilter("groupBy=service&filter=costs.service%3D'A'") || paramsHaveFilter("groupBy=service&filter.service=AmazonEC2") {
		t.Fatalf("paramsHaveFilter")
	}
	if d := validateReportConfig(reportModel{Params: types.StringValue("groupBy=service&filter=x")}); !d.HasError() {
		t.Fatalf("filter= in params must be rejected")
	}
	if d := validateReportConfig(reportModel{Params: types.StringValue("groupBy=service"), Filter: types.StringValue("costs.service = 'A'")}); d.HasError() {
		t.Fatalf("valid report config: %v", d)
	}
}

func TestBudgetScopeExpressionMapping(t *testing.T) {
	t.Parallel()
	obj, err := scopeFromAPI(BudgetScope{Kind: "filter", Values: []string{}, Expression: "costs.provider = 'aws' AND tags.team IN ('a', 'b')"})
	if err != nil {
		t.Fatal(err)
	}
	if obj.Attributes()["expression"].(types.String).ValueString() != "costs.provider = 'aws' AND tags.team IN ('a', 'b')" {
		t.Fatalf("expression not mapped: %v", obj)
	}
	back, err := scopeToAPI(obj)
	if err != nil || back.Kind != "filter" || back.Expression == "" {
		t.Fatalf("scopeToAPI: %+v %v", back, err)
	}
	tagObj, _ := scopeFromAPI(BudgetScope{Kind: "tag", Values: []string{"ml"}, TagKey: "team"})
	if !tagObj.Attributes()["expression"].(types.String).IsNull() {
		t.Fatalf("non-filter scopes have a null expression")
	}
	mk := func(kind string, expr types.String) types.Object {
		o, _ := types.ObjectValue(scopeAttrTypes(), map[string]attr.Value{"kind": types.StringValue(kind), "values": types.ListNull(types.StringType), "tag_key": types.StringNull(), "vtag_id": types.StringNull(), "expression": expr})
		return o
	}
	if d := validateBudgetScope(mk("filter", types.StringNull())); !d.HasError() {
		t.Fatalf("filter scope without expression must fail")
	}
	if d := validateBudgetScope(mk("tag", types.StringValue("costs.service = 'A'"))); !d.HasError() {
		t.Fatalf("expression on a non-filter scope must fail")
	}
	if d := validateBudgetScope(mk("filter", types.StringValue("costs.service = 'A'"))); d.HasError() {
		t.Fatalf("valid: %v", d)
	}
	if d := validateBudgetScope(mk("filter", types.StringUnknown())); d.HasError() {
		t.Fatalf("unknown expression is not validated: %v", d)
	}
}

func TestVirtualTagRuleFilterMapping(t *testing.T) {
	t.Parallel()
	rules := []VtagRule{
		{ID: "r-1", Value: "payments", Filter: "tags.name = 'team' AND tags.value LIKE 'pay%'", Conditions: []VtagCondition{{Dim: "tag", TagKey: "team", Op: "glob", Values: []string{"pay*"}}}},
		{ID: "r-2", Value: "compute", Conditions: []VtagCondition{{Dim: "service", Op: "in", Values: []string{"AmazonEC2"}}}},
	}
	list, err := rulesFromAPI(rules)
	if err != nil {
		t.Fatal(err)
	}
	first := list.Elements()[0].(types.Object).Attributes()
	if first["filter"].(types.String).ValueString() != rules[0].Filter || !first["conditions"].(types.List).IsNull() {
		t.Fatalf("a filter rule keeps its text and has null conditions in state: %v", first)
	}
	second := list.Elements()[1].(types.Object).Attributes()
	if !second["filter"].(types.String).IsNull() || len(second["conditions"].(types.List).Elements()) != 1 {
		t.Fatalf("a conditions rule: %v", second)
	}
	back, err := rulesToAPI(list)
	if err != nil {
		t.Fatal(err)
	}
	if back[0].Filter != rules[0].Filter || len(back[0].Conditions) != 0 || back[1].Filter != "" || len(back[1].Conditions) != 1 {
		t.Fatalf("rulesToAPI: %+v", back)
	}
	raw, _ := json.Marshal(back[0])
	if strings.Contains(string(raw), `"conditions":[`) {
		t.Fatalf("filter rules must not send conditions: %s", raw)
	}
	if d := validateRules(list); d.HasError() {
		t.Fatalf("valid rules: %v", d)
	}
	bad, _ := types.ListValue(types.ObjectType{AttrTypes: ruleAttrTypes()}, []attr.Value{mustRule(t, types.StringNull(), types.ListNull(types.ObjectType{AttrTypes: conditionAttrTypes()}))})
	if d := validateRules(bad); !d.HasError() {
		t.Fatalf("a rule needs filter or conditions")
	}
	cond, _ := types.ObjectValue(conditionAttrTypes(), map[string]attr.Value{"dim": types.StringValue("service"), "tag_key": types.StringNull(), "op": types.StringValue("in"), "values": types.ListValueMust(types.StringType, []attr.Value{types.StringValue("A")})})
	both, _ := types.ListValue(types.ObjectType{AttrTypes: ruleAttrTypes()}, []attr.Value{mustRule(t, types.StringValue("costs.service = 'A'"), types.ListValueMust(types.ObjectType{AttrTypes: conditionAttrTypes()}, []attr.Value{cond}))})
	if d := validateRules(both); !d.HasError() {
		t.Fatalf("filter and conditions together must fail")
	}
}

func mustRule(t *testing.T, filter types.String, conds types.List) attr.Value {
	t.Helper()
	o, d := types.ObjectValue(ruleAttrTypes(), map[string]attr.Value{"id": types.StringNull(), "value": types.StringValue("x"), "filter": filter, "conditions": conds})
	if d.HasError() {
		t.Fatalf("rule: %v", d)
	}
	return o
}

// planFor builds a resource plan from a model, the way Terraform hands it to ModifyPlan.
func planFor(t *testing.T, r resource.Resource, model any) tfsdk.Plan {
	t.Helper()
	ctx := context.Background()
	var sresp resource.SchemaResponse
	r.Schema(ctx, resource.SchemaRequest{}, &sresp)
	plan := tfsdk.Plan{Schema: sresp.Schema, Raw: tftypes.NewValue(sresp.Schema.Type().TerraformType(ctx), nil)}
	if d := plan.Set(ctx, model); d.HasError() {
		t.Fatalf("plan.Set: %v", d)
	}
	return plan
}

func modifyPlan(t *testing.T, r resource.ResourceWithModifyPlan, plan tfsdk.Plan) diag.Diagnostics {
	t.Helper()
	resp := &resource.ModifyPlanResponse{Plan: plan}
	r.ModifyPlan(context.Background(), resource.ModifyPlanRequest{Plan: plan}, resp)
	return resp.Diagnostics
}

func TestModifyPlanValidatesFilters(t *testing.T) {
	t.Parallel()
	calls := 0
	srv := fakeValidator(t, &calls)
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL, "slk_test", "test")
	rng, _ := rangeFromAPI(ReportRange{Kind: "month-to-date"})
	report := func(filter types.String) reportModel {
		return reportModel{ID: types.StringUnknown(), Name: types.StringValue("r"), Description: types.StringNull(), Params: types.StringValue("groupBy=service"), Filter: filter, Range: rng, Chart: types.StringValue("stacked"), Folder: types.StringNull(), Forecast: types.BoolValue(false), UpdatedAt: types.StringUnknown()}
	}
	rr := &reportResource{client: c}
	if d := modifyPlan(t, rr, planFor(t, rr, report(types.StringValue("costs.service = 'AmazonEC2'")))); d.HasError() {
		t.Fatalf("valid report filter: %v", d)
	}
	d := modifyPlan(t, rr, planFor(t, rr, report(types.StringValue("costs.service = "))))
	if !d.HasError() || !strings.Contains(d.Errors()[0].Detail(), "column 17") {
		t.Fatalf("report plan must fail with the server position: %v", d)
	}
	if d := modifyPlan(t, rr, planFor(t, rr, report(types.StringNull()))); d.HasError() {
		t.Fatalf("no filter: %v", d)
	}

	br := &budgetResource{client: c}
	scope := func(expr string) types.Object {
		o, _ := types.ObjectValue(scopeAttrTypes(), map[string]attr.Value{"kind": types.StringValue("filter"), "values": types.ListValueMust(types.StringType, nil), "tag_key": types.StringNull(), "vtag_id": types.StringNull(), "expression": types.StringValue(expr)})
		return o
	}
	budget := func(expr string) budgetModel {
		return budgetModel{ID: types.StringUnknown(), Name: types.StringValue("b"), Amount: types.Float64Value(10), AlertPercent: types.Float64Value(80), Scope: scope(expr), CreatedAt: types.StringUnknown()}
	}
	if d := modifyPlan(t, br, planFor(t, br, budget("tags.team = 'ml'"))); d.HasError() {
		t.Fatalf("valid budget: %v", d)
	}
	if d := modifyPlan(t, br, planFor(t, br, budget("tags.team = BAD"))); !d.HasError() {
		t.Fatalf("budget plan must fail")
	}

	vr := &virtualTagResource{client: c}
	rules := func(filter string) types.List {
		l, _ := types.ListValue(types.ObjectType{AttrTypes: ruleAttrTypes()}, []attr.Value{mustRule(t, types.StringValue(filter), types.ListNull(types.ObjectType{AttrTypes: conditionAttrTypes()}))})
		return l
	}
	vtag := func(filter string) virtualTagModel {
		return virtualTagModel{ID: types.StringUnknown(), Key: types.StringValue("Team"), Description: types.StringNull(), DefaultValue: types.StringValue("(unallocated)"), Backfill: types.BoolValue(true), EffectiveFrom: types.StringNull(), Rules: rules(filter), UpdatedAt: types.StringUnknown()}
	}
	if d := modifyPlan(t, vr, planFor(t, vr, vtag("costs.service = 'A' AND tags.team LIKE 'pay%'"))); d.HasError() {
		t.Fatalf("valid rule: %v", d)
	}
	d = modifyPlan(t, vr, planFor(t, vr, vtag("costs.service = 'A' OR costs.region = 'r'")))
	if !d.HasError() || !strings.Contains(d.Errors()[0].Detail(), "single AND group") {
		t.Fatalf("rule with OR must fail: %v", d)
	}
}
