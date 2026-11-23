package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &reportResource{}
var _ resource.ResourceWithImportState = &reportResource{}
var _ resource.ResourceWithValidateConfig = &reportResource{}
var _ resource.ResourceWithModifyPlan = &reportResource{}

type reportResource struct {
	client *Client
}

type reportModel struct {
	ID          types.String `tfsdk:"id"`
	Name        types.String `tfsdk:"name"`
	Description types.String `tfsdk:"description"`
	Params      types.String `tfsdk:"params"`
	Filter      types.String `tfsdk:"filter"`
	Range       types.Object `tfsdk:"range"`
	Chart       types.String `tfsdk:"chart"`
	Folder      types.String `tfsdk:"folder"`
	Forecast    types.Bool   `tfsdk:"forecast"`
	UpdatedAt   types.String `tfsdk:"updated_at"`
}

func NewReportResource() resource.Resource { return &reportResource{} }

func (r *reportResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_report"
}

func (r *reportResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A saved cost explorer report. Maps to `POST/PUT/DELETE /api/v1/reports`. Schedule channel IDs are intentionally not managed here (they are write-only on the API and never returned on read).",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline report id.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name (1-120 characters).",
			},
			"description": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Optional description (max 500 characters).",
			},
			"params": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("groupBy=service"),
				MarkdownDescription: "URL-encoded cost explorer params without start/end (e.g. `groupBy=service&metric=unblended`).",
			},
			"filter": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Filter expression in the Sightline filter language (VQL-compatible), ANDed with `params`, e.g. `costs.provider = 'aws' AND (costs.service IN ('AmazonEC2', 'AmazonRDS') OR tags.team LIKE 'pay%')`. Validated against the server at plan time. Stored verbatim. See docs/filter-language.md.",
			},
			"chart": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("stacked"),
				MarkdownDescription: "`stacked` or `table`.",
			},
			"folder": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Optional folder path (up to 3 `/`-separated levels).",
			},
			"forecast": schema.BoolAttribute{
				Optional:            true,
				Computed:            true,
				Default:             booldefault.StaticBool(false),
				MarkdownDescription: "Show a month-end forecast (range must be able to include today).",
			},
			"updated_at": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Last update timestamp from Sightline.",
			},
			"range": schema.SingleNestedAttribute{
				Required:            true,
				MarkdownDescription: "Report date range.",
				Attributes: map[string]schema.Attribute{
					"kind": schema.StringAttribute{
						Required:            true,
						MarkdownDescription: "`last-days`, `month-to-date`, `last-month`, or `fixed`.",
					},
					"days": schema.Int64Attribute{
						Optional:            true,
						MarkdownDescription: "For `last-days`: 1-400.",
					},
					"start": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "For `fixed`: YYYY-MM-DD.",
					},
					"end": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "For `fixed`: YYYY-MM-DD.",
					},
				},
			},
		},
	}
}

func (r *reportResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func rangeAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"kind":  types.StringType,
		"days":  types.Int64Type,
		"start": types.StringType,
		"end":   types.StringType,
	}
}

func rangeFromAPI(rng ReportRange) (types.Object, error) {
	attrs := map[string]attr.Value{
		"kind":  types.StringValue(rng.Kind),
		"days":  types.Int64Null(),
		"start": types.StringNull(),
		"end":   types.StringNull(),
	}
	if rng.Days != nil {
		attrs["days"] = types.Int64Value(int64(*rng.Days))
	}
	if rng.Start != "" {
		attrs["start"] = types.StringValue(rng.Start)
	}
	if rng.End != "" {
		attrs["end"] = types.StringValue(rng.End)
	}
	obj, diags := types.ObjectValue(rangeAttrTypes(), attrs)
	if diags.HasError() {
		return types.ObjectNull(rangeAttrTypes()), fmt.Errorf("range: %s", diags.Errors())
	}
	return obj, nil
}

func rangeToAPI(obj types.Object) (ReportRange, error) {
	if obj.IsNull() || obj.IsUnknown() {
		return ReportRange{}, fmt.Errorf("range is required")
	}
	attrs := obj.Attributes()
	kind := attrs["kind"].(types.String).ValueString()
	out := ReportRange{Kind: kind}
	if d, ok := attrs["days"].(types.Int64); ok && !d.IsNull() && !d.IsUnknown() {
		v := int(d.ValueInt64())
		out.Days = &v
	}
	if s, ok := attrs["start"].(types.String); ok && !s.IsNull() && !s.IsUnknown() && s.ValueString() != "" {
		out.Start = s.ValueString()
	}
	if e, ok := attrs["end"].(types.String); ok && !e.IsNull() && !e.IsUnknown() && e.ValueString() != "" {
		out.End = e.ValueString()
	}
	return out, nil
}

