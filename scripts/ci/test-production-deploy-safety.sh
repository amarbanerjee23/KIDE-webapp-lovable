#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "PR64 production deployment safety failure: $*" >&2
  exit 1
}

workflow=".github/workflows/deploy-production.yml"
auth="scripts/release/validate-deploy-authorization.mjs"
test -s "$workflow" || fail "production deploy workflow is missing"
test -s "$auth" || fail "deployment authorization validator is missing"

grep -q '^name: Deploy production from approved main$' "$workflow" ||
  fail "manual production deploy workflow identity drift"
grep -q '^  workflow_dispatch:$' "$workflow" ||
  fail "production deployment must be manually dispatched"
! grep -Eq '^  (push|pull_request|schedule):' "$workflow" ||
  fail "production deployment must not run automatically"
grep -q 'environment: production' "$workflow" ||
  fail "production deployment must use protected GitHub environment"
grep -q 'id-token: write' "$workflow" ||
  fail "production deployment must authenticate using short-lived credentials"
grep -Eq 'google-github-actions/auth@[0-9a-f]{40}([[:space:]]|$)' "$workflow" ||
  fail "production deployment must use Workload Identity Federation"
grep -q 'GCP_WORKLOAD_IDENTITY_PROVIDER' "$workflow" ||
  fail "production workload identity provider is not required"
grep -q 'GCP_PRODUCTION_SERVICE_ACCOUNT' "$workflow" ||
  fail "production service identity is not required"
grep -q 'validate-deploy-authorization.mjs' "$workflow" ||
  fail "production deployment must validate exact main CI"
grep -q 'gcloud builds submit' "$workflow" ||
  fail "production rollout must use canonical Cloud Build"
grep -Fq 'COMMIT_SHA=$GITHUB_SHA' "$workflow" ||
  fail "Cloud Build must receive exact source commit built-in"
grep -Fq '_REQUIRE_AUTH=true' "$workflow" ||
  fail "production deployment must require auth"
grep -Fq '_BOOTSTRAP_CLOUD_SQL=true' "$workflow" ||
  fail "production deployment must require Cloud SQL bootstrap"
grep -q 'qualify-live-deployment.sh' "$workflow" ||
  fail "production deployment must verify revision provenance"
grep -Fq 'verified-production-deploy-' "$workflow" ||
  fail "deployment evidence artifact is required"

qualification_workflow=".github/workflows/production-qualification.yml"
grep -q 'GCP_CLOUD_SQL_INSTANCE' "$qualification_workflow" ||
  fail "production qualification must target the same Cloud SQL instance"
grep -q 'GCP_ARTIFACT_REPOSITORY' "$qualification_workflow" ||
  fail "production qualification must target the same Artifact Registry repository"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sha="$(git rev-parse HEAD)"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "test checkout must have full SHA"

cat >"$tmp/good.json" <<JSON
{"workflow_runs":[
  {"name":"CI","head_branch":"main","head_sha":"$sha","event":"push","status":"completed","conclusion":"success"},
  {"name":"CI","head_branch":"feature","head_sha":"$sha","event":"pull_request","status":"completed","conclusion":"success"}
]}
JSON
cat >"$tmp/pr-only.json" <<JSON
{"workflow_runs":[
  {"name":"CI","head_branch":"feature","head_sha":"$sha","event":"pull_request","status":"completed","conclusion":"success"}
]}
JSON
cat >"$tmp/failed.json" <<JSON
{"workflow_runs":[
  {"name":"CI","head_branch":"main","head_sha":"$sha","event":"push","status":"completed","conclusion":"failure"}
]}
JSON

test_authorize() {
  env GITHUB_REF="${TEST_REF:-refs/heads/main}" \
    GITHUB_SHA="${TEST_HEAD_SHA:-$sha}" \
    CURRENT_MAIN_SHA="${TEST_MAIN_SHA:-$sha}" \
    EXPECTED_COMMIT_SHA="${TEST_EXPECTED_SHA-$sha}" \
    DEPLOY_CONFIRMATION="${TEST_CONFIRMATION-DEPLOY $sha}" \
    node "$auth" "$1"
}

test_authorize "$tmp/good.json" >"$tmp/ok.out" ||
  fail "valid authorization should pass"

if TEST_REF=refs/heads/release/pr64 test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "feature branch was accepted"
fi
if TEST_EXPECTED_SHA=0000000000000000000000000000000000000000 test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "stale expected commit was accepted"
fi
if TEST_EXPECTED_SHA="" test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "missing expected SHA was accepted"
fi
grep -Fq 'expected_commit_sha must be exactly 40 lowercase hexadecimal characters (received 0)' "$tmp/out" ||
  fail "missing SHA diagnostic must identify expected_commit_sha"
grep -Fq "Enter current main SHA: $sha" "$tmp/out" ||
  fail "diagnostic must contain the full current main SHA"

if TEST_EXPECTED_SHA="${sha:0:7}" test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "short expected SHA was accepted"
fi
grep -Fq '(received 7)' "$tmp/out" ||
  fail "short SHA diagnostic must indicate received length"

if TEST_EXPECTED_SHA="${sha^^}" test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "uppercase expected SHA was accepted"
fi
grep -Fq 'expected_commit_sha must be exactly 40 lowercase hexadecimal characters' "$tmp/out" ||
  fail "uppercase SHA diagnostic missing"

if TEST_EXPECTED_SHA=" $sha " test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "whitespace-padded expected SHA was accepted"
fi
grep -Fq '(received 42)' "$tmp/out" ||
  fail "whitespace SHA diagnostic missing"

if TEST_CONFIRMATION="DEPLOY ${sha:0:7}" test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "short confirmation was accepted"
fi
grep -Fq "confirmation must be exactly: DEPLOY $sha" "$tmp/out" ||
  fail "confirmation correction must provide the exact required value"
if TEST_MAIN_SHA=0000000000000000000000000000000000000000 test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "stale main commit was accepted"
fi
if TEST_HEAD_SHA=0000000000000000000000000000000000000000 test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "stale dispatched commit was accepted"
fi
if TEST_CONFIRMATION='DEPLOY wrong' test_authorize "$tmp/good.json" >"$tmp/out" 2>&1; then
  fail "invalid operator confirmation was accepted"
fi
if test_authorize "$tmp/pr-only.json" >"$tmp/out" 2>&1; then
  fail "PR-only CI was accepted as post-merge main CI"
fi
if test_authorize "$tmp/failed.json" >"$tmp/out" 2>&1; then
  fail "failed main CI was accepted"
fi

echo "PR64 exact-main production deployment authorization validated."
