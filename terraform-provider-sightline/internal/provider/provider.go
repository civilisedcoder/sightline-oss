package provider

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

var (
	_ provider.Provider = &sightlineProvider{}
)

type sightlineProvider struct {
	version string
}

type providerModel struct {
	Host   types.String `tfsdk:"host"`
	APIKey types.String `tfsdk:"api_key"`
}

func New(version string) func() provider.Provider {
	return func() provider.Provider {
		return &sightlineProvider{version: version}
	}
}

func (p *sightlineProvider) Metadata(_ context.Context, _ provider.MetadataRequest, resp *provider.MetadataResponse) {
	resp.TypeName = "sightline"
	resp.Version = p.version
}

func (p *sightlineProvider) Schema(_ context.Context, _ provider.SchemaRequest, resp *provider.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "Manage Sightline FinOps config (saved cost reports, virtual tags, budgets, dashboards, notification channels and routing rules) via the public write API. " +
			"Requires a scoped API key (`reports:write`, `virtual-tags:write`, `budgets:write`, `dashboards:write`, `notifications:write` / `notifications:read`). Never calls AWS, never opens IaC PRs, never sends notifications (including test sends), never share links / PDF. Channel secrets are write-only.",
		Attributes: map[string]schema.Attribute{
			"host": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Sightline base URL (no trailing slash), e.g. `https://sightline.example.com`. Defaults to `SIGHTLINE_HOST`.",
			},
			"api_key": schema.StringAttribute{
				Optional:            true,
				Sensitive:           true,
				MarkdownDescription: "Sightline API key (`slk_…`). Defaults to `SIGHTLINE_API_KEY`. Prefer env / a secret store over committing it.",
			},
		},
	}
}

func (p *sightlineProvider) Configure(ctx context.Context, req provider.ConfigureRequest, resp *provider.ConfigureResponse) {
	var cfg providerModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}

	host := strings.TrimSpace(os.Getenv("SIGHTLINE_HOST"))
	if !cfg.Host.IsNull() && !cfg.Host.IsUnknown() {
		host = strings.TrimSpace(cfg.Host.ValueString())
	}
	apiKey := strings.TrimSpace(os.Getenv("SIGHTLINE_API_KEY"))
	if !cfg.APIKey.IsNull() && !cfg.APIKey.IsUnknown() {
		apiKey = strings.TrimSpace(cfg.APIKey.ValueString())
	}

	if host == "" {
		resp.Diagnostics.AddAttributeError(path.Root("host"), "Missing Sightline host", "Set host in the provider block or SIGHTLINE_HOST.")
	}
	if apiKey == "" {
		resp.Diagnostics.AddAttributeError(path.Root("api_key"), "Missing Sightline API key", "Set api_key in the provider block or SIGHTLINE_API_KEY.")
	}
	if resp.Diagnostics.HasError() {
		return
	}
	if !strings.HasPrefix(host, "http://") && !strings.HasPrefix(host, "https://") {
		resp.Diagnostics.AddAttributeError(path.Root("host"), "Invalid Sightline host", "host must start with http:// or https://")
		return
	}

	client := NewClient(host, apiKey, fmt.Sprintf("terraform-provider-sightline/%s", p.version))
	resp.DataSourceData = client
	resp.ResourceData = client
}

func (p *sightlineProvider) Resources(_ context.Context) []func() resource.Resource {
	return []func() resource.Resource{
		NewReportResource,
		NewVirtualTagResource,
		NewBudgetResource,
		NewDashboardResource,
		NewNotificationChannelResource,
		NewNotificationRuleResource,
		NewCustomProviderResource,
		NewUnitMetricResource,
	}
}

func (p *sightlineProvider) DataSources(_ context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{
		NewNotificationChannelDataSource,
	}
}
