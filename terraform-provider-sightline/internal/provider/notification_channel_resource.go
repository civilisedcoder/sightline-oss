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
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ resource.Resource = &notificationChannelResource{}
var _ resource.ResourceWithImportState = &notificationChannelResource{}

type notificationChannelResource struct {
	client *Client
}

type notificationChannelResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	Kind          types.String `tfsdk:"kind"`
	Enabled       types.Bool   `tfsdk:"enabled"`
	URL           types.String `tfsdk:"url"`
	SigningSecret types.String `tfsdk:"signing_secret"`
	SMTPPassword  types.String `tfsdk:"smtp_password"`
	Email         types.Object `tfsdk:"email"`
}

func NewNotificationChannelResource() resource.Resource { return &notificationChannelResource{} }

func (r *notificationChannelResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_notification_channel"
}

func emailAttrTypes() map[string]attr.Type {
	return map[string]attr.Type{
		"transport":  types.StringType,
		"from":       types.StringType,
		"to":         types.ListType{ElemType: types.StringType},
		"ses_region": types.StringType,
		"smtp": types.ObjectType{AttrTypes: map[string]attr.Type{
			"host":   types.StringType,
			"port":   types.Int64Type,
			"secure": types.BoolType,
			"user":   types.StringType,
		}},
	}
}

func (r *notificationChannelResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline notification channel (Slack, Teams, email or generic webhook). Maps to `POST/PUT/DELETE /api/v1/notification-channels` (scope `notifications:write`). " +
			"`url`, `signing_secret` and `smtp_password` are **write-only** and never returned by the API or stored in Terraform state — rotate by setting them again. " +
			"Never sends a test message. Digest / rate-limit / dedupe stay admin-UI-only. Prefer the `sightline_notification_channel` data source when you only need to look up an existing channel id.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline channel id (UUID).",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name (1-60 characters).",
			},
			"kind": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "`slack`, `teams`, `email`, or `webhook`.",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.RequiresReplace()},
			},
			"enabled": schema.BoolAttribute{
				Optional:            true,
				Computed:            true,
				Default:             booldefault.StaticBool(true),
				MarkdownDescription: "Disabled channels receive nothing even when routed. Defaults to true.",
			},
			"url": schema.StringAttribute{
				Optional:            true,
				Sensitive:           true,
				WriteOnly:           true,
				MarkdownDescription: "Webhook URL for `slack` / `teams` / `webhook` (https only). Write-only — required on create; omit on update to keep the stored sealed value.",
			},
			"signing_secret": schema.StringAttribute{
				Optional:            true,
				Sensitive:           true,
				WriteOnly:           true,
				MarkdownDescription: "HMAC signing secret for `webhook` kind (min 16 characters). Write-only — required on create; omit on update to keep the stored value.",
			},
			"smtp_password": schema.StringAttribute{
				Optional:            true,
				Sensitive:           true,
				WriteOnly:           true,
				MarkdownDescription: "SMTP password for `email` + `smtp` transport. Write-only — omit on update to keep the stored sealed value.",
			},
			"email": schema.SingleNestedAttribute{
				Optional:            true,
				MarkdownDescription: "Required when `kind` is `email`. Non-secret fields only; set `smtp_password` at the resource root.",
				Attributes: map[string]schema.Attribute{
					"transport": schema.StringAttribute{
						Required:            true,
						MarkdownDescription: "`smtp` or `ses`.",
					},
					"from": schema.StringAttribute{
						Required:            true,
						MarkdownDescription: "From address.",
					},
					"to": schema.ListAttribute{
						ElementType:         types.StringType,
						Required:            true,
						MarkdownDescription: "1-20 recipient addresses.",
					},
					"ses_region": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "SES region when `transport` is `ses` (defaults to us-east-1 server-side).",
					},
					"smtp": schema.SingleNestedAttribute{
						Optional:            true,
						MarkdownDescription: "SMTP settings when `transport` is `smtp` (password via `smtp_password`).",
						Attributes: map[string]schema.Attribute{
							"host": schema.StringAttribute{
								Required:            true,
								MarkdownDescription: "SMTP hostname.",
							},
							"port": schema.Int64Attribute{
								Required:            true,
								MarkdownDescription: "SMTP port (1-65535).",
							},
							"secure": schema.BoolAttribute{
								Optional:            true,
								Computed:            true,
								MarkdownDescription: "Use TLS (defaults to true when port is 465).",
							},
							"user": schema.StringAttribute{
								Optional:            true,
								MarkdownDescription: "SMTP username.",
							},
						},
					},
				},
			},
		},
	}
}

