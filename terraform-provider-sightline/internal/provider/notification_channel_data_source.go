package provider

import (
	"context"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var _ datasource.DataSource = &notificationChannelDataSource{}

type notificationChannelDataSource struct {
	client *Client
}

type notificationChannelModel struct {
	Name    types.String `tfsdk:"name"`
	ID      types.String `tfsdk:"id"`
	Kind    types.String `tfsdk:"kind"`
	Enabled types.Bool   `tfsdk:"enabled"`
}

func NewNotificationChannelDataSource() datasource.DataSource {
	return &notificationChannelDataSource{}
}

func (d *notificationChannelDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_notification_channel"
}

func (d *notificationChannelDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "Look up an existing Sightline notification channel by name (scope `notifications:read`). Returns id, kind and enabled only — never URLs or secrets. Prefer the `sightline_notification_channel` resource when you need to create/manage the channel itself.",
		Attributes: map[string]schema.Attribute{
			"name":    schema.StringAttribute{Required: true, MarkdownDescription: "Exact channel name (must match exactly one channel)."},
			"id":      schema.StringAttribute{Computed: true, MarkdownDescription: "Channel id (UUID) for `sightline_notification_rule.channel_ids`."},
			"kind":    schema.StringAttribute{Computed: true, MarkdownDescription: "`slack`, `teams`, `email`, or `webhook`."},
			"enabled": schema.BoolAttribute{Computed: true, MarkdownDescription: "Disabled channels receive nothing even when routed."},
		},
	}
}

func (d *notificationChannelDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	if req.ProviderData == nil {
		return
	}
	client, ok := req.ProviderData.(*Client)
	if !ok {
		resp.Diagnostics.AddError("Unexpected provider data", fmt.Sprintf("expected *Client, got %T", req.ProviderData))
		return
	}
	d.client = client
}

// findChannel returns the single channel with this exact name.
func findChannel(chs []NotificationChannel, name string) (*NotificationChannel, error) {
	var hit *NotificationChannel
	for i := range chs {
		if chs[i].Name == name {
			if hit != nil {
				return nil, fmt.Errorf("more than one notification channel is named %q; rename one in Admin → Notifications", name)
			}
			hit = &chs[i]
		}
	}
	if hit == nil {
		names := make([]string, 0, len(chs))
		for _, c := range chs {
			names = append(names, c.Name)
		}
		return nil, fmt.Errorf("no notification channel named %q (available: %s)", name, strings.Join(names, ", "))
	}
	return hit, nil
}

func (d *notificationChannelDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var cfg notificationChannelModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	chs, err := d.client.ListNotificationChannels(ctx)
	if err != nil {
		resp.Diagnostics.AddError("List notification channels failed", err.Error())
		return
	}
	ch, err := findChannel(chs, cfg.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Notification channel not found", err.Error())
		return
	}
	state := notificationChannelModel{Name: types.StringValue(ch.Name), ID: types.StringValue(ch.ID), Kind: types.StringValue(ch.Kind), Enabled: types.BoolValue(ch.Enabled)}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}
