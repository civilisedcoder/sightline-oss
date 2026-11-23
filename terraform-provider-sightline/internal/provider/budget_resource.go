package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/float64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &budgetResource{}
var _ resource.ResourceWithImportState = &budgetResource{}
var _ resource.ResourceWithValidateConfig = &budgetResource{}
var _ resource.ResourceWithModifyPlan = &budgetResource{}

type budgetResource struct {
	client *Client
}

type budgetModel struct {
	ID           types.String  `tfsdk:"id"`
	Name         types.String  `tfsdk:"name"`
	Amount       types.Float64 `tfsdk:"amount"`
	AlertPercent types.Float64 `tfsdk:"alert_percent"`
	Scope        types.Object  `tfsdk:"scope"`
	CreatedAt    types.String  `tfsdk:"created_at"`
}

func NewBudgetResource() resource.Resource { return &budgetResource{} }

func (r *budgetResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_budget"
}

func scopeAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"kind":       types.StringType,
		"values":     types.ListType{ElemType: types.StringType},
		"tag_key":    types.StringType,
		"vtag_id":    types.StringType,
		"expression": types.StringType,
	}
}

func (r *budgetResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline budget (monthly amount over a scope). Maps to `POST/PUT/DELETE /api/v1/budgets`. Config only — never evaluates against live Cost Explorer.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline budget id (UUID).",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name (1-80 characters).",
			},
			"amount": schema.Float64Attribute{
				Required:            true,
				MarkdownDescription: "Monthly limit (positive).",
			},
			"alert_percent": schema.Float64Attribute{
				Optional:            true,
				Computed:            true,
				Default:             float64default.StaticFloat64(80),
				MarkdownDescription: "Warn when actual or forecast passes this % of the amount (1-200). Defaults to 80.",
			},
			"created_at": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Creation timestamp from Sightline.",
			},
			"scope": schema.SingleNestedAttribute{
				Required:            true,
				MarkdownDescription: "Budget scope (total, module, service, account, region, tag, vtag, provider, ai, ai_model, ai_developer, ai_team, ai_app, ai_source, or filter).",
				Attributes: map[string]schema.Attribute{
					"kind": schema.StringAttribute{
						Required:            true,
						MarkdownDescription: "`total`, `module`, `service`, `account`, `region`, `tag`, `vtag`, `provider`, `ai` (all AI spend), an AI spend dimension: `ai_model`, `ai_developer`, `ai_team`, `ai_app`, `ai_source`, or `filter` (set `expression`).",
					},
					"values": schema.ListAttribute{
						ElementType:         types.StringType,
						Optional:            true,
						MarkdownDescription: "Scope values (required except for `total`, `ai` and `filter`; use `[]` for those). Module: `aws` and/or `llm` (`llm` = Bedrock plus reconciled AI vendor spend).",
					},
					"tag_key": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "Required when `kind` is `tag`.",
					},
					"vtag_id": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "Required when `kind` is `vtag` (Sightline virtual tag id).",
					},
					"expression": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "Required when `kind` is `filter`: a Sightline filter expression (VQL-compatible), e.g. `costs.provider = 'aws' AND tags.team IN ('payments', 'orders')`. Matches across providers unless it says `costs.provider`. Validated against the server at plan time; stored verbatim.",
					},
				},
			},
		},
	}
}

func (r *budgetResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	if req.ProviderData == nil {
		return
	}
	client, ok := req.ProviderData.(*Client)
	if !ok {
		resp.Diagnostics.AddError("Unexpected provider data", fmt.Sprintf("expected *Client, got %T", req.ProviderData))
		return
	}
	r.client = client
}

func scopeFromAPI(s BudgetScope) (types.Object, error) {
	vals := make([]attr.Value, 0, len(s.Values))
	for _, v := range s.Values {
		vals = append(vals, types.StringValue(v))
	}
	valList, diags := types.ListValue(types.StringType, vals)
	if diags.HasError() {
		return types.ObjectNull(scopeAttrTypes()), fmt.Errorf("values: %s", diags.Errors())
	}
	attrs := map[string]attr.Value{
		"kind":       types.StringValue(s.Kind),
		"values":     valList,
		"tag_key":    types.StringNull(),
		"vtag_id":    types.StringNull(),
		"expression": nullableString(s.Expression),
	}
	if s.TagKey != "" {
		attrs["tag_key"] = types.StringValue(s.TagKey)
	}
	if s.VtagID != "" {
		attrs["vtag_id"] = types.StringValue(s.VtagID)
	}
	obj, diags := types.ObjectValue(scopeAttrTypes(), attrs)
	if diags.HasError() {
		return types.ObjectNull(scopeAttrTypes()), fmt.Errorf("scope: %s", diags.Errors())
	}
	return obj, nil
}