func (r *notificationChannelResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func channelToWrite(m notificationChannelResourceModel) notificationChannelWrite {
	w := notificationChannelWrite{
		Name: m.Name.ValueString(),
		Kind: m.Kind.ValueString(),
	}
	if !m.Enabled.IsNull() && !m.Enabled.IsUnknown() {
		v := m.Enabled.ValueBool()
		w.Enabled = &v
	}
	if !m.URL.IsNull() && !m.URL.IsUnknown() && m.URL.ValueString() != "" {
		w.URL = m.URL.ValueString()
	}
	if !m.SigningSecret.IsNull() && !m.SigningSecret.IsUnknown() && m.SigningSecret.ValueString() != "" {
		w.SigningSecret = m.SigningSecret.ValueString()
	}
	if !m.Email.IsNull() && !m.Email.IsUnknown() {
		attrs := m.Email.Attributes()
		ew := &notificationChannelEmailWrite{
			Transport: attrs["transport"].(types.String).ValueString(),
			From:      attrs["from"].(types.String).ValueString(),
		}
		if toAttr, ok := attrs["to"].(types.List); ok && !toAttr.IsNull() && !toAttr.IsUnknown() {
			for _, v := range toAttr.Elements() {
				ew.To = append(ew.To, v.(types.String).ValueString())
			}
		}
		if ew.To == nil {
			ew.To = []string{}
		}
		if sr, ok := attrs["ses_region"].(types.String); ok && !sr.IsNull() && !sr.IsUnknown() && sr.ValueString() != "" {
			ew.SesRegion = sr.ValueString()
		}
		if smtpAttr, ok := attrs["smtp"].(types.Object); ok && !smtpAttr.IsNull() && !smtpAttr.IsUnknown() {
			sa := smtpAttr.Attributes()
			sw := &notificationChannelEmailSMTPWrite{
				Host: sa["host"].(types.String).ValueString(),
				Port: sa["port"].(types.Int64).ValueInt64(),
			}
			if sec, ok := sa["secure"].(types.Bool); ok && !sec.IsNull() && !sec.IsUnknown() {
				sw.Secure = sec.ValueBool()
			} else if sw.Port == 465 {
				sw.Secure = true
			}
			if u, ok := sa["user"].(types.String); ok && !u.IsNull() && !u.IsUnknown() && u.ValueString() != "" {
				sw.User = u.ValueString()
			}
			if !m.SMTPPassword.IsNull() && !m.SMTPPassword.IsUnknown() && m.SMTPPassword.ValueString() != "" {
				sw.Password = m.SMTPPassword.ValueString()
			}
			ew.SMTP = sw
		}
		w.Email = ew
	}
	return w
}

func channelFromAPI(c *NotificationChannel) (notificationChannelResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics
	m := notificationChannelResourceModel{
		ID:            types.StringValue(c.ID),
		Name:          types.StringValue(c.Name),
		Kind:          types.StringValue(c.Kind),
		Enabled:       types.BoolValue(c.Enabled),
		URL:           types.StringNull(),
		SigningSecret: types.StringNull(),
		SMTPPassword:  types.StringNull(),
		Email:         types.ObjectNull(emailAttrTypes()),
	}
	if c.Email != nil {
		toElems := make([]attr.Value, 0, len(c.Email.To))
		for _, addr := range c.Email.To {
			toElems = append(toElems, types.StringValue(addr))
		}
		toList, d := types.ListValue(types.StringType, toElems)
		diags.Append(d...)
		attrs := map[string]attr.Value{
			"transport":  types.StringValue(c.Email.Transport),
			"from":       types.StringValue(c.Email.From),
			"to":         toList,
			"ses_region": types.StringNull(),
			"smtp":       types.ObjectNull(emailAttrTypes()["smtp"].(types.ObjectType).AttrTypes),
		}
		if c.Email.SesRegion != "" {
			attrs["ses_region"] = types.StringValue(c.Email.SesRegion)
		}
		if c.Email.SMTP != nil {
			smtpAttrs := map[string]attr.Value{
				"host":   types.StringValue(c.Email.SMTP.Host),
				"port":   types.Int64Value(c.Email.SMTP.Port),
				"secure": types.BoolValue(c.Email.SMTP.Secure),
				"user":   types.StringNull(),
			}
			if c.Email.SMTP.User != "" {
				smtpAttrs["user"] = types.StringValue(c.Email.SMTP.User)
			}
			smtpObj, d := types.ObjectValue(emailAttrTypes()["smtp"].(types.ObjectType).AttrTypes, smtpAttrs)
			diags.Append(d...)
			attrs["smtp"] = smtpObj
		}
		obj, d := types.ObjectValue(emailAttrTypes(), attrs)
		diags.Append(d...)
		m.Email = obj
	}
	return m, diags
}

func (r *notificationChannelResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan notificationChannelResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	// Write-only attrs live in Config (and Plan during create).
	var cfg notificationChannelResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	plan.URL = cfg.URL
	plan.SigningSecret = cfg.SigningSecret
	plan.SMTPPassword = cfg.SMTPPassword

	ch, err := r.client.CreateNotificationChannel(ctx, channelToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Create notification channel failed", err.Error())
		return
	}
	state, diags := channelFromAPI(ch)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *notificationChannelResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state notificationChannelResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	ch, err := r.client.GetNotificationChannel(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read notification channel failed", err.Error())
		return
	}
	next, diags := channelFromAPI(ch)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *notificationChannelResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan notificationChannelResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	var cfg notificationChannelResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	plan.URL = cfg.URL
	plan.SigningSecret = cfg.SigningSecret
	plan.SMTPPassword = cfg.SMTPPassword

	ch, err := r.client.UpdateNotificationChannel(ctx, plan.ID.ValueString(), channelToWrite(plan))
	if err != nil {
		resp.Diagnostics.AddError("Update notification channel failed", err.Error())
		return
	}
	state, diags := channelFromAPI(ch)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *notificationChannelResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state notificationChannelResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteNotificationChannel(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete notification channel failed", err.Error())
	}
}

func (r *notificationChannelResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
