# Infrastructure

AWS account `568060381530`, region `eu-west-2`, everything named `spt-*`.

- `bootstrap/`: state bucket and GitHub OIDC roles. Local state, applied once by hand.
- `.` (this dir): DynamoDB, Lambdas, Scheduler, Backup, SSM params, S3 + CloudFront, budget. Applied by `.github/workflows/deploy.yml`.
- `cloudfront/rewrite.js`: viewer-request function mapping clean URLs to export files. Test with `node --test terraform/cloudfront/`.

Terraform >= 1.10 is required (S3 native locking). CI pins 1.11.4.

## 1. Bootstrap (once)

```sh
export AWS_PROFILE=default
aws sts get-caller-identity --query Account --output text   # must print 568060381530

# Does the account already have a GitHub OIDC provider?
aws iam list-open-id-connect-providers | grep token.actions.githubusercontent.com

cd terraform/bootstrap
terraform init
terraform apply                                  # if the grep above found nothing
terraform apply -var create_oidc_provider=false  # if it found one
```

`terraform.tfstate` stays in `terraform/bootstrap/` and is gitignored, so keep a copy somewhere safe.
The state bucket has `prevent_destroy`.

## 2. GitHub repository variables

Settings → Secrets and variables → Actions → **Variables**:

| Variable              | Value                                  |
| --------------------- | -------------------------------------- |
| `TF_STATE_BUCKET`     | `terraform output -raw state_bucket`    |
| `AWS_DEPLOY_ROLE_ARN` | `terraform output -raw deploy_role_arn` |
| `AWS_PLAN_ROLE_ARN`   | `terraform output -raw plan_role_arn`   |
| `AWS_REGION`          | `eu-west-2`                            |

The deploy role trusts only pushes to `main`; the plan role trusts only `pull_request` runs.
Fork PRs get no OIDC token, so the plan job is skipped for them.

## 3. First deploy

Push to `main` (or run the Deploy workflow by hand). The first apply creates the SSM params with the value `CHANGE_ME`.
Then set the real values (the Lambdas read SSM at runtime, so no redeploy is needed):

```sh
aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString --name /spt/steam-api-key  --value '...'
aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString --name /spt/itad-api-key   --value '...'
aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString --name /spt/password-hash  --value '...'
aws ssm put-parameter --region eu-west-2 --overwrite --type SecureString --name /spt/cookie-secret  --value '...'
```

The params use the write-only `value_wo` argument, so Terraform never stores or diffs the value. Your overwrites are kept,
and secrets never reach the state file (which the PR plan role can read).

## Running locally

```sh
cd terraform
pnpm build:static && pnpm build:lambda   # plan zips dist/lambda/{api,worker}
terraform init -backend-config="bucket=<TF_STATE_BUCKET>"
terraform plan
```

## PR plans

PR plans run `terraform plan -refresh=false`. The plan role has `ReadOnlyAccess` plus explicit denies on reading
`/spt/*` parameters, `kms:Decrypt`, and item reads on `spt-*` tables. A refresh would read the SSM params and fail, so the
plan diffs the config against the last applied state instead. Drift made outside Terraform only shows up on the real apply.

## Gotchas

- **Lambda concurrency quota.** Reserved concurrency (api 5, worker 1) must leave at least 10 unreserved. New accounts
  sometimes have a total limit of 10, which makes the apply fail. Check with
  `aws lambda get-account-settings --region eu-west-2` and request an increase in Service Quotas if needed.
- **API 403/404 bodies.** CloudFront custom error responses apply to the whole distribution, so a 403 or 404 from the
  api Lambda is replaced by `/404.html`. The API should use 400/401/409/410/422 instead. An OAC signing failure (403)
  also shows up as the 404 page, so check the response headers when debugging.
- **POST/PUT through OAC.** Lambda OAC needs the client to send `x-amz-content-sha256` (hex SHA-256 of the body) on
  requests with a body. The origin request policy forwards it.
- **Deletion protection** is on `spt-steam_prices`. Turn it off in code before any destroy.
- **Backups** fail to destroy while the vault holds recovery points. Delete them first.

## Cost notes

Targets ~$0/month; a $1 monthly budget emails at 50% and 100% actual, and at 100% forecast.

- DynamoDB on-demand, no PITR/GSIs/streams: pennies at this scale, storage free up to 25 GB.
- Lambda on arm64: well inside the free tier (1M requests, 400k GB-s).
- CloudFront `PriceClass_100`, no logging, WAF or Origin Shield: always-free tier covers 1 TB and 10M requests.
  `/*` invalidations count as one path (1,000 free a month).
- S3 site bucket without versioning; the state bucket has versioning, but its objects are tiny.
- SSM standard parameters with the AWS managed key: free. EventBridge Scheduler: 14M invocations free.
- AWS Backup: one monthly on-demand DynamoDB backup kept 90 days, billed per GB and tiny.
- CloudWatch logs kept 14 days.
