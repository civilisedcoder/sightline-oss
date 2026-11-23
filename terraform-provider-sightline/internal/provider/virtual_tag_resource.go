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

var _ resource.Resource = &virtualTagResource{}
var _ resource.ResourceWithImportState = &virtualTagResource{}
var _ resource.ResourceWithValidateConfig = &virtualTagResource{}
var _ resource.ResourceWithModifyPlan = &virtualTagResource{}

type virtualTagResource struct {
	client *Client
}

type virtualTagModel struct {
	ID            types.String `tfsdk:"id"`
	Key           types.String `tfsdk:"key"`
	Description   types.String `tfsdk:"description"`
	DefaultValue  types.String `tfsdk:"default_value"`
	Backfill      types.Bool   `tfsdk:"backfill"`
	EffectiveFrom types.String `tfsdk:"effective_from"`
	Rules         types.List   `tfsdk:"rules"`
	UpdatedAt     types.String `tfsdk:"updated_at"`
}

func NewVirtualTagResource() resource.Resource { return &virtualTagResource{} }

func (r *virtualTagResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_virtual_tag"
}

func conditionAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"dim":     types.StringType,
		"tag_key": types.StringType,
		"op":      types.StringType,
		"values":  types.ListType{ElemType: types.StringType},
	}
}

func ruleAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"id":         types.StringType,
		"value":      types.StringType,
		"filter":     types.StringType,
		"conditions": types.ListType{ElemType: types.ObjectType{AttrTypes: conditionAttrTypes()}},
	}
}

func (r *virtualTagResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A virtual tag with ordered allocation rules. Maps to `POST/PUT/DELETE /api/v1/virtual-tags`.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline virtual tag id.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"key": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Tag key (1-64 letters, digits, spaces or `_ . : / -`).",
			},
			"description": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Optional description.",
			},
			"default_value": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("(unallocated)"),
				MarkdownDescription: "Value when no rule matches. Defaults to `(unallocated)`.",
			},
			"backfill": schema.BoolAttribute{
				Optional:            true,
				Computed:            true,
				Default:             booldefault.StaticBool(true),
				MarkdownDescription: "Apply rules to historical spend. When false, set `effective_from`.",
			},
			"effective_from": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				MarkdownDescription: "YYYY-MM-DD when `backfill` is false.",
			},
			"updated_at": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Last update timestamp from Sightline.",
			},
			"rules": schema.ListNestedAttribute{
				Required:            true,
				MarkdownDescription: "Ordered rules (first match wins).",
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id": schema.StringAttribute{
							Computed:            true,
							Optional:            true,
							MarkdownDescription: "Stable rule id (server-assigned when omitted).",
							PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
						},
						"value": schema.StringAttribute{
							Required:            true,
							MarkdownDescription: "Allocated value when conditions match.",
						},
						"filter": schema.StringAttribute{
							Optional:            true,
							MarkdownDescription: "The rule as a filter expression (one AND group, Sightline filter language), e.g. `costs.service = 'AmazonEC2' AND tags.team LIKE 'pay%'`. Use instead of `conditions`; validated against the server at plan time.",
						},
						"conditions": schema.ListNestedAttribute{
							Optional:            true,
							MarkdownDescription: "AND conditions for this rule (or set `filter` instead).",
							NestedObject: schema.NestedAttributeObject{
								Attributes: map[string]schema.Attribute{
									"dim": schema.StringAttribute{
										Required:            true,
										MarkdownDescription: "`account`, `service`, `region`, `usage_type`, `resource_id`, `tag`, `provider`, or an AI spend dimension: `ai_model`, `ai_developer`, `ai_team`, `ai_app`, `ai_source`.",
									},
									"tag_key": schema.StringAttribute{
										Optional:            true,
										MarkdownDescription: "Required when `dim` is `tag`.",
									},
									"op": schema.StringAttribute{
										Required:            true,
										MarkdownDescription: "`in`, `not_in`, `glob`, or `not_glob`.",
									},
									"values": schema.ListAttribute{
										ElementType:         types.StringType,
										Required:            true,
										MarkdownDescription: "1-50 match values.",
									},
								},
							},
						},
					},
				},
			},
		},
	}
}

