# One-off, applied by hand with local state (see ../README.md). Creates the remote-state
# bucket and the two GitHub OIDC roles CI uses.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

variable "create_oidc_provider" {
  type        = bool
  description = "Create the GitHub OIDC provider. Set false if the account already has one for token.actions.githubusercontent.com."
  default     = true
}

provider "aws" {
  region              = local.region
  allowed_account_ids = [local.account_id]

  default_tags {
    tags = {
      Project = "steam-pricing-tool"
    }
  }
}

locals {
  account_id = "568060381530"
  region     = "eu-west-2"
  prefix     = "spt"
  repo       = "SMPJavan/steam-pricing-tool"
  # gh api repos/SMPJavan/steam-pricing-tool/actions/oidc/customization/sub -> sub_claim_prefix
  repo_immutable = "repo:SMPJavan@10966299/steam-pricing-tool@1498055010"
  oidc_host      = "token.actions.githubusercontent.com"
  state_key      = "steam-pricing-tool/terraform.tfstate"
  arn_prefix     = "arn:aws"
  acct_region    = "${local.region}:${local.account_id}"
}

# --- State bucket -------------------------------------------------------------

resource "random_id" "suffix" {
  byte_length = 4
}

resource "aws_s3_bucket" "tfstate" {
  bucket = "${local.prefix}-tfstate-${random_id.suffix.hex}"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "tfstate" {
  bucket = aws_s3_bucket.tfstate.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "tfstate" {
  bucket                  = aws_s3_bucket.tfstate.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# --- GitHub OIDC --------------------------------------------------------------

resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 1 : 0

  url            = "https://${local.oidc_host}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 0 : 1

  url = "https://${local.oidc_host}"
}

locals {
  oidc_provider_arn = var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : data.aws_iam_openid_connect_provider.github[0].arn
}

data "aws_iam_policy_document" "github_trust" {
  # Subjects in both GitHub formats: name-based, and the immutable one (owner/repo ids) this repo's tokens use.
  for_each = {
    deploy = ["repo:${local.repo}:ref:refs/heads/main", "${local.repo_immutable}:ref:refs/heads/main"]
    plan   = ["repo:${local.repo}:pull_request", "${local.repo_immutable}:pull_request"]
  }

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      values   = each.value
    }
  }
}

# --- Deploy role (main branch) ------------------------------------------------

