# Monthly backup of the one table whose data can't be rebuilt from upstream APIs.

resource "aws_backup_vault" "main" {
  name = "${local.prefix}-backup-vault"
}

resource "aws_backup_plan" "steam_prices" {
  name = "${local.prefix}-steam-prices-monthly"

  rule {
    rule_name         = "monthly"
    target_vault_name = aws_backup_vault.main.name
    schedule          = "cron(0 5 1 * ? *)"

    lifecycle {
      delete_after = 90
    }
  }
}

data "aws_iam_policy_document" "backup_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "backup" {
  name               = "${local.prefix}-backup"
  assume_role_policy = data.aws_iam_policy_document.backup_assume.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_backup_selection" "steam_prices" {
  name         = "${local.prefix}-steam-prices"
  plan_id      = aws_backup_plan.steam_prices.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [aws_dynamodb_table.this["steam_prices"].arn]

  depends_on = [aws_iam_role_policy_attachment.backup]
}
