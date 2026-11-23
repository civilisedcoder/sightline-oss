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

var _ resource.Resource = &unitMetricResource{}
var _ resource.ResourceWithImportState = &unitMetricResource{}
var _ resource.ResourceWithValidateConfig = &unitMetricResource{}

// Same rules as parseUnitMetric in src/lib/unit-costs/unit-costs.ts, checked at
// plan time so the server never trims or normalises a value away from config.
var (
	unitMetricUnitRE    = regexp.MustCompile(`^[\p{L}\p{N} _./-]{1,40}$`)
	unitMetricRegionRE  = regexp.MustCompile(`^[a-z]{2}(-[a-z]+)+-\d$`)
	unitMetricCWNameRE  = regexp.MustCompile(`^[\w./#:\- ]{1,255}$`)
	unitMetricStats     = []string{"Sum", "Average", "Maximum", "Minimum", "SampleCount"}
	unitMetricSources   = []string{"csv", "api", "cloudwatch", "datadog", "metronome"}
	unitMetricKinds     = []string{"count", "revenue"}
	unitMetricRollups   = []string{"sum", "avg", "max", "min"}
	unitMetricMeasures  = []string{"revenue", "usage"}
	unitMetricCurrRE    = regexp.MustCompile(`^[A-Z]{3}$`)
	unitMetricConnRE    = regexp.MustCompile(`^mc-[a-z0-9]{10}$`)
	unitMetricUUIDRE    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	unitMetricRollupRE  = regexp.MustCompile(`(?i)\.rollup\s*\(`)
	unitMetricCostDims  = []string{"service", "account", "region", "usage_type", "resource_id", "tag", "vtag", "provider", "ai_model", "ai_developer", "ai_team", "ai_app", "ai_source"}
	unitMetricFilterTyp = types.ListType{ElemType: types.StringType}
)

type unitMetricResource struct {
	client *Client
}

type unitMetricDimensionModel struct {
	Name  types.String `tfsdk:"name"`
	Value types.String `tfsdk:"value"`
}

type unitMetricCloudWatchModel struct {
	Region     types.String               `tfsdk:"region"`
	Namespace  types.String               `tfsdk:"namespace"`
	MetricName types.String               `tfsdk:"metric_name"`
	Stat       types.String               `tfsdk:"stat"`
	Dimensions []unitMetricDimensionModel `tfsdk:"dimensions"`
}

type unitMetricDatadogModel struct {
	ConnectionID types.String `tfsdk:"connection_id"`
	Query        types.String `tfsdk:"query"`
	Rollup       types.String `tfsdk:"rollup"`
}

type unitMetricMetronomeModel struct {
	ConnectionID     types.String   `tfsdk:"connection_id"`
	Measure          types.String   `tfsdk:"measure"`
	BillableMetricID types.String   `tfsdk:"billable_metric_id"`
	CustomerIDs      []types.String `tfsdk:"customer_ids"`
}

type unitMetricScopeModel struct {
	Filters types.Map    `tfsdk:"filters"`
	TagKey  types.String `tfsdk:"tag_key"`
	VtagID  types.String `tfsdk:"vtag_id"`
}

type unitMetricModel struct {
	ID         types.String               `tfsdk:"id"`
	Name       types.String               `tfsdk:"name"`
	Unit       types.String               `tfsdk:"unit"`
	Kind       types.String               `tfsdk:"kind"`
	Currency   types.String               `tfsdk:"currency"`
	Source     types.String               `tfsdk:"source"`
	CloudWatch *unitMetricCloudWatchModel `tfsdk:"cloudwatch"`
	Datadog    *unitMetricDatadogModel    `tfsdk:"datadog"`
	Metronome  *unitMetricMetronomeModel  `tfsdk:"metronome"`
	Scope      *unitMetricScopeModel      `tfsdk:"scope"`
}

func NewUnitMetricResource() resource.Resource { return &unitMetricResource{} }

func (r *unitMetricResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_unit_metric"
}

