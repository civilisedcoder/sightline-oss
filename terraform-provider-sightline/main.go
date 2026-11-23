// Terraform provider for Sightline FinOps-as-code (saved reports + virtual tags).
package main

import (
	"context"
	"flag"
	"log"

	"github.com/civilisedcoder/sightline-oss/terraform-provider-sightline/internal/provider"
	"github.com/hashicorp/terraform-plugin-framework/providerserver"
)

// goreleaser / Terraform Registry override these at build time via -X ldflags.
var (
	version = "dev"
	commit  = "unknown"
)

func main() {
	var debug bool
	flag.BoolVar(&debug, "debug", false, "run with delve support")
	flag.Parse()

	opts := providerserver.ServeOpts{
		Address: "registry.terraform.io/civilisedcoder/sightline",
		Debug:   debug,
	}
	if err := providerserver.Serve(context.Background(), provider.New(version), opts); err != nil {
		log.Fatal(err)
	}
}
