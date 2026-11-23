package provider

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Client talks to Sightline's public /api/v1 surface with a scoped API key.
type Client struct {
	BaseURL    string
	APIKey     string
	HTTPClient *http.Client
	UserAgent  string
}

func NewClient(baseURL, apiKey, userAgent string) *Client {
	return &Client{
		BaseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		APIKey:     apiKey,
		HTTPClient: &http.Client{Timeout: 30 * time.Second},
		UserAgent:  userAgent,
	}
}

type apiError struct {
	Status  int
	Message string
	Body    string
}

func (e *apiError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("sightline API %d: %s", e.Status, e.Message)
	}
	return fmt.Sprintf("sightline API %d: %s", e.Status, e.Body)
}

func (c *Client) do(ctx context.Context, method, path string, in any, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.APIKey)
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.UserAgent != "" {
		req.Header.Set("User-Agent", c.UserAgent)
	}
	res, err := c.HTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		msg := ""
		var parsed map[string]any
		if json.Unmarshal(raw, &parsed) == nil {
			if e, ok := parsed["error"].(string); ok {
				msg = e
			} else if e, ok := parsed["message"].(string); ok {
				msg = e
			}
		}
		return &apiError{Status: res.StatusCode, Message: msg, Body: string(raw)}
	}
	if out == nil || res.StatusCode == http.StatusNoContent || len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// --- Reports ----------------------------------------------------------------

type ReportRange struct {
	Kind  string `json:"kind"`
	Days  *int   `json:"days,omitempty"`
	Start string `json:"start,omitempty"`
	End   string `json:"end,omitempty"`
}

type ReportSchedule struct {
	Frequency  string   `json:"frequency"`
	Weekday    *int     `json:"weekday,omitempty"`
	DayOfMonth *int     `json:"dayOfMonth,omitempty"`
	ChannelIDs []string `json:"channelIds,omitempty"`
	AttachPDF  *bool    `json:"attachPdf,omitempty"`
}

type Report struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Params      string          `json:"params"`
	Filter      string          `json:"filter,omitempty"`
	Range       ReportRange     `json:"range"`
	Chart       string          `json:"chart"`
	Folder      string          `json:"folder,omitempty"`
	Forecast    bool            `json:"forecast"`
	Schedule    *ReportSchedule `json:"schedule,omitempty"`
	UpdatedAt   string          `json:"updatedAt"`
}

type reportWrite struct {
	Name        string          `json:"name"`
	Description *string         `json:"description,omitempty"`
	Params      string          `json:"params"`
	Filter      *string         `json:"filter,omitempty"`
	Range       ReportRange     `json:"range"`
	Chart       string          `json:"chart"`
	Folder      *string         `json:"folder,omitempty"`
	Forecast    bool            `json:"forecast"`
	Schedule    *ReportSchedule `json:"schedule,omitempty"`
}

