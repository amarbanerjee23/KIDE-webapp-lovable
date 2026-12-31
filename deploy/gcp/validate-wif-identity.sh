#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "GCP WIF PREFLIGHT FAILED: $*" >&2
  exit 1
}

project_id="${GCP_PROJECT_ID:-}"
provider="${GCP_WORKLOAD_IDENTITY_PROVIDER:-}"
service_account="${GCP_SERVICE_ACCOUNT:-}"

[[ -n "$project_id" ]] ||
  fail "GCP_PROJECT_ID is required and must not be empty."
[[ "$project_id" != *[[:space:]]* ]] ||
  fail "GCP_PROJECT_ID must not contain leading, trailing, or embedded whitespace."

expected_provider_format="projects/<project_number>/locations/global/workloadIdentityPools/<pool_id>/providers/<provider_id>"
provider_regex='^projects/[0-9]+/locations/global/workloadIdentityPools/[A-Za-z0-9_-]+/providers/[A-Za-z0-9_-]+$'

[[ -n "$provider" ]] ||
  fail "GCP_WORKLOAD_IDENTITY_PROVIDER is required. Expected full resource name: ${expected_provider_format}."
[[ "$provider" != *[[:space:]]* ]] ||
  fail "GCP_WORKLOAD_IDENTITY_PROVIDER must not contain leading, trailing, or embedded whitespace (including newlines). Expected full resource name: ${expected_provider_format}."
[[ "$provider" =~ $provider_regex ]] ||
  fail "GCP_WORKLOAD_IDENTITY_PROVIDER must be the full Workload Identity Provider resource name using a numeric project number without a URL prefix. Expected: ${expected_provider_format}."

service_account_regex='^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'

[[ -n "$service_account" ]] ||
  fail "GCP_SERVICE_ACCOUNT is required and must be a valid service account email address."
[[ "$service_account" != *[[:space:]]* ]] ||
  fail "GCP_SERVICE_ACCOUNT must not contain leading, trailing, or embedded whitespace (including newlines)."
[[ "$service_account" =~ $service_account_regex ]] ||
  fail "GCP_SERVICE_ACCOUNT must be a valid email address (for example, <name>@<project_id>.iam.gserviceaccount.com)."

echo "Validated GCP Workload Identity Federation preflight configuration."