func (r *reportResource) toWrite(ctx context.Context, m reportModel) (reportWrite, error) {
	rng, err := rangeToAPI(m.Range)
	if err != nil {
		return reportWrite{}, err
	}
	body := reportWrite{
		Name:     m.Name.ValueString(),
		Params:   m.Params.ValueString(),
		Range:    rng,
		Filter:   optString(m.Filter),
		Chart:    m.Chart.ValueString(),
		Forecast: !m.Forecast.IsNull() && m.Forecast.ValueBool(),
	}
	if !m.Description.IsNull() && !m.Description.IsUnknown() {
		s := m.Description.ValueString()
		body.Description = &s
	}
	if !m.Folder.IsNull() && !m.Folder.IsUnknown() && m.Folder.ValueString() != "" {
		s := m.Folder.ValueString()
		body.Folder = &s
	}
	_ = ctx
	return body, nil
}

func (r *reportResource) fromAPI(rep *Report) (reportModel, error) {
	rng, err := rangeFromAPI(rep.Range)
	if err != nil {
		return reportModel{}, err
	}
	m := reportModel{
		ID:        types.StringValue(rep.ID),
		Name:      types.StringValue(rep.Name),
		Params:    types.StringValue(rep.Params),
		Filter:    nullableString(rep.Filter),
		Range:     rng,
		Chart:     types.StringValue(rep.Chart),
		Forecast:  types.BoolValue(rep.Forecast),
		UpdatedAt: types.StringValue(rep.UpdatedAt),
	}
	if rep.Description != "" {
		m.Description = types.StringValue(rep.Description)
	} else {
		m.Description = types.StringNull()
	}
	if rep.Folder != "" {
		m.Folder = types.StringValue(rep.Folder)
	} else {
		m.Folder = types.StringNull()
	}
	return m, nil
}

func (r *reportResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan reportModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(ctx, plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid report", err.Error())
		return
	}
	rep, err := r.client.CreateReport(ctx, body)
	if err != nil {
		resp.Diagnostics.AddError("Create report failed", err.Error())
		return
	}
	state, err := r.fromAPI(rep)
	if err != nil {
		resp.Diagnostics.AddError("Parse report failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *reportResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state reportModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	rep, err := r.client.GetReport(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read report failed", err.Error())
		return
	}
	next, err := r.fromAPI(rep)
	if err != nil {
		resp.Diagnostics.AddError("Parse report failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *reportResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan reportModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(ctx, plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid report", err.Error())
		return
	}
	rep, err := r.client.UpdateReport(ctx, plan.ID.ValueString(), body)
	if err != nil {
		resp.Diagnostics.AddError("Update report failed", err.Error())
		return
	}
	state, err := r.fromAPI(rep)
	if err != nil {
		resp.Diagnostics.AddError("Parse report failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *reportResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state reportModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteReport(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete report failed", err.Error())
	}
}

func (r *reportResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

// optString returns a pointer to a known, non-empty string, else nil.
func optString(v types.String) *string {
	if v.IsNull() || v.IsUnknown() || v.ValueString() == "" {
		return nil
	}
	s := v.ValueString()
	return &s
}

// nullableString maps "" to null.
func nullableString(s string) types.String {
	if s == "" {
		return types.StringNull()
	}
	return types.StringValue(s)
}

func (r *reportResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var m reportModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &m)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(validateReportConfig(m)...)
}

func validateReportConfig(m reportModel) diag.Diagnostics {
	var d diag.Diagnostics
	if !m.Params.IsNull() && !m.Params.IsUnknown() && paramsHaveFilter(m.Params.ValueString()) {
		d.AddAttributeError(path.Root("params"), "filter= in params", "Put the filter expression in the `filter` attribute instead of params (the server moves it there, which would show a diff on every plan).")
	}
	return d
}

// ModifyPlan validates the filter expression against the server parser at plan time.
func (r *reportResource) ModifyPlan(ctx context.Context, req resource.ModifyPlanRequest, resp *resource.ModifyPlanResponse) {
	if req.Plan.Raw.IsNull() {
		return
	}
	var f types.String
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("filter"), &f)...)
	if resp.Diagnostics.HasError() {
		return
	}
	validateFilterAtPlan(ctx, r.client, f, path.Root("filter"), &resp.Diagnostics)
}