func (c *Client) CreateReport(ctx context.Context, body reportWrite) (*Report, error) {
	var out struct {
		Report Report `json:"report"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/reports", body, &out); err != nil {
		return nil, err
	}
	return &out.Report, nil
}

func (c *Client) GetReport(ctx context.Context, id string) (*Report, error) {
	var out struct {
		Report Report `json:"report"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/reports/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Report, nil
}

func (c *Client) UpdateReport(ctx context.Context, id string, body reportWrite) (*Report, error) {
	var out struct {
		Report Report `json:"report"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/reports/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Report, nil
}

func (c *Client) DeleteReport(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/reports/"+id, nil, nil)
}

// --- Virtual tags -----------------------------------------------------------

type VtagCondition struct {
	Dim    string   `json:"dim"`
	TagKey string   `json:"tagKey,omitempty"`
	Op     string   `json:"op"`
	Values []string `json:"values"`
}

type VtagRule struct {
	ID         string          `json:"id,omitempty"`
	Value      string          `json:"value"`
	Conditions []VtagCondition `json:"conditions,omitempty"`
	// Filter is the rule written as a filter expression (one AND group); the
	// server compiles it into Conditions and returns both.
	Filter string `json:"filter,omitempty"`
}

type VirtualTag struct {
	ID            string     `json:"id"`
	Key           string     `json:"key"`
	Description   string     `json:"description,omitempty"`
	DefaultValue  string     `json:"defaultValue"`
	Backfill      bool       `json:"backfill"`
	EffectiveFrom string     `json:"effectiveFrom,omitempty"`
	Rules         []VtagRule `json:"rules"`
	UpdatedAt     string     `json:"updatedAt"`
}

type virtualTagWrite struct {
	Key           string     `json:"key"`
	Description   *string    `json:"description,omitempty"`
	DefaultValue  string     `json:"defaultValue"`
	Backfill      bool       `json:"backfill"`
	EffectiveFrom string     `json:"effectiveFrom,omitempty"`
	Rules         []VtagRule `json:"rules"`
}

func (c *Client) CreateVirtualTag(ctx context.Context, body virtualTagWrite) (*VirtualTag, error) {
	var out struct {
		VirtualTag VirtualTag `json:"virtualTag"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/virtual-tags", body, &out); err != nil {
		return nil, err
	}
	return &out.VirtualTag, nil
}

func (c *Client) GetVirtualTag(ctx context.Context, id string) (*VirtualTag, error) {
	var out struct {
		VirtualTag VirtualTag `json:"virtualTag"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/virtual-tags/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.VirtualTag, nil
}

func (c *Client) UpdateVirtualTag(ctx context.Context, id string, body virtualTagWrite) (*VirtualTag, error) {
	var out struct {
		VirtualTag VirtualTag `json:"virtualTag"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/virtual-tags/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.VirtualTag, nil
}

func (c *Client) DeleteVirtualTag(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/virtual-tags/"+id, nil, nil)
}

func (c *Client) Me(ctx context.Context) error {
	return c.do(ctx, http.MethodGet, "/api/v1/me", nil, &map[string]any{})
}

// --- Budgets ----------------------------------------------------------------

type BudgetScope struct {
	Kind   string   `json:"kind"`
	Values []string `json:"values"`
	TagKey string   `json:"tagKey,omitempty"`
	VtagID string   `json:"vtagId,omitempty"`
	// Expression is the filter expression for kind "filter".
	Expression string `json:"expression,omitempty"`
}

type Budget struct {
	ID           string      `json:"id"`
	Name         string      `json:"name"`
	Amount       float64     `json:"amount"`
	AlertPercent float64     `json:"alertPercent"`
	Scope        BudgetScope `json:"scope"`
	CreatedAt    string      `json:"createdAt"`
}

type budgetWrite struct {
	Name         string      `json:"name"`
	Amount       float64     `json:"amount"`
	AlertPercent float64     `json:"alertPercent"`
	Scope        BudgetScope `json:"scope"`
}

func (c *Client) CreateBudget(ctx context.Context, body budgetWrite) (*Budget, error) {
	var out struct {
		Budget Budget `json:"budget"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/budgets", body, &out); err != nil {
		return nil, err
	}
	return &out.Budget, nil
}

func (c *Client) GetBudget(ctx context.Context, id string) (*Budget, error) {
	var out struct {
		Budget Budget `json:"budget"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/budgets/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Budget, nil
}

func (c *Client) UpdateBudget(ctx context.Context, id string, body budgetWrite) (*Budget, error) {
	var out struct {
		Budget Budget `json:"budget"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/budgets/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Budget, nil
}

func (c *Client) DeleteBudget(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/budgets/"+id, nil, nil)
}

// --- Dashboards -------------------------------------------------------------

type DashboardWidget struct {
	Kind     string `json:"kind"`
	ReportID string `json:"reportId,omitempty"`
	MetricID string `json:"metricId,omitempty"`
	PolicyID string `json:"policyId,omitempty"`
}

type Dashboard struct {
	ID        string            `json:"id"`
	Name      string            `json:"name"`
	Widgets   []DashboardWidget `json:"widgets"`
	UpdatedAt string            `json:"updatedAt"`
}

type dashboardWrite struct {
	Name    string            `json:"name"`
	Widgets []DashboardWidget `json:"widgets"`
}

func (c *Client) CreateDashboard(ctx context.Context, body dashboardWrite) (*Dashboard, error) {
	var out struct {
		Dashboard Dashboard `json:"dashboard"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/dashboards", body, &out); err != nil {
		return nil, err
	}
	return &out.Dashboard, nil
}

func (c *Client) GetDashboard(ctx context.Context, id string) (*Dashboard, error) {
	var out struct {
		Dashboard Dashboard `json:"dashboard"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/dashboards/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Dashboard, nil
}

func (c *Client) UpdateDashboard(ctx context.Context, id string, body dashboardWrite) (*Dashboard, error) {
	var out struct {
		Dashboard Dashboard `json:"dashboard"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/dashboards/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Dashboard, nil
}

func (c *Client) DeleteDashboard(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/dashboards/"+id, nil, nil)
}

// --- Notifications (channels + routing rules) --------------------------------

// NotificationChannelEmailSMTP is the non-secret SMTP view (password never returned).
type NotificationChannelEmailSMTP struct {
	Host   string `json:"host"`
	Port   int64  `json:"port"`
	Secure bool   `json:"secure"`
	User   string `json:"user,omitempty"`
}

// NotificationChannelEmail is the non-secret email view.
type NotificationChannelEmail struct {
	Transport string                        `json:"transport"`
	From      string                        `json:"from"`
	To        []string                      `json:"to"`
	SesRegion string                        `json:"sesRegion,omitempty"`
	SMTP      *NotificationChannelEmailSMTP `json:"smtp,omitempty"`
}

// NotificationChannel is the public channel view: no URLs, signing secrets or SMTP passwords.
type NotificationChannel struct {
	ID      string                    `json:"id"`
	Name    string                    `json:"name"`
	Kind    string                    `json:"kind"`
	Enabled bool                      `json:"enabled"`
	Email   *NotificationChannelEmail `json:"email,omitempty"`
}

type NotificationRule struct {
	ID         string   `json:"id"`
	Event      string   `json:"event"`
	ChannelIDs []string `json:"channelIds"`
	MinAmount  *float64 `json:"minAmount"`
	Severities []string `json:"severities"`
}

type notificationRuleWrite struct {
	Event      string   `json:"event"`
	ChannelIDs []string `json:"channelIds"`
	MinAmount  *float64 `json:"minAmount,omitempty"`
	Severities []string `json:"severities,omitempty"`
}

// notificationChannelWrite is the create/update body. Secret fields are omitempty
// so an update that omits them keeps the sealed server-side values.
type notificationChannelWrite struct {
	Name          string                         `json:"name"`
	Kind          string                         `json:"kind"`
	Enabled       *bool                          `json:"enabled,omitempty"`
	URL           string                         `json:"url,omitempty"`
	SigningSecret string                         `json:"signingSecret,omitempty"`
	Email         *notificationChannelEmailWrite `json:"email,omitempty"`
}

type notificationChannelEmailWrite struct {
	Transport string                             `json:"transport"`
	From      string                             `json:"from"`
	To        []string                           `json:"to"`
	SesRegion string                             `json:"sesRegion,omitempty"`
	SMTP      *notificationChannelEmailSMTPWrite `json:"smtp,omitempty"`
}

type notificationChannelEmailSMTPWrite struct {
	Host     string `json:"host"`
	Port     int64  `json:"port"`
	Secure   bool   `json:"secure"`
	User     string `json:"user,omitempty"`
	Password string `json:"password,omitempty"`
}

func (c *Client) ListNotificationChannels(ctx context.Context) ([]NotificationChannel, error) {
	var out struct {
		Channels []NotificationChannel `json:"channels"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/notification-channels", nil, &out); err != nil {
		return nil, err
	}
	return out.Channels, nil
}

func (c *Client) GetNotificationChannel(ctx context.Context, id string) (*NotificationChannel, error) {
	var out struct {
		Channel NotificationChannel `json:"channel"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/notification-channels/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Channel, nil
}

func (c *Client) CreateNotificationChannel(ctx context.Context, body notificationChannelWrite) (*NotificationChannel, error) {
	var out struct {
		Channel NotificationChannel `json:"channel"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/notification-channels", body, &out); err != nil {
		return nil, err
	}
	return &out.Channel, nil
}

func (c *Client) UpdateNotificationChannel(ctx context.Context, id string, body notificationChannelWrite) (*NotificationChannel, error) {
	var out struct {
		Channel NotificationChannel `json:"channel"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/notification-channels/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Channel, nil
}

func (c *Client) DeleteNotificationChannel(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/notification-channels/"+id, nil, nil)
}

func (c *Client) CreateNotificationRule(ctx context.Context, body notificationRuleWrite) (*NotificationRule, error) {
	var out struct {
		Rule NotificationRule `json:"rule"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/notification-rules", body, &out); err != nil {
		return nil, err
	}
	return &out.Rule, nil
}

func (c *Client) GetNotificationRule(ctx context.Context, id string) (*NotificationRule, error) {
	var out struct {
		Rule NotificationRule `json:"rule"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/notification-rules/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Rule, nil
}

func (c *Client) UpdateNotificationRule(ctx context.Context, id string, body notificationRuleWrite) (*NotificationRule, error) {
	var out struct {
		Rule NotificationRule `json:"rule"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/notification-rules/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Rule, nil
}

func (c *Client) DeleteNotificationRule(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/notification-rules/"+id, nil, nil)
}

// --- Custom providers -------------------------------------------------------

// CustomProviderMonth summarises one imported month (read-only; imports stay API/UI-managed).
type CustomProviderMonth struct {
	Lines      int     `json:"lines"`
	Billed     float64 `json:"billed"`
	Effective  float64 `json:"effective"`
	ImportID   string  `json:"importId"`
	ImportedAt string  `json:"importedAt"`
}

type CustomProvider struct {
	ID          string                         `json:"id"`
	Name        string                         `json:"name"`
	Currency    string                         `json:"currency"`
	Description *string                        `json:"description"`
	CreatedAt   string                         `json:"createdAt"`
	UpdatedAt   string                         `json:"updatedAt"`
	Months      map[string]CustomProviderMonth `json:"months"`
}

// customProviderWrite always sends description: "" clears it on the server,
// so removing it from Terraform config removes it in Sightline too.
type customProviderWrite struct {
	Name        string `json:"name"`
	Currency    string `json:"currency"`
	Description string `json:"description"`
}

func (c *Client) ListCustomProviders(ctx context.Context) ([]CustomProvider, error) {
	var out struct {
		Providers []CustomProvider `json:"providers"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/custom-providers", nil, &out); err != nil {
		return nil, err
	}
	return out.Providers, nil
}

func (c *Client) CreateCustomProvider(ctx context.Context, body customProviderWrite) (*CustomProvider, error) {
	var out struct {
		Provider CustomProvider `json:"provider"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/custom-providers", body, &out); err != nil {
		return nil, err
	}
	return &out.Provider, nil
}

func (c *Client) GetCustomProvider(ctx context.Context, id string) (*CustomProvider, error) {
	var out struct {
		Provider CustomProvider `json:"provider"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/custom-providers/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Provider, nil
}

func (c *Client) UpdateCustomProvider(ctx context.Context, id string, body customProviderWrite) (*CustomProvider, error) {
	var out struct {
		Provider CustomProvider `json:"provider"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/custom-providers/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Provider, nil
}

func (c *Client) DeleteCustomProvider(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/custom-providers/"+id, nil, nil)
}

// --- Unit metrics -----------------------------------------------------------

type UnitMetricDimension struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type UnitMetricCloudWatch struct {
	Region     string                `json:"region"`
	Namespace  string                `json:"namespace"`
	MetricName string                `json:"metricName"`
	Dimensions []UnitMetricDimension `json:"dimensions"`
	Stat       string                `json:"stat"`
}

type UnitMetricScope struct {
	Filters map[string][]string `json:"filters"`
	TagKey  *string             `json:"tagKey"`
	VtagID  *string             `json:"vtagId"`
}

// UnitMetricPoints summarises stored daily values (read-only; values are pushed via the API/UI, not Terraform).
type UnitMetricPoints struct {
	Count     int     `json:"count"`
	FirstDate *string `json:"firstDate"`
	LastDate  *string `json:"lastDate"`
}

// UnitMetricDatadog is a Datadog metrics query read daily through a business metric connection.
type UnitMetricDatadog struct {
	ConnectionID string `json:"connectionId"`
	Query        string `json:"query"`
	Rollup       string `json:"rollup"`
}

// UnitMetricMetronome is Metronome invoice revenue or billable-metric usage.
type UnitMetricMetronome struct {
	ConnectionID     string   `json:"connectionId"`
	Measure          string   `json:"measure"`
	BillableMetricID *string  `json:"billableMetricId,omitempty"`
	CustomerIDs      []string `json:"customerIds,omitempty"`
}

type UnitMetric struct {
	ID         string                `json:"id"`
	Name       string                `json:"name"`
	Unit       string                `json:"unit"`
	Kind       string                `json:"kind"`
	Currency   *string               `json:"currency"`
	Source     string                `json:"source"`
	CloudWatch *UnitMetricCloudWatch `json:"cloudwatch"`
	Datadog    *UnitMetricDatadog    `json:"datadog"`
	Metronome  *UnitMetricMetronome  `json:"metronome"`
	Scope      UnitMetricScope       `json:"scope"`
	UpdatedAt  string                `json:"updatedAt"`
	Points     UnitMetricPoints      `json:"points"`
}

type unitMetricScopeWrite struct {
	Filters map[string][]string `json:"filters"`
	TagKey  string              `json:"tagKey,omitempty"`
	VtagID  string              `json:"vtagId,omitempty"`
}

// unitMetricWrite is the full-replace create/update body.
type unitMetricWrite struct {
	Name       string                `json:"name"`
	Unit       string                `json:"unit"`
	Kind       string                `json:"kind,omitempty"`
	Currency   string                `json:"currency,omitempty"`
	Source     string                `json:"source"`
	CloudWatch *UnitMetricCloudWatch `json:"cloudwatch,omitempty"`
	Datadog    *UnitMetricDatadog    `json:"datadog,omitempty"`
	Metronome  *UnitMetricMetronome  `json:"metronome,omitempty"`
	Scope      unitMetricScopeWrite  `json:"scope"`
}

func (c *Client) ListUnitMetrics(ctx context.Context) ([]UnitMetric, error) {
	var out struct {
		Metrics []UnitMetric `json:"metrics"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/unit-metrics", nil, &out); err != nil {
		return nil, err
	}
	return out.Metrics, nil
}

func (c *Client) CreateUnitMetric(ctx context.Context, body unitMetricWrite) (*UnitMetric, error) {
	var out struct {
		Metric UnitMetric `json:"metric"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v1/unit-metrics", body, &out); err != nil {
		return nil, err
	}
	return &out.Metric, nil
}

func (c *Client) GetUnitMetric(ctx context.Context, id string) (*UnitMetric, error) {
	var out struct {
		Metric UnitMetric `json:"metric"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/unit-metrics/"+id, nil, &out); err != nil {
		return nil, err
	}
	return &out.Metric, nil
}

func (c *Client) UpdateUnitMetric(ctx context.Context, id string, body unitMetricWrite) (*UnitMetric, error) {
	var out struct {
		Metric UnitMetric `json:"metric"`
	}
	if err := c.do(ctx, http.MethodPut, "/api/v1/unit-metrics/"+id, body, &out); err != nil {
		return nil, err
	}
	return &out.Metric, nil
}

func (c *Client) DeleteUnitMetric(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/api/v1/unit-metrics/"+id, nil, nil)
}