func scopeToAPI(obj types.Object) (BudgetScope, error) {
	if obj.IsNull() || obj.IsUnknown() {
		return BudgetScope{}, fmt.Errorf("scope is required")
	}
	attrs := obj.Attributes()
	out := BudgetScope{Kind: attrs["kind"].(types.String).ValueString()}
	if vl, ok := attrs["values"].(types.List); ok && !vl.IsNull() && !vl.IsUnknown() {
		for _, v := range vl.Elements() {
			out.Values = append(out.Values, v.(types.String).ValueString())
		}
	}
	if tk, ok := attrs["tag_key"].(types.String); ok && !tk.IsNull() && !tk.IsUnknown() && tk.ValueString() != "" {
		out.TagKey = tk.ValueString()
	}
	if vid, ok := attrs["vtag_id"].(types.String); ok && !vid.IsNull() && !vid.IsUnknown() && vid.ValueString() != "" {
		out.VtagID = vid.ValueString()
	}
	if ex, ok := attrs["expression"].(types.String); ok && !ex.IsNull() && !ex.IsUnknown() {
		out.Expression = ex.ValueString()
	}
	return out, nil
}

func (r *budgetResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var scope types.Object
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("scope"), &scope)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(validateBudgetScope(scope)...)
}

// validateBudgetScope: kind "filter" needs an expression, and only it may set one.
func validateBudgetScope(scope types.Object) diag.Diagnostics {
	var d diag.Diagnostics
	if scope.IsNull() || scope.IsUnknown() {
		return d
	}
	attrs := scope.Attributes()
	kind, _ := attrs["kind"].(types.String)
	expr, _ := attrs["expression"].(types.String)
	if kind.IsUnknown() || expr.IsUnknown() {
		return d
	}
	p := path.Root("scope").AtName("expression")
	if kind.ValueString() == "filter" && (expr.IsNull() || expr.ValueString() == "") {
		d.AddAttributeError(p, "Missing filter expression", "Budgets with scope kind \"filter\" need an expression.")
	}
	if kind.ValueString() != "filter" && !expr.IsNull() {
		d.AddAttributeError(p, "Unexpected expression", "expression is only used when scope kind is \"filter\".")
	}
	return d
}

// ModifyPlan validates the scope expression against the server parser at plan time.
func (r *budgetResource) ModifyPlan(ctx context.Context, req resource.ModifyPlanRequest, resp *resource.ModifyPlanResponse) {
	if req.Plan.Raw.IsNull() {
		return
	}
	var expr types.String
	p := path.Root("scope").AtName("expression")
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, p, &expr)...)
	if resp.Diagnostics.HasError() {
		return
	}
	validateFilterAtPlan(ctx, r.client, expr, p, &resp.Diagnostics)
}

func (r *budgetResource) toWrite(m budgetModel) (budgetWrite, error) {
	scope, err := scopeToAPI(m.Scope)
	if err != nil {
		return budgetWrite{}, err
	}
	alert := 80.0
	if !m.AlertPercent.IsNull() && !m.AlertPercent.IsUnknown() {
		alert = m.AlertPercent.ValueFloat64()
	}
	return budgetWrite{
		Name:         m.Name.ValueString(),
		Amount:       m.Amount.ValueFloat64(),
		AlertPercent: alert,
		Scope:        scope,
	}, nil
}

func (r *budgetResource) fromAPI(b *Budget) (budgetModel, error) {
	scope, err := scopeFromAPI(b.Scope)
	if err != nil {
		return budgetModel{}, err
	}
	return budgetModel{
		ID:           types.StringValue(b.ID),
		Name:         types.StringValue(b.Name),
		Amount:       types.Float64Value(b.Amount),
		AlertPercent: types.Float64Value(b.AlertPercent),
		Scope:        scope,
		CreatedAt:    types.StringValue(b.CreatedAt),
	}, nil
}

func (r *budgetResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan budgetModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid budget", err.Error())
		return
	}
	b, err := r.client.CreateBudget(ctx, body)
	if err != nil {
		resp.Diagnostics.AddError("Create budget failed", err.Error())
		return
	}
	state, err := r.fromAPI(b)
	if err != nil {
		resp.Diagnostics.AddError("Parse budget failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *budgetResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state budgetModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	b, err := r.client.GetBudget(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read budget failed", err.Error())
		return
	}
	next, err := r.fromAPI(b)
	if err != nil {
		resp.Diagnostics.AddError("Parse budget failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *budgetResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan budgetModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid budget", err.Error())
		return
	}
	b, err := r.client.UpdateBudget(ctx, plan.ID.ValueString(), body)
	if err != nil {
		resp.Diagnostics.AddError("Update budget failed", err.Error())
		return
	}
	state, err := r.fromAPI(b)
	if err != nil {
		resp.Diagnostics.AddError("Parse budget failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *budgetResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state budgetModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteBudget(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete budget failed", err.Error())
	}
}

func (r *budgetResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