resource "aws_iam_role" "deploy" {
  name                 = "${local.prefix}-github-deploy"
  assume_role_policy   = data.aws_iam_policy_document.github_trust["deploy"].json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "StateList"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.tfstate.arn]
  }

  statement {
    sid       = "StateObjects"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.tfstate.arn}/*"]
  }

  statement {
    sid     = "SiteBucket"
    actions = ["s3:*"]
    resources = [
      "${local.arn_prefix}:s3:::${local.prefix}-site-*",
      "${local.arn_prefix}:s3:::${local.prefix}-site-*/*",
    ]
  }

  statement {
    sid       = "DynamoDB"
    actions   = ["dynamodb:*"]
    resources = ["${local.arn_prefix}:dynamodb:${local.acct_region}:table/${local.prefix}-*"]
  }

  statement {
    sid     = "Lambda"
    actions = ["lambda:*"]
    resources = [
      "${local.arn_prefix}:lambda:${local.acct_region}:function:${local.prefix}-*",
      "${local.arn_prefix}:lambda:${local.acct_region}:function:${local.prefix}-*:*",
    ]
  }

  statement {
    sid     = "Logs"
    actions = ["logs:*"]
    resources = [
      "${local.arn_prefix}:logs:${local.acct_region}:log-group:/aws/lambda/${local.prefix}-*",
      "${local.arn_prefix}:logs:${local.acct_region}:log-group:/aws/lambda/${local.prefix}-*:*",
    ]
  }

  statement {
    sid       = "LogsDescribe"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  # CloudFront OACs, functions, policies and the distribution have no usable name-based ARNs.
  statement {
    sid       = "ServicesWithoutNameScoping"
    actions   = ["cloudfront:*", "scheduler:*", "backup:*", "backup-storage:MountCapsule"]
    resources = ["*"]
  }

  statement {
    sid       = "Budgets"
    actions   = ["budgets:*"]
    resources = ["${local.arn_prefix}:budgets::${local.account_id}:budget/${local.prefix}-*"]
  }

  statement {
    sid = "SsmParams"
    actions = [
      "ssm:PutParameter",
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:DeleteParameter",
      "ssm:DeleteParameters",
      "ssm:AddTagsToResource",
      "ssm:RemoveTagsFromResource",
      "ssm:ListTagsForResource",
    ]
    resources = ["${local.arn_prefix}:ssm:${local.acct_region}:parameter/${local.prefix}/*"]
  }

  statement {
    sid       = "SsmDescribe"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # aws/ssm and aws/backup are AWS managed keys; their key policies already allow use via the
  # service, these statements just make the IAM side explicit.
  statement {
    sid       = "KmsViaServices"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey", "kms:CreateGrant", "kms:RetireGrant"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${local.region}.amazonaws.com", "backup.${local.region}.amazonaws.com"]
    }
  }

  statement {
    sid       = "KmsDescribe"
    actions   = ["kms:DescribeKey"]
    resources = ["*"]
  }

  statement {
    sid = "IamRoles"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:ListRoleTags",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:DetachRolePolicy",
    ]
    resources = ["${local.arn_prefix}:iam::${local.account_id}:role/${local.prefix}-*"]
  }

  # Only the AWS Backup service policy may be attached, so CI can't mint an admin role.
  statement {
    sid       = "IamAttachBackupPolicy"
    actions   = ["iam:AttachRolePolicy"]
    resources = ["${local.arn_prefix}:iam::${local.account_id}:role/${local.prefix}-*"]
    condition {
      test     = "ArnEquals"
      variable = "iam:PolicyARN"
      values   = ["${local.arn_prefix}:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"]
    }
  }

  statement {
    sid = "IamPolicies"
    actions = [
      "iam:CreatePolicy",
      "iam:DeletePolicy",
      "iam:GetPolicy",
      "iam:GetPolicyVersion",
      "iam:ListPolicyVersions",
      "iam:CreatePolicyVersion",
      "iam:DeletePolicyVersion",
      "iam:TagPolicy",
      "iam:UntagPolicy",
    ]
    resources = ["${local.arn_prefix}:iam::${local.account_id}:policy/${local.prefix}-*"]
  }

  statement {
    sid       = "IamPassRole"
    actions   = ["iam:PassRole"]
    resources = ["${local.arn_prefix}:iam::${local.account_id}:role/${local.prefix}-*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "scheduler.amazonaws.com", "backup.amazonaws.com"]
    }
  }

  # The CI roles match spt-* too; stop the deploy role editing itself or the plan role.
  statement {
    sid       = "DenyCiRoleChanges"
    effect    = "Deny"
    actions   = ["iam:*"]
    resources = ["${local.arn_prefix}:iam::${local.account_id}:role/${local.prefix}-github-*"]
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "${local.prefix}-github-deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

# --- Plan role (pull requests) ------------------------------------------------

resource "aws_iam_role" "plan" {
  name                 = "${local.prefix}-github-plan"
  assume_role_policy   = data.aws_iam_policy_document.github_trust["plan"].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "plan_readonly" {
  role       = aws_iam_role.plan.name
  policy_arn = "${local.arn_prefix}:iam::aws:policy/ReadOnlyAccess"
}

data "aws_iam_policy_document" "plan" {
  statement {
    sid       = "StateLockfile"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.tfstate.arn}/${local.state_key}.tflock"]
  }

  # PR plans run with -refresh=false, so they never need secret values or table contents.
  statement {
    sid       = "DenySecretValues"
    effect    = "Deny"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParameterHistory", "ssm:GetParametersByPath"]
    resources = ["${local.arn_prefix}:ssm:${local.acct_region}:parameter/${local.prefix}/*"]
  }

  statement {
    sid       = "DenyDecrypt"
    effect    = "Deny"
    actions   = ["kms:Decrypt"]
    resources = ["*"]
  }

  statement {
    sid    = "DenyTableData"
    effect = "Deny"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
      "dynamodb:Scan",
      "dynamodb:GetRecords",
      "dynamodb:PartiQLSelect",
    ]
    resources = ["${local.arn_prefix}:dynamodb:${local.acct_region}:table/${local.prefix}-*"]
  }
}

resource "aws_iam_role_policy" "plan" {
  name   = "${local.prefix}-github-plan"
  role   = aws_iam_role.plan.id
  policy = data.aws_iam_policy_document.plan.json
}

# --- Outputs ------------------------------------------------------------------

output "state_bucket" {
  description = "GitHub repo variable TF_STATE_BUCKET."
  value       = aws_s3_bucket.tfstate.id
}

output "deploy_role_arn" {
  description = "GitHub repo variable AWS_DEPLOY_ROLE_ARN."
  value       = aws_iam_role.deploy.arn
}

output "plan_role_arn" {
  description = "GitHub repo variable AWS_PLAN_ROLE_ARN."
  value       = aws_iam_role.plan.arn
}