func (r *unitMetricResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		MarkdownDescription: "A Sightline business metric: a count (cost per order, active user, GB served…) or revenue (money per day, for gross margin). Maps to `POST/PUT/DELETE /api/v1/unit-metrics`. " +
			"Terraform manages the definition only: daily values are pushed with `POST /api/v1/unit-metrics/<id>/points` (JSON or CSV), the `put_unit_metric_points` MCP tool, a CSV upload, a sync in the UI (CloudWatch, Datadog, Metronome) or the daily Datadog / Metronome import. " +
			"Import connections (Datadog metrics keys, Metronome token) are created by an admin in the UI and referenced by id; Terraform never holds those secrets. " +
			"**Destroying this resource deletes the metric, its stored daily values and any dashboard widgets showing it.**",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:            true,
				MarkdownDescription: "Sightline unit metric id (`um-xxxxxxxx`).",
				PlanModifiers:       []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"name": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Display name (1-100 characters, no leading or trailing spaces).",
			},
			"unit": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Singular unit label shown as \"cost per <unit>\", e.g. `order` (1-40 letters, digits, spaces or `_ . / -`). For a revenue metric use the currency code, e.g. `USD`.",
			},
			"kind": schema.StringAttribute{
				Optional:            true,
				Computed:            true,
				Default:             stringdefault.StaticString("count"),
				MarkdownDescription: "`count` (default; cost per unit) or `revenue` (money per day; gross margin = revenue − allocated cost). Changing it keeps stored values.",
			},
			"currency": schema.StringAttribute{
				Optional:            true,
				MarkdownDescription: "Revenue metrics only (required for them): ISO 4217 code in capitals, e.g. `USD`. Must match the cost data's currency for gross margin; Sightline never converts currencies.",
			},
			"source": schema.StringAttribute{
				Required:            true,
				MarkdownDescription: "Where daily values come from: `csv` (uploads), `api` (pushed by a job with an API key), `cloudwatch` (needs the `cloudwatch` block), `datadog` (a Datadog metrics query; needs the `datadog` block) or `metronome` (Metronome revenue or usage; needs the `metronome` block).",
			},
			"datadog": schema.SingleNestedAttribute{
				Optional:            true,
				MarkdownDescription: "Datadog metrics query read daily (GET /api/v1/query; the connection's application key needs only `timeseries_query`). Required when `source` is `datadog`, not allowed otherwise.",
				Attributes: map[string]schema.Attribute{
					"connection_id": schema.StringAttribute{Required: true, MarkdownDescription: "Business metric connection id (`mc-…`, kind datadog), created by an admin in the UI."},
					"query":         schema.StringAttribute{Required: true, MarkdownDescription: "One Datadog metrics query without `.rollup()`, e.g. `sum:shop.orders.completed{env:prod}.as_count()`. Sightline appends `.rollup(<rollup>, 86400)`."},
					"rollup": schema.StringAttribute{
						Optional:            true,
						Computed:            true,
						Default:             stringdefault.StaticString("sum"),
						MarkdownDescription: "Daily rollup: `sum` (default), `avg`, `max` or `min`.",
					},
				},
			},
			"metronome": schema.SingleNestedAttribute{
				Optional:            true,
				MarkdownDescription: "Metronome import (token with the Reader role). Required when `source` is `metronome`, not allowed otherwise.",
				Attributes: map[string]schema.Attribute{
					"connection_id":      schema.StringAttribute{Required: true, MarkdownDescription: "Business metric connection id (`mc-…`, kind metronome)."},
					"measure":            schema.StringAttribute{Required: true, MarkdownDescription: "`revenue` (daily invoice breakdown totals; needs kind `revenue`) or `usage` (one billable metric; needs kind `count`)."},
					"billable_metric_id": schema.StringAttribute{Optional: true, MarkdownDescription: "Lower-case Metronome billable metric UUID; required for `usage`, not allowed for `revenue`."},
					"customer_ids":       schema.ListAttribute{Optional: true, ElementType: types.StringType, MarkdownDescription: "Only these Metronome customers (1-100 lower-case UUIDs). Omit for every customer."},
				},
			},
			"cloudwatch": schema.SingleNestedAttribute{
				Optional:            true,
				MarkdownDescription: "CloudWatch metric to read daily values from (read-only `cloudwatch:GetMetricData` in the Sightline role). Required when `source` is `cloudwatch`, not allowed otherwise. Terraform never triggers a sync.",
				Attributes: map[string]schema.Attribute{
					"region":      schema.StringAttribute{Required: true, MarkdownDescription: "AWS Region, e.g. `eu-west-2`."},
					"namespace":   schema.StringAttribute{Required: true, MarkdownDescription: "Metric namespace, e.g. `AWS/ApplicationELB`."},
					"metric_name": schema.StringAttribute{Required: true, MarkdownDescription: "Metric name, e.g. `RequestCount`."},
					"stat": schema.StringAttribute{
						Optional:            true,
						Computed:            true,
						Default:             stringdefault.StaticString("Sum"),
						MarkdownDescription: "`Sum` (default), `Average`, `Maximum`, `Minimum` or `SampleCount`.",
					},
					"dimensions": schema.ListNestedAttribute{
						Optional:            true,
						MarkdownDescription: "Up to 30 metric dimensions (omit for none).",
						NestedObject: schema.NestedAttributeObject{
							Attributes: map[string]schema.Attribute{
								"name":  schema.StringAttribute{Required: true},
								"value": schema.StringAttribute{Required: true},
							},
						},
					},
				},
			},
			"scope": schema.SingleNestedAttribute{
				Optional:            true,
				MarkdownDescription: "Which cost is divided by the metric. Omit for all cost.",
				Attributes: map[string]schema.Attribute{
					"filters": schema.MapAttribute{
						Optional:            true,
						ElementType:         unitMetricFilterTyp,
						MarkdownDescription: "Exact-match cost filters keyed by `service`, `account`, `region`, `usage_type`, `resource_id`, `tag`, `vtag`, `provider` or the AI spend dimensions `ai_model`, `ai_developer`, `ai_team`, `ai_app`, `ai_source` (same semantics as the cost explorer). Each list: 1-50 unique values.",
					},
					"tag_key": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "Cost allocation tag key; required for a `tag` filter.",
					},
					"vtag_id": schema.StringAttribute{
						Optional:            true,
						MarkdownDescription: "Sightline virtual tag id (e.g. `sightline_virtual_tag.team.id`); required for a `vtag` filter. Must exist.",
					},
				},
			},
		},
	}
}

