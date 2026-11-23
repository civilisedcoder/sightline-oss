package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func providerRoot(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("getcwd: %v", err)
	}
	if _, err := os.Stat(filepath.Join(wd, "terraform-registry-manifest.json")); err == nil {
		return wd
	}
	t.Fatalf("terraform-registry-manifest.json not found from %s (run go test from terraform-provider-sightline/)", wd)
	return ""
}

func TestRegistryManifest(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(filepath.Join(providerRoot(t), "terraform-registry-manifest.json"))
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	var manifest struct {
		Version  int `json:"version"`
		Metadata struct {
			ProtocolVersions []string `json:"protocol_versions"`
		} `json:"metadata"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("manifest is not valid JSON: %v", err)
	}
	if manifest.Version != 1 {
		t.Errorf("manifest version: got %d, want 1 (this is the file format, not the provider version)", manifest.Version)
	}
	found := false
	for _, v := range manifest.Metadata.ProtocolVersions {
		if v == "6.0" {
			found = true
		}
	}
	if !found {
		t.Errorf("protocol_versions = %v, want to include 6.0 (terraform-plugin-framework default)", manifest.Metadata.ProtocolVersions)
	}
	if strings.Contains(string(raw), ",\n}") || strings.Contains(string(raw), ", }") {
		t.Error("manifest must not contain trailing commas (Registry rejects them)")
	}
}

func TestGoreleaserConfig(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(filepath.Join(providerRoot(t), ".goreleaser.yml"))
	if err != nil {
		t.Fatalf("read .goreleaser.yml: %v", err)
	}
	cfg := string(raw)
	for _, want := range []string{
		"project_name: terraform-provider-sightline",
		"CGO_ENABLED=0",
		"-X main.version={{ .Env.PROVIDER_VERSION }}",
		"-X main.commit={{ .Commit }}",
		"binary: \"{{ .ProjectName }}_v{{ .Env.PROVIDER_VERSION }}\"",
		"{{ .ProjectName }}_{{ .Env.PROVIDER_VERSION }}_{{ .Os }}_{{ .Arch }}",
		"terraform-registry-manifest.json",
		"{{ .ProjectName }}_{{ .Env.PROVIDER_VERSION }}_manifest.json",
		"{{ .ProjectName }}_{{ .Env.PROVIDER_VERSION }}_SHA256SUMS",
		"algorithm: sha256",
		"artifacts: checksum",
		"--batch",
		"{{ .Env.GPG_FINGERPRINT }}",
		"--detach-sign",
	} {
		if !strings.Contains(cfg, want) {
			t.Errorf(".goreleaser.yml missing %q", want)
		}
	}
	if strings.Contains(cfg, "BEGIN PGP") || strings.Contains(cfg, "PRIVATE KEY") {
		t.Error(".goreleaser.yml must not contain a signing key")
	}
}

func TestReleaseWorkflow(t *testing.T) {
	t.Parallel()
	path := filepath.Join(providerRoot(t), "..", ".github", "workflows", "release-terraform-provider.yml")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("release workflow is not part of the Community repo: %v", err)
	}
	wf := string(raw)
	for _, want := range []string{
		"terraform-provider-sightline/v*",
		"contents: write",
		"workdir: terraform-provider-sightline",
		"release --clean --skip=sign",
		"secrets.GPG_PRIVATE_KEY",
		"secrets.PASSPHRASE",
		"PROVIDER_VERSION: ${{ steps.tag.outputs.version_bare }}",
		"go-version-file: terraform-provider-sightline/go.mod",
	} {
		if !strings.Contains(wf, want) {
			t.Errorf("release workflow missing %q", want)
		}
	}
	if strings.Contains(wf, "BEGIN PGP") || strings.Contains(wf, "BEGIN OPENSSH") {
		t.Error("workflow must not embed a private key")
	}
	// A tag trigger of plain "v*" would collide with future product tags.
	if strings.Contains(wf, "- \"v*\"") || strings.Contains(wf, "- 'v*'") {
		t.Error("workflow should trigger on terraform-provider-sightline/v* tags, not unprefixed v*")
	}
}

func TestDefaultVersion(t *testing.T) {
	t.Parallel()
	if version != "dev" {
		t.Errorf("default version = %q, want %q (goreleaser overrides this via -X main.version)", version, "dev")
	}
	if commit != "unknown" {
		t.Errorf("default commit = %q, want %q (goreleaser overrides this via -X main.commit)", commit, "unknown")
	}
}
