package provider

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &customProviderResource{}
var _ resource.ResourceWithImportState = &customProviderResource{}
var _ resource.ResourceWithValidateConfig = &customProviderResource{}

// Same rules as src/lib/custom-providers/store.ts, checked at plan time so the
// server never normalises a value into something different from config.
var (
	customProviderNameRE     = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._&+()-]{0,39}$`)
	customProviderCurrencyRE = regexp.MustCompile(`^[A-Z]{3}$`)
)

type customProviderResource struct {
	client *Client
}

type customProviderModel struct {
	ID             types.String `tfsdk:"id"`
	Name           types.String `tfsdk:"name"`
	Currency       types.String `tfsdk:"currency"`
	Description    types.String `tfsdk:"description"`
	CreatedAt      types.String `tfsdk:"created_at"`
	ImportedMonths types.List   `tfsdk:"imported_months"`
}

func NewCustomProviderResource() resource.Resource { return &customProviderResource{} }

func (r *customProviderResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_custom_provider"
}

func (r *customProviderResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline custom (non-AWS) cost provider such as Datadog or Snowflake. Maps to `POST/PUT/DELETE /api/v1/custom-providers`. " +
			"Terraform manages the provider only: cost data is loaded with FOCUS CSV imports through the API (`POST /api/v1/custom-providers/<id>/imports`) or Admin → Custom providers. " +
			"**Destroying this resource deletes the provider and all of its imported cost data.**",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline custom provider id (`cp-xxxxxxxx`).",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Shown as the provider in the cost explorer. 1-40 letters, digits, spaces or `. _ & + ( ) -`; unique (case-insensitive); `AWS` is reserved.",
			},
			"currency": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("USD"),
				MarkdownDescription: "ISO 4217 code in upper case (e.g. `USD`, `GBP`, `EUR`); every imported row must use it. Defaults to `USD`. Sightline refuses to change it once any month has imported data.",
			},
			"description": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Optional note (max 300 characters). Removing it clears it in Sightline.",
			},
			"created_at": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Creation timestamp from Sightline.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"imported_months": schema.ListAttribute{
				Computed:            true,
				ElementType:         types.StringType,
				MarkdownDescription: "Months (`YYYY-MM`) that currently hold imported cost data, sorted. Read-only.",
			},
		},
	}
}

func (r *customProviderResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var m customProviderModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &m)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(validateCustomProvider(m)...)
}

func validateCustomProvider(m customProviderModel) diag.Diagnostics {
	var d diag.Diagnostics
	if !m.Name.IsNull() && !m.Name.IsUnknown() {
		n := m.Name.ValueString()
		if !customProviderNameRE.MatchString(n) {
			d.AddAttributeError(path.Root("name"), "Invalid name", "1-40 letters, digits, spaces or . _ & + ( ) -, starting with a letter or digit.")
		} else if strings.EqualFold(n, "AWS") {
			d.AddAttributeError(path.Root("name"), "Reserved name", `"AWS" is reserved for your AWS bill.`)
		}
	}
	if !m.Currency.IsNull() && !m.Currency.IsUnknown() && !customProviderCurrencyRE.MatchString(m.Currency.ValueString()) {
		d.AddAttributeError(path.Root("currency"), "Invalid currency", "Use an upper-case ISO 4217 code such as USD, GBP or EUR.")
	}
	if !m.Description.IsNull() && !m.Description.IsUnknown() {
		s := m.Description.ValueString()
		if s == "" || strings.TrimSpace(s) != s || len([]rune(s)) > 300 {
			d.AddAttributeError(path.Root("description"), "Invalid description", "Non-empty, at most 300 characters, no leading or trailing whitespace. Omit it for none.")
		}
	}
	return d
}

func (r *customProviderResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func customProviderToWrite(m customProviderModel) customProviderWrite {
	currency := "USD"
	if !m.Currency.IsNull() && !m.Currency.IsUnknown() {
		currency = m.Currency.ValueString()
	}
	desc := ""
	if !m.Description.IsNull() && !m.Description.IsUnknown() {
		desc = m.Description.ValueString()
	}
	return customProviderWrite{Name: m.Name.ValueString(), Currency: currency, Description: desc}
}

func customProviderFromAPI(p *CustomProvider) (customProviderModel, diag.Diagnostics) {
	months := make([]string, 0, len(p.Months))
	for m := range p.Months {
		months = append(months, m)
	}
	sort.Strings(months)
	vals := make([]attr.Value, 0, len(months))
	for _, m := range months {
		vals = append(vals, types.StringValue(m))
	}
	list, diags := types.ListValue(types.StringType, vals)
	desc := types.StringNull()
	if p.Description != nil && *p.Description != "" {
		desc = types.StringValue(*p.Description)
	}
	return customProviderModel{
		ID:             types.StringValue(p.ID),
		Name:           types.StringValue(p.Name),
		Currency:       types.StringValue(p.Currency),
		Description:    desc,
		CreatedAt:      types.StringValue(p.CreatedAt),
		ImportedMonths: list,
	}, diags
}

func (r *customProviderResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan customProviderModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	p, err := r.client.CreateCustomProvider(ctx, customProviderToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Create custom provider failed", err.Error())
		return
	}
	state, diags := customProviderFromAPI(p)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *customProviderResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state customProviderModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	p, err := r.client.GetCustomProvider(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read custom provider failed", err.Error())
		return
	}
	next, diags := customProviderFromAPI(p)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *customProviderResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan customProviderModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	p, err := r.client.UpdateCustomProvider(ctx, plan.ID.ValueString(), customProviderToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Update custom provider failed", err.Error())
		return
	}
	state, diags := customProviderFromAPI(p)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *customProviderResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state customProviderModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteCustomProvider(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete custom provider failed", err.Error())
	}
}

func (r *customProviderResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