func (r *unitMetricResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var m unitMetricModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &m)...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(validateUnitMetric(ctx, m)...)
}

func known(s types.String) bool { return !s.IsNull() && !s.IsUnknown() }

func padded(s string) bool { return strings.TrimSpace(s) != s }

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func validateUnitMetric(ctx context.Context, m unitMetricModel) diag.Diagnostics {
	var d diag.Diagnostics
	if known(m.Name) {
		n := m.Name.ValueString()
		if n == "" || padded(n) || len([]rune(n)) > 100 {
			d.AddAttributeError(path.Root("name"), "Invalid name", "1-100 characters, no leading or trailing whitespace.")
		}
	}
	if known(m.Unit) {
		u := m.Unit.ValueString()
		if padded(u) || !unitMetricUnitRE.MatchString(u) {
			d.AddAttributeError(path.Root("unit"), "Invalid unit", "1-40 letters, digits, spaces or _ . / -, no leading or trailing whitespace (e.g. order).")
		}
	}
	kind := "count"
	if known(m.Kind) {
		kind = m.Kind.ValueString()
		if !contains(unitMetricKinds, kind) {
			d.AddAttributeError(path.Root("kind"), "Invalid kind", "Use count or revenue.")
		}
	}
	if !m.Kind.IsUnknown() {
		if kind == "revenue" && m.Currency.IsNull() {
			d.AddAttributeError(path.Root("currency"), "Missing currency", "A revenue metric needs a currency, e.g. USD.")
		}
		if kind == "count" && !m.Currency.IsNull() {
			d.AddAttributeError(path.Root("currency"), "Unexpected currency", "currency only applies to revenue metrics.")
		}
	}
	if known(m.Currency) && !unitMetricCurrRE.MatchString(m.Currency.ValueString()) {
		d.AddAttributeError(path.Root("currency"), "Invalid currency", "A 3-letter ISO 4217 code in capitals, e.g. USD or GBP.")
	}
	if known(m.Source) {
		src := m.Source.ValueString()
		if !contains(unitMetricSources, src) {
			d.AddAttributeError(path.Root("source"), "Invalid source", "Use csv, api, cloudwatch, datadog or metronome.")
		}
		blocks := map[string]bool{"cloudwatch": m.CloudWatch != nil, "datadog": m.Datadog != nil, "metronome": m.Metronome != nil}
		for _, name := range []string{"cloudwatch", "datadog", "metronome"} {
			if src == name && !blocks[name] {
				d.AddAttributeError(path.Root(name), "Missing "+name, "A "+name+" block is required when source is "+name+".")
			} else if src != name && blocks[name] {
				d.AddAttributeError(path.Root(name), "Unexpected "+name, "Only set "+name+" when source is "+name+".")
			}
		}
	}
	if dd := m.Datadog; dd != nil {
		p := path.Root("datadog")
		if known(dd.ConnectionID) && !unitMetricConnRE.MatchString(dd.ConnectionID.ValueString()) {
			d.AddAttributeError(p.AtName("connection_id"), "Invalid connection_id", "A business metric connection id (mc-…).")
		}
		if known(dd.Query) {
			q := dd.Query.ValueString()
			if q == "" || padded(q) || len(q) > 1000 || strings.ContainsAny(q, "\n\r\t") {
				d.AddAttributeError(p.AtName("query"), "Invalid query", "One Datadog metrics query, 1-1000 characters, no leading or trailing whitespace.")
			} else if unitMetricRollupRE.MatchString(q) {
				d.AddAttributeError(p.AtName("query"), "Remove .rollup()", "Sightline appends .rollup(<rollup>, 86400) so values are whole UTC days.")
			}
		}
		if known(dd.Rollup) && !contains(unitMetricRollups, dd.Rollup.ValueString()) {
			d.AddAttributeError(p.AtName("rollup"), "Invalid rollup", "Use sum, avg, max or min.")
		}
	}
	if mt := m.Metronome; mt != nil {
		p := path.Root("metronome")
		if known(mt.ConnectionID) && !unitMetricConnRE.MatchString(mt.ConnectionID.ValueString()) {
			d.AddAttributeError(p.AtName("connection_id"), "Invalid connection_id", "A business metric connection id (mc-…).")
		}
		if known(mt.Measure) {
			ms := mt.Measure.ValueString()
			if !contains(unitMetricMeasures, ms) {
				d.AddAttributeError(p.AtName("measure"), "Invalid measure", "Use revenue or usage.")
			} else if !m.Kind.IsUnknown() && ((ms == "revenue") != (kind == "revenue")) {
				d.AddAttributeError(p.AtName("measure"), "measure and kind disagree", "revenue needs kind = \"revenue\"; usage needs kind = \"count\".")
			}
			if ms == "usage" && mt.BillableMetricID.IsNull() {
				d.AddAttributeError(p.AtName("billable_metric_id"), "Missing billable_metric_id", "Usage needs a Metronome billable metric id.")
			}
			if ms == "revenue" && !mt.BillableMetricID.IsNull() {
				d.AddAttributeError(p.AtName("billable_metric_id"), "Unexpected billable_metric_id", "Only usage reads a billable metric.")
			}
		}
		if known(mt.BillableMetricID) && !unitMetricUUIDRE.MatchString(mt.BillableMetricID.ValueString()) {
			d.AddAttributeError(p.AtName("billable_metric_id"), "Invalid billable_metric_id", "A lower-case UUID.")
		}
		if mt.CustomerIDs != nil {
			if len(mt.CustomerIDs) == 0 || len(mt.CustomerIDs) > 100 {
				d.AddAttributeError(p.AtName("customer_ids"), "Invalid customer_ids", "1-100 ids; omit the attribute for every customer.")
			}
			seen := map[string]bool{}
			for i, c := range mt.CustomerIDs {
				if !known(c) {
					continue
				}
				v := c.ValueString()
				if !unitMetricUUIDRE.MatchString(v) || seen[v] {
					d.AddAttributeError(p.AtName("customer_ids").AtListIndex(i), "Invalid customer id", "Unique lower-case Metronome customer UUIDs.")
				}
				seen[v] = true
			}
		}
	}
	if cw := m.CloudWatch; cw != nil {
		p := path.Root("cloudwatch")
		if known(cw.Region) && !unitMetricRegionRE.MatchString(cw.Region.ValueString()) {
			d.AddAttributeError(p.AtName("region"), "Invalid region", "Use an AWS Region code such as eu-west-2.")
		}
		for name, v := range map[string]types.String{"namespace": cw.Namespace, "metric_name": cw.MetricName} {
			if known(v) && (padded(v.ValueString()) || !unitMetricCWNameRE.MatchString(v.ValueString())) {
				d.AddAttributeError(p.AtName(name), "Invalid "+name, "1-255 letters, digits, spaces or _ . / # : -, no leading or trailing whitespace.")
			}
		}
		if known(cw.Stat) && !contains(unitMetricStats, cw.Stat.ValueString()) {
			d.AddAttributeError(p.AtName("stat"), "Invalid stat", "Use Sum, Average, Maximum, Minimum or SampleCount.")
		}
		if cw.Dimensions != nil && (len(cw.Dimensions) == 0 || len(cw.Dimensions) > 30) {
			d.AddAttributeError(p.AtName("dimensions"), "Invalid dimensions", "1-30 dimensions; omit the attribute for none.")
		}
		for i, dim := range cw.Dimensions {
			if known(dim.Name) && (padded(dim.Name.ValueString()) || !unitMetricCWNameRE.MatchString(dim.Name.ValueString())) {
				d.AddAttributeError(p.AtName("dimensions").AtListIndex(i).AtName("name"), "Invalid dimension name", "1-255 letters, digits, spaces or _ . / # : -.")
			}
			if known(dim.Value) {
				v := dim.Value.ValueString()
				if v == "" || padded(v) || len(v) > 1024 {
					d.AddAttributeError(p.AtName("dimensions").AtListIndex(i).AtName("value"), "Invalid dimension value", "1-1024 characters, no leading or trailing whitespace.")
				}
			}
		}
	}
	if s := m.Scope; s != nil {
		p := path.Root("scope")
		if s.Filters.IsNull() && s.TagKey.IsNull() && s.VtagID.IsNull() {
			d.AddAttributeError(p, "Empty scope", "Omit scope for all cost, or set filters.")
		}
		if known(s.TagKey) {
			k := s.TagKey.ValueString()
			if k == "" || padded(k) || len([]rune(k)) > 128 {
				d.AddAttributeError(p.AtName("tag_key"), "Invalid tag_key", "1-128 characters, no leading or trailing whitespace.")
			}
		}
		if known(s.VtagID) && s.VtagID.ValueString() == "" {
			d.AddAttributeError(p.AtName("vtag_id"), "Invalid vtag_id", "Omit it, or set a virtual tag id.")
		}
		if !s.Filters.IsNull() && !s.Filters.IsUnknown() {
			var filters map[string]types.List
			d.Append(s.Filters.ElementsAs(ctx, &filters, false)...)
			if len(filters) == 0 {
				d.AddAttributeError(p.AtName("filters"), "Empty filters", "Omit filters, or set at least one.")
			}
			for dim, list := range filters {
				fp := p.AtName("filters").AtMapKey(dim)
				if !contains(unitMetricCostDims, dim) {
					d.AddAttributeError(fp, "Unknown cost filter", "Use service, account, region, usage_type, resource_id, tag, vtag, provider, ai_model, ai_developer, ai_team, ai_app or ai_source.")
					continue
				}
				if dim == "tag" && s.TagKey.IsNull() {
					d.AddAttributeError(p.AtName("tag_key"), "Missing tag_key", "tag_key is required for a tag filter.")
				}
				if dim == "vtag" && s.VtagID.IsNull() {
					d.AddAttributeError(p.AtName("vtag_id"), "Missing vtag_id", "vtag_id is required for a vtag filter.")
				}
				if list.IsUnknown() || list.IsNull() {
					continue
				}
				elems := list.Elements()
				if len(elems) == 0 || len(elems) > 50 {
					d.AddAttributeError(fp, "Invalid filter values", "1-50 values.")
				}
				seen := map[string]bool{}
				for _, e := range elems {
					sv, ok := e.(types.String)
					if !ok || !known(sv) {
						continue
					}
					v := sv.ValueString()
					if v == "" || padded(v) || len(v) > 512 || seen[v] {
						d.AddAttributeError(fp, "Invalid filter value", "Values must be unique, non-empty, at most 512 characters, with no leading or trailing whitespace.")
						break
					}
					seen[v] = true
				}
			}
		}
	}
	return d
}

