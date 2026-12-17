locals {
  api_name    = "${local.prefix}-api"
  worker_name = "${local.prefix}-worker"

  # Built from function names (not resource refs) so the worker's own policy can reference it.
  worker_arn = "arn:aws:lambda:${local.region}:${local.account_id}:function:${local.worker_name}"

  lambda_env = {
    TABLE_PREFIX         = "${local.prefix}-"
    SSM_PREFIX           = "/${local.prefix}/"
    WORKER_FUNCTION_NAME = local.worker_name
    AKS_THROTTLE_MS      = "5000"
    AUTH_REQUIRED        = "1"
    NODE_OPTIONS         = "--enable-source-maps"
  }

  lambdas = {
    api = {
      name        = local.api_name
      memory      = 1024
      timeout     = 30
      concurrency = 5
    }
    worker = {
      name        = local.worker_name
      memory      = 1024
      timeout     = 900
      concurrency = 1
    }
  }
}

# Bundles are produced by `pnpm build:lambda` into dist/lambda/<name>/index.mjs.
data "archive_file" "lambda" {
  for_each = local.lambdas

  type        = "zip"
  source_dir  = "${path.module}/../dist/lambda/${each.key}"
  output_path = "${path.module}/../dist/lambda/${each.key}.zip"
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "lambda" {
  for_each = local.lambdas

  name               = each.value.name
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

data "aws_iam_policy_document" "lambda" {
  for_each = local.lambdas

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.lambda[each.key].arn}:*"]
  }

  statement {
    sid = "Dynamo"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:BatchGetItem",
      "dynamodb:BatchWriteItem",
      "dynamodb:Query",
      "dynamodb:Scan",
    ]
    resources = [for t in aws_dynamodb_table.this : t.arn]
  }

  statement {
    sid       = "Params"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = ["arn:aws:ssm:${local.region}:${local.account_id}:parameter/${local.prefix}/*"]
  }

  statement {
    sid       = "DecryptParams"
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${local.region}.amazonaws.com"]
    }
  }

  # api invokes the worker async; the worker re-invokes itself to continue long jobs.
  statement {
    sid       = "InvokeWorker"
    actions   = ["lambda:InvokeFunction"]
    resources = [local.worker_arn, "${local.worker_arn}:*"]
  }
}

resource "aws_iam_role_policy" "lambda" {
  for_each = local.lambdas

  name   = each.value.name
  role   = aws_iam_role.lambda[each.key].id
  policy = data.aws_iam_policy_document.lambda[each.key].json
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each = local.lambdas

  name              = "/aws/lambda/${each.value.name}"
  retention_in_days = 14
}

resource "aws_lambda_function" "this" {
  for_each = local.lambdas

  function_name    = each.value.name
  role             = aws_iam_role.lambda[each.key].arn
  handler          = "index.handler"
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  filename         = data.archive_file.lambda[each.key].output_path
  source_code_hash = data.archive_file.lambda[each.key].output_base64sha256
  memory_size      = each.value.memory
  timeout          = each.value.timeout

  reserved_concurrent_executions = each.value.concurrency

  environment {
    variables = local.lambda_env
  }

  depends_on = [
    aws_cloudwatch_log_group.lambda,
    aws_iam_role_policy.lambda,
  ]
}

resource "aws_lambda_function_event_invoke_config" "worker" {
  function_name                = aws_lambda_function.this["worker"].function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 3600
}

resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.this["api"].function_name
  authorization_type = "AWS_IAM"
  invoke_mode        = "BUFFERED"
}

# CloudFront OAC to a function URL needs both permissions.
resource "aws_lambda_permission" "cloudfront_invoke_url" {
  statement_id           = "AllowCloudFrontInvokeFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.this["api"].function_name
  principal              = "cloudfront.amazonaws.com"
  source_arn             = aws_cloudfront_distribution.site.arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "cloudfront_invoke" {
  statement_id  = "AllowCloudFrontInvokeFunction"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.this["api"].function_name
  principal     = "cloudfront.amazonaws.com"
  source_arn    = aws_cloudfront_distribution.site.arn
}
