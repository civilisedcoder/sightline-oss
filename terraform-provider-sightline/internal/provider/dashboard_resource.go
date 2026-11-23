package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &dashboardResource{}
var _ resource.ResourceWithImportState = &dashboardResource{}

type dashboardResource struct {
	client *Client
}

type dashboardModel struct {
	ID        types.String `tfsdk:"id"`
	Name      types.String `tfsdk:"name"`
	Widgets   types.List   `tfsdk:"widgets"`
	UpdatedAt types.String `tfsdk:"updated_at"`
}

func NewDashboardResource() resource.Resource { return &dashboardResource{} }

func (r *dashboardResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_dashboard"
}

func widgetAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"kind":      types.StringType,
		"report_id": types.StringType,
		"metric_id": types.StringType,
		"policy_id": types.StringType,
	}
}

func (r *dashboardResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline dashboard (ordered widgets referencing reports, unit-cost metrics or showback policies). Maps to `POST/PUT/DELETE /api/v1/dashboards`. Config only — never creates share links or exports PDF.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline dashboard id.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name (1-120 characters).",
			},
			"updated_at": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Last update timestamp from Sightline.",
			},
			"widgets": schema.ListNestedAttribute{
				Required:            true,
				MarkdownDescription: "0-24 widgets. Each has `kind` (`report`, `unit-cost`, or `showback`) and the matching id (`report_id`, `metric_id`, or `policy_id`). Refs must already exist in Sightline.",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"kind": schema.StringAttribute{
							Required:            true,
							MarkdownDescription: "`report`, `unit-cost`, or `showback`.",
						},
						"report_id": schema.StringAttribute{
							Optional:            true,
							MarkdownDescription: "Required when `kind` is `report`.",
						},
						"metric_id": schema.StringAttribute{
							Optional:            true,
							MarkdownDescription: "Required when `kind` is `unit-cost`.",
						},
						"policy_id": schema.StringAttribute{
							Optional:            true,
							MarkdownDescription: "Required when `kind` is `showback`.",
						},
					},
				},
			},
		},
	}
}

func (r *dashboardResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func widgetsFromAPI(ws []DashboardWidget) (types.List, error) {
	elems := make([]attr.Value, 0, len(ws))
	for _, w := range ws {
		attrs := map[string]attr.Value{
			"kind":      types.StringValue(w.Kind),
			"report_id": types.StringNull(),
			"metric_id": types.StringNull(),
			"policy_id": types.StringNull(),
		}
		if w.ReportID != "" {
			attrs["report_id"] = types.StringValue(w.ReportID)
		}
		if w.MetricID != "" {
			attrs["metric_id"] = types.StringValue(w.MetricID)
		}
		if w.PolicyID != "" {
			attrs["policy_id"] = types.StringValue(w.PolicyID)
		}
		obj, diags := types.ObjectValue(widgetAttrTypes(), attrs)
		if diags.HasError() {
			return types.ListNull(types.ObjectType{AttrTypes: widgetAttrTypes()}), fmt.Errorf("widget: %s", diags.Errors())
		}
		elems = append(elems, obj)
	}
	list, diags := types.ListValue(types.ObjectType{AttrTypes: widgetAttrTypes()}, elems)
	if diags.HasError() {
		return types.ListNull(types.ObjectType{AttrTypes: widgetAttrTypes()}), fmt.Errorf("widgets: %s", diags.Errors())
	}
	return list, nil
}

func widgetsToAPI(list types.List) ([]DashboardWidget, error) {
	if list.IsNull() || list.IsUnknown() {
		return []DashboardWidget{}, nil
	}
	out := make([]DashboardWidget, 0, len(list.Elements()))
	for i, el := range list.Elements() {
		obj, ok := el.(types.Object)
		if !ok || obj.IsNull() || obj.IsUnknown() {
			return nil, fmt.Errorf("widget %d: invalid", i+1)
		}
		attrs := obj.Attributes()
		w := DashboardWidget{Kind: attrs["kind"].(types.String).ValueString()}
		if rid, ok := attrs["report_id"].(types.String); ok && !rid.IsNull() && !rid.IsUnknown() && rid.ValueString() != "" {
			w.ReportID = rid.ValueString()
		}
		if mid, ok := attrs["metric_id"].(types.String); ok && !mid.IsNull() && !mid.IsUnknown() && mid.ValueString() != "" {
			w.MetricID = mid.ValueString()
		}
		if pid, ok := attrs["policy_id"].(types.String); ok && !pid.IsNull() && !pid.IsUnknown() && pid.ValueString() != "" {
			w.PolicyID = pid.ValueString()
		}
		out = append(out, w)
	}
	return out, nil
}

func (r *dashboardResource) toWrite(m dashboardModel) (dashboardWrite, error) {
	widgets, err := widgetsToAPI(m.Widgets)
	if err != nil {
		return dashboardWrite{}, err
	}
	return dashboardWrite{
		Name:    m.Name.ValueString(),
		Widgets: widgets,
	}, nil
}

func (r *dashboardResource) fromAPI(d *Dashboard) (dashboardModel, error) {
	widgets, err := widgetsFromAPI(d.Widgets)
	if err != nil {
		return dashboardModel{}, err
	}
	return dashboardModel{
		ID:        types.StringValue(d.ID),
		Name:      types.StringValue(d.Name),
		Widgets:   widgets,
		UpdatedAt: types.StringValue(d.UpdatedAt),
	}, nil
}

func (r *dashboardResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan dashboardModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid dashboard", err.Error())
		return
	}
	d, err := r.client.CreateDashboard(ctx, body)
	if err != nil {
		resp.Diagnostics.AddError("Create dashboard failed", err.Error())
		return
	}
	state, err := r.fromAPI(d)
	if err != nil {
		resp.Diagnostics.AddError("Parse dashboard failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *dashboardResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state dashboardModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	d, err := r.client.GetDashboard(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read dashboard failed", err.Error())
		return
	}
	next, err := r.fromAPI(d)
	if err != nil {
		resp.Diagnostics.AddError("Parse dashboard failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *dashboardResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan dashboardModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid dashboard", err.Error())
		return
	}
	d, err := r.client.UpdateDashboard(ctx, plan.ID.ValueString(), body)
	if err != nil {
		resp.Diagnostics.AddError("Update dashboard failed", err.Error())
		return
	}
	state, err := r.fromAPI(d)
	if err != nil {
		resp.Diagnostics.AddError("Parse dashboard failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *dashboardResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state dashboardModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteDashboard(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete dashboard failed", err.Error())
	}
}

func (r *dashboardResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