func (r *unitMetricResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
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

func unitMetricToWrite(ctx context.Context, m unitMetricModel) (unitMetricWrite, diag.Diagnostics) {
	var d diag.Diagnostics
	out := unitMetricWrite{Name: m.Name.ValueString(), Unit: m.Unit.ValueString(), Kind: "count", Source: m.Source.ValueString(), Scope: unitMetricScopeWrite{Filters: map[string][]string{}}}
	if known(m.Kind) {
		out.Kind = m.Kind.ValueString()
	}
	if known(m.Currency) {
		out.Currency = m.Currency.ValueString()
	}
	if dd := m.Datadog; dd != nil {
		rollup := "sum"
		if known(dd.Rollup) {
			rollup = dd.Rollup.ValueString()
		}
		out.Datadog = &UnitMetricDatadog{ConnectionID: dd.ConnectionID.ValueString(), Query: dd.Query.ValueString(), Rollup: rollup}
	}
	if mt := m.Metronome; mt != nil {
		x := &UnitMetricMetronome{ConnectionID: mt.ConnectionID.ValueString(), Measure: mt.Measure.ValueString()}
		if known(mt.BillableMetricID) {
			v := mt.BillableMetricID.ValueString()
			x.BillableMetricID = &v
		}
		for _, c := range mt.CustomerIDs {
			x.CustomerIDs = append(x.CustomerIDs, c.ValueString())
		}
		out.Metronome = x
	}
	if cw := m.CloudWatch; cw != nil {
		stat := "Sum"
		if known(cw.Stat) {
			stat = cw.Stat.ValueString()
		}
		dims := make([]UnitMetricDimension, 0, len(cw.Dimensions))
		for _, x := range cw.Dimensions {
			dims = append(dims, UnitMetricDimension{Name: x.Name.ValueString(), Value: x.Value.ValueString()})
		}
		out.CloudWatch = &UnitMetricCloudWatch{Region: cw.Region.ValueString(), Namespace: cw.Namespace.ValueString(), MetricName: cw.MetricName.ValueString(), Dimensions: dims, Stat: stat}
	}
	if s := m.Scope; s != nil {
		if !s.Filters.IsNull() && !s.Filters.IsUnknown() {
			var filters map[string][]string
			d.Append(s.Filters.ElementsAs(ctx, &filters, false)...)
			for k, v := range filters {
				out.Scope.Filters[k] = v
			}
		}
		if known(s.TagKey) {
			out.Scope.TagKey = s.TagKey.ValueString()
		}
		if known(s.VtagID) {
			out.Scope.VtagID = s.VtagID.ValueString()
		}
	}
	return out, d
}

func unitMetricFromAPI(u *UnitMetric) (unitMetricModel, diag.Diagnostics) {
	var d diag.Diagnostics
	kind := u.Kind
	if kind == "" {
		kind = "count"
	}
	m := unitMetricModel{ID: types.StringValue(u.ID), Name: types.StringValue(u.Name), Unit: types.StringValue(u.Unit), Kind: types.StringValue(kind), Currency: types.StringNull(), Source: types.StringValue(u.Source)}
	if u.Currency != nil && *u.Currency != "" {
		m.Currency = types.StringValue(*u.Currency)
	}
	if dd := u.Datadog; dd != nil {
		m.Datadog = &unitMetricDatadogModel{ConnectionID: types.StringValue(dd.ConnectionID), Query: types.StringValue(dd.Query), Rollup: types.StringValue(dd.Rollup)}
	}
	if mt := u.Metronome; mt != nil {
		x := &unitMetricMetronomeModel{ConnectionID: types.StringValue(mt.ConnectionID), Measure: types.StringValue(mt.Measure), BillableMetricID: types.StringNull()}
		if mt.BillableMetricID != nil && *mt.BillableMetricID != "" {
			x.BillableMetricID = types.StringValue(*mt.BillableMetricID)
		}
		for _, c := range mt.CustomerIDs {
			x.CustomerIDs = append(x.CustomerIDs, types.StringValue(c))
		}
		m.Metronome = x
	}
	if cw := u.CloudWatch; cw != nil {
		c := &unitMetricCloudWatchModel{Region: types.StringValue(cw.Region), Namespace: types.StringValue(cw.Namespace), MetricName: types.StringValue(cw.MetricName), Stat: types.StringValue(cw.Stat)}
		for _, x := range cw.Dimensions {
			c.Dimensions = append(c.Dimensions, unitMetricDimensionModel{Name: types.StringValue(x.Name), Value: types.StringValue(x.Value)})
		}
		m.CloudWatch = c
	}
	s := &unitMetricScopeModel{Filters: types.MapNull(unitMetricFilterTyp), TagKey: types.StringNull(), VtagID: types.StringNull()}
	if len(u.Scope.Filters) > 0 {
		keys := make([]string, 0, len(u.Scope.Filters))
		for k := range u.Scope.Filters {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		elems := map[string]attr.Value{}
		for _, k := range keys {
			vals := make([]attr.Value, 0, len(u.Scope.Filters[k]))
			for _, v := range u.Scope.Filters[k] {
				vals = append(vals, types.StringValue(v))
			}
			list, ld := types.ListValue(types.StringType, vals)
			d.Append(ld...)
			elems[k] = list
		}
		fm, md := types.MapValue(unitMetricFilterTyp, elems)
		d.Append(md...)
		s.Filters = fm
	}
	if u.Scope.TagKey != nil && *u.Scope.TagKey != "" {
		s.TagKey = types.StringValue(*u.Scope.TagKey)
	}
	if u.Scope.VtagID != nil && *u.Scope.VtagID != "" {
		s.VtagID = types.StringValue(*u.Scope.VtagID)
	}
	if !s.Filters.IsNull() || !s.TagKey.IsNull() || !s.VtagID.IsNull() {
		m.Scope = s
	}
	return m, d
}

func (r *unitMetricResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan unitMetricModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, diags := unitMetricToWrite(ctx, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	u, err := r.client.CreateUnitMetric(ctx, body)
	if err != nil {
		resp.Diagnostics.AddError("Create unit metric failed", err.Error())
		return
	}
	state, diags := unitMetricFromAPI(u)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *unitMetricResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state unitMetricModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	u, err := r.client.GetUnitMetric(ctx, state.ID.ValueString())
	if err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			resp.State.RemoveResource(ctx)
			return
		}
		resp.Diagnostics.AddError("Read unit metric failed", err.Error())
		return
	}
	next, diags := unitMetricFromAPI(u)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *unitMetricResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan unitMetricModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body, diags := unitMetricToWrite(ctx, plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	u, err := r.client.UpdateUnitMetric(ctx, plan.ID.ValueString(), body)
	if err != nil {
		resp.Diagnostics.AddError("Update unit metric failed", err.Error())
		return
	}
	state, diags := unitMetricFromAPI(u)
	resp.Diagnostics.Append(diags...)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *unitMetricResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state unitMetricModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.DeleteUnitMetric(ctx, state.ID.ValueString()); err != nil {
		if ae, ok := err.(*apiError); ok && ae.Status == 404 {
			return
		}
		resp.Diagnostics.AddError("Delete unit metric failed", err.Error())
	}
}

func (r *unitMetricResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
