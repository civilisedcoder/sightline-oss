package provider

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/types"
)

// MaxFilterChars mirrors the server limit for filter expressions.
const MaxFilterChars = 4000

// FilterValidation is the response of POST /api/v1/filters/validate.
type FilterValidation struct {
	Valid              bool   `json:"valid"`
	Canonical          string `json:"canonical"`
	Branches           int    `json:"branches"`
	UsesClassicFilters bool   `json:"usesClassicFilters"`
	VirtualTagID       string `json:"virtualTagId,omitempty"`
}

// ValidateFilter parses a filter expression on the server without running it
// (any valid key; the server reads nothing and calls no cloud API). Syntax
// errors come back as *apiError with Status 400 and a positioned message.
func (c *Client) ValidateFilter(ctx context.Context, expr string) (*FilterValidation, error) {
	var out FilterValidation
	if err := c.do(ctx, http.MethodPost, "/api/v1/filters/validate", map[string]string{"filter": expr}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// filterCheck is an extra plan-time rule on a valid expression (e.g. virtual
// tag rules need a single AND group); it returns a problem or "".
type filterCheck func(*FilterValidation) string

// validateFilterAtPlan checks a filter expression against the Sightline
// parser during plan, so a typo fails `terraform plan` with the server's
// positioned message instead of failing on apply. Unknown, null and empty
// values are skipped; an unreachable or older server only warns (the
// expression is validated again on apply).
func validateFilterAtPlan(ctx context.Context, client *Client, v types.String, p path.Path, d *diag.Diagnostics, checks ...filterCheck) {
	if v.IsNull() || v.IsUnknown() || v.ValueString() == "" {
		return
	}
	expr := v.ValueString()
	if len(expr) > MaxFilterChars {
		d.AddAttributeError(p, "Filter expression too long", fmt.Sprintf("Filter expressions are limited to %d characters.", MaxFilterChars))
		return
	}
	if client == nil {
		return
	}
	res, err := client.ValidateFilter(ctx, expr)
	if err != nil {
		var ae *apiError
		if errors.As(err, &ae) && ae.Status == http.StatusBadRequest {
			d.AddAttributeError(p, "Invalid filter expression", ae.Message)
			return
		}
		d.AddAttributeWarning(p, "Filter not validated at plan time", fmt.Sprintf("Sightline could not validate the filter during plan (%s). It is validated again when applied.", err.Error()))
		return
	}
	for _, check := range checks {
		if msg := check(res); msg != "" {
			d.AddAttributeError(p, "Invalid filter expression", msg)
			return
		}
	}
}

// singleGroupRule: virtual tag rule filters must be one AND group with no
// virtual tag references (OR across fields means another rule).
func singleGroupRule(res *FilterValidation) string {
	if res.VirtualTagID != "" {
		return "A virtual tag rule filter cannot reference another virtual tag."
	}
	if res.Branches != 1 {
		return "A virtual tag rule filter must be a single AND group (use IN for alternatives, or add another rule with the same value)."
	}
	return ""
}

// paramsHaveFilter reports whether a report params query string carries a
// filter= key (it belongs in the separate `filter` attribute).
func paramsHaveFilter(params string) bool {
	q, err := url.ParseQuery(strings.TrimPrefix(params, "?"))
	if err != nil {
		return false
	}
	_, ok := q["filter"]
	return ok
}