func (r *virtualTagResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func rulesFromAPI(rules []VtagRule) (types.List, error) {
	elems := make([]attr.Value, 0, len(rules))
	for _, rule := range rules {
		if rule.Filter != "" {
			// Written as a filter: conditions are compiled server-side and not kept in state.
			ruleObj, diags := types.ObjectValue(ruleAttrTypes(), map[string]attr.Value{
				"id":         types.StringValue(rule.ID),
				"value":      types.StringValue(rule.Value),
				"filter":     types.StringValue(rule.Filter),
				"conditions": types.ListNull(types.ObjectType{AttrTypes: conditionAttrTypes()}),
			})
			if diags.HasError() {
				return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("rule: %s", diags.Errors())
			}
			elems = append(elems, ruleObj)
			continue
		}
		conds := make([]attr.Value, 0, len(rule.Conditions))
		for _, c := range rule.Conditions {
			vals := make([]attr.Value, 0, len(c.Values))
			for _, v := range c.Values {
				vals = append(vals, types.StringValue(v))
			}
			valList, diags := types.ListValue(types.StringType, vals)
			if diags.HasError() {
				return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("values: %s", diags.Errors())
			}
			tagKey := types.StringNull()
			if c.TagKey != "" {
				tagKey = types.StringValue(c.TagKey)
			}
			condObj, diags := types.ObjectValue(conditionAttrTypes(), map[string]attr.Value{
				"dim":     types.StringValue(c.Dim),
				"tag_key": tagKey,
				"op":      types.StringValue(c.Op),
				"values":  valList,
			})
			if diags.HasError() {
				return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("condition: %s", diags.Errors())
			}
			conds = append(conds, condObj)
		}
		condList, diags := types.ListValue(types.ObjectType{AttrTypes: conditionAttrTypes()}, conds)
		if diags.HasError() {
			return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("conditions: %s", diags.Errors())
		}
		ruleObj, diags := types.ObjectValue(ruleAttrTypes(), map[string]attr.Value{
			"id":         types.StringValue(rule.ID),
			"value":      types.StringValue(rule.Value),
			"filter":     types.StringNull(),
			"conditions": condList,
		})
		if diags.HasError() {
			return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("rule: %s", diags.Errors())
		}
		elems = append(elems, ruleObj)
	}
	list, diags := types.ListValue(types.ObjectType{AttrTypes: ruleAttrTypes()}, elems)
	if diags.HasError() {
		return types.ListNull(types.ObjectType{AttrTypes: ruleAttrTypes()}), fmt.Errorf("rules: %s", diags.Errors())
	}
	return list, nil
}

func rulesToAPI(list types.List) ([]VtagRule, error) {
	if list.IsNull() || list.IsUnknown() {
		return nil, fmt.Errorf("rules are required")
	}
	elems := list.Elements()
	out := make([]VtagRule, 0, len(elems))
	for i, el := range elems {
		obj, ok := el.(types.Object)
		if !ok {
			return nil, fmt.Errorf("rule %d: expected object", i+1)
		}
		attrs := obj.Attributes()
		rule := VtagRule{Value: attrs["value"].(types.String).ValueString()}
		if id, ok := attrs["id"].(types.String); ok && !id.IsNull() && !id.IsUnknown() && id.ValueString() != "" {
			rule.ID = id.ValueString()
		}
		if f, ok := attrs["filter"].(types.String); ok && !f.IsNull() && !f.IsUnknown() && f.ValueString() != "" {
			rule.Filter = f.ValueString()
			out = append(out, rule)
			continue
		}
		condList, ok := attrs["conditions"].(types.List)
		if !ok || condList.IsNull() || condList.IsUnknown() {
			return nil, fmt.Errorf("rule %d: set filter or conditions", i+1)
		}
		for j, ce := range condList.Elements() {
			cobj, ok := ce.(types.Object)
			if !ok {
				return nil, fmt.Errorf("rule %d condition %d: expected object", i+1, j+1)
			}
			ca := cobj.Attributes()
			cond := VtagCondition{
				Dim: ca["dim"].(types.String).ValueString(),
				Op:  ca["op"].(types.String).ValueString(),
			}
			if tk, ok := ca["tag_key"].(types.String); ok && !tk.IsNull() && !tk.IsUnknown() && tk.ValueString() != "" {
				cond.TagKey = tk.ValueString()
			}
			valsList, ok := ca["values"].(types.List)
			if !ok || valsList.IsNull() || valsList.IsUnknown() {
				return nil, fmt.Errorf("rule %d condition %d: values required", i+1, j+1)
			}
			for _, v := range valsList.Elements() {
				cond.Values = append(cond.Values, v.(types.String).ValueString())
			}
			rule.Conditions = append(rule.Conditions, cond)
		}
		out = append(out, rule)
	}
	return out, nil
}

func (r *virtualTagResource) toWrite(m virtualTagModel) (virtualTagWrite, error) {
	rules, err := rulesToAPI(m.Rules)
	if err != nil {
		return virtualTagWrite{}, err
	}
	body := virtualTagWrite{
		Key:          m.Key.ValueString(),
		DefaultValue: m.DefaultValue.ValueString(),
		Backfill:     m.Backfill.IsNull() || m.Backfill.ValueBool(),
		Rules:        rules,
	}
	if !m.Description.IsNull() && !m.Description.IsUnknown() {
		s := m.Description.ValueString()
		body.Description = &s
	}
	if !body.Backfill && !m.EffectiveFrom.IsNull() && !m.EffectiveFrom.IsUnknown() {
		body.EffectiveFrom = m.EffectiveFrom.ValueString()
	}
	return body, nil
}

func (r *virtualTagResource) fromAPI(v *VirtualTag) (virtualTagModel, error) {
	rules, err := rulesFromAPI(v.Rules)
	if err != nil {
		return virtualTagModel{}, err
	}
	m := virtualTagModel{
		ID:           types.StringValue(v.ID),
		Key:          types.StringValue(v.Key),
		DefaultValue: types.StringValue(v.DefaultValue),
		Backfill:     types.BoolValue(v.Backfill),
		Rules:        rules,
		UpdatedAt:    types.StringValue(v.UpdatedAt),
	}
	if v.Description != "" {
		m.Description = types.StringValue(v.Description)
	} else {
		m.Description = types.StringNull()
	}
	if v.EffectiveFrom != "" {
		m.EffectiveFrom = types.StringValue(v.EffectiveFrom)
	} else {
		m.EffectiveFrom = types.StringNull()
	}
	return m, nil
}

func (r *virtualTagResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan virtualTagModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid virtual tag", err.Error())
		return
	}
	v, err := r.client.CreateVirtualTag(ctx, body)
	if err != nil {
		resp.Diagnostics.AddError("Create virtual tag failed", err.Error())
		return
	}
	state, err := r.fromAPI(v)
	if err != nil {
		resp.Diagnostics.AddError("Parse virtual tag failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *virtualTagResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state virtualTagModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	v, err := r.client.GetVirtualTag(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read virtual tag failed", err.Error())
		return
	}
	next, err := r.fromAPI(v)
	if err != nil {
		resp.Diagnostics.AddError("Parse virtual tag failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *virtualTagResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan virtualTagModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, err := r.toWrite(plan)
	if err != nil {
		resp.Diagnostics.AddError("Invalid virtual tag", err.Error())
		return
	}
	v, err := r.client.UpdateVirtualTag(ctx, plan.ID.ValueString(), body)
	if err != nil {
		resp.Diagnostics.AddError("Update virtual tag failed", err.Error())
		return
	}
	state, err := r.fromAPI(v)
	if err != nil {
		resp.Diagnostics.AddError("Parse virtual tag failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *virtualTagResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state virtualTagModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteVirtualTag(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete virtual tag failed", err.Error())
	}
}

func (r *virtualTagResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func (r *virtualTagResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var rules types.List
	resp.Diagnostics.Append(req.Config.GetAttribute(ctx, path.Root("rules"), &rules)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(validateRules(rules)...)
}

// validateRules: each rule sets exactly one of filter or conditions (when known).
func validateRules(rules types.List) diag.Diagnostics {
	var d diag.Diagnostics
	if rules.IsNull() || rules.IsUnknown() {
		return d
	}
	for i, el := range rules.Elements() {
		obj, ok := el.(types.Object)
		if !ok || obj.IsNull() || obj.IsUnknown() {
			continue
		}
		a := obj.Attributes()
		f, _ := a["filter"].(types.String)
		c, _ := a["conditions"].(types.List)
		if f.IsUnknown() || c.IsUnknown() {
			continue
		}
		hasF := !f.IsNull() && f.ValueString() != ""
		hasC := !c.IsNull() && len(c.Elements()) > 0
		p := path.Root("rules").AtListIndex(i)
		if hasF && hasC {
			d.AddAttributeError(p, "Rule sets filter and conditions", "Use either filter or conditions in a rule, not both.")
		}
		if !hasF && !hasC {
			d.AddAttributeError(p, "Rule has no match", "Set filter (a filter expression) or at least one condition.")
		}
	}
	return d
}

// ModifyPlan validates every rule filter against the server parser at plan time.
func (r *virtualTagResource) ModifyPlan(ctx context.Context, req resource.ModifyPlanRequest, resp *resource.ModifyPlanResponse) {
	if req.Plan.Raw.IsNull() {
		return
	}
	var rules types.List
	resp.Diagnostics.Append(req.Plan.GetAttribute(ctx, path.Root("rules"), &rules)...)
	if resp.Diagnostics.HasError() || rules.IsNull() || rules.IsUnknown() {
		return
	}
	for i, el := range rules.Elements() {
		obj, ok := el.(types.Object)
		if !ok || obj.IsNull() || obj.IsUnknown() {
			continue
		}
		if f, ok := obj.Attributes()["filter"].(types.String); ok {
			validateFilterAtPlan(ctx, r.client, f, path.Root("rules").AtListIndex(i).AtName("filter"), &resp.Diagnostics, singleGroupRule)
		}
	}
}
