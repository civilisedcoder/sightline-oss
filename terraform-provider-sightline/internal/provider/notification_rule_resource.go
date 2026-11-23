package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &notificationRuleResource{}
var _ resource.ResourceWithImportState = &notificationRuleResource{}

type notificationRuleResource struct {
	client *Client
}

type notificationRuleModel struct {
	ID         types.String  `tfsdk:"id"`
	Event      types.String  `tfsdk:"event"`
	ChannelIDs types.Set     `tfsdk:"channel_ids"`
	MinAmount  types.Float64 `tfsdk:"min_amount"`
	Severities types.Set     `tfsdk:"severities"`
}

func NewNotificationRuleResource() resource.Resource { return &notificationRuleResource{} }

func (r *notificationRuleResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_notification_rule"
}

func (r *notificationRuleResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline notification routing rule: send one event type to existing channels. Maps to `POST/PUT/DELETE /api/v1/notification-rules` (scope `notifications:write`). " +
			"Channel ids come from the `sightline_notification_channel` resource or data source. Secrets stay write-only on the channel resource and are never returned. Never sends a message.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline rule id (UUID).",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"event": schema.StringAttribute{
				Required: true,
				MarkdownDescription: "`anomaly`, `budget.threshold`, `budget.forecast-over`, `budget.over`, `opportunity.high-value`, " +
					"`iac.pr-opened`, `iac.pr-merged`, `iac.pr-closed`, or `iac.saving-verified`.",
			},
			"channel_ids": schema.SetAttribute{
				ElementType:         types.StringType,
				Required:            true,
				MarkdownDescription: "1-25 existing channel ids. Unknown ids are rejected (never silently dropped).",
			},
			"min_amount": schema.Float64Attribute{
				Optional:            true,
				MarkdownDescription: "Only route events whose amount is at least this (anomaly excess/day, opportunity saving/month, budget forecast, IaC predicted saving).",
			},
			"severities": schema.SetAttribute{
				ElementType:         types.StringType,
				Optional:            true,
				MarkdownDescription: "Anomaly rules only: `low`, `medium` and/or `high`. Omit for all severities.",
			},
		},
	}
}

func (r *notificationRuleResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func setStrings(s types.Set) []string {
	if s.IsNull() || s.IsUnknown() {
		return nil
	}
	out := make([]string, 0, len(s.Elements()))
	for _, v := range s.Elements() {
		out = append(out, v.(types.String).ValueString())
	}
	return out
}

func toStringSet(vals []string) (types.Set, diag.Diagnostics) {
	elems := make([]attr.Value, 0, len(vals))
	for _, v := range vals {
		elems = append(elems, types.StringValue(v))
	}
	return types.SetValue(types.StringType, elems)
}

func ruleToWrite(m notificationRuleModel) notificationRuleWrite {
	w := notificationRuleWrite{
		Event:      m.Event.ValueString(),
		ChannelIDs: setStrings(m.ChannelIDs),
		Severities: setStrings(m.Severities),
	}
	if w.ChannelIDs == nil {
		w.ChannelIDs = []string{}
	}
	if !m.MinAmount.IsNull() && !m.MinAmount.IsUnknown() {
		v := m.MinAmount.ValueFloat64()
		w.MinAmount = &v
	}
	return w
}

// ruleFromAPI maps the API rule into state. An explicitly empty `severities`
// set in prior config/state stays empty (the API reports "none" as []).
func ruleFromAPI(r *NotificationRule, prior notificationRuleModel) (notificationRuleModel, diag.Diagnostics) {
	var diags diag.Diagnostics
	ch, d := toStringSet(r.ChannelIDs)
	diags.Append(d...)
	m := notificationRuleModel{
		ID:         types.StringValue(r.ID),
		Event:      types.StringValue(r.Event),
		ChannelIDs: ch,
		MinAmount:  types.Float64Null(),
		Severities: types.SetNull(types.StringType),
	}
	if r.MinAmount != nil {
		m.MinAmount = types.Float64Value(*r.MinAmount)
	}
	if len(r.Severities) > 0 || (!prior.Severities.IsNull() && !prior.Severities.IsUnknown()) {
		sev, d := toStringSet(r.Severities)
		diags.Append(d...)
		m.Severities = sev
	}
	return m, diags
}

func (r *notificationRuleResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan notificationRuleModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	rule, err := r.client.CreateNotificationRule(ctx, ruleToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Create notification rule failed", err.Error())
		return
	}
	state, diags := ruleFromAPI(rule, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *notificationRuleResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state notificationRuleModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	rule, err := r.client.GetNotificationRule(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read notification rule failed", err.Error())
		return
	}
	next, diags := ruleFromAPI(rule, state)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *notificationRuleResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan notificationRuleModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	rule, err := r.client.UpdateNotificationRule(ctx, plan.ID.ValueString(), ruleToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Update notification rule failed", err.Error())
		return
	}
	state, diags := ruleFromAPI(rule, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *notificationRuleResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state notificationRuleModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteNotificationRule(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete notification rule failed", err.Error())
	}
}

func (r *notificationRuleResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
