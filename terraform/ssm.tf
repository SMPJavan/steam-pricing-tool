# Secrets are set out of band with `aws ssm put-parameter --overwrite` (see README.md).
# value_wo is write-only: Terraform sends "CHANGE_ME" once on create and never stores or
# diffs the value, so real secrets never land in state (which the PR plan role can read).
# Bump value_wo_version only if you deliberately want to reset a parameter to the placeholder.

locals {
  ssm_params = [
    "steam-api-key",
    "itad-api-key",
    "password-hash",
    "cookie-secret",
  ]
}

resource "aws_ssm_parameter" "secret" {
  for_each = toset(local.ssm_params)

  name             = "/${local.prefix}/${each.key}"
  type             = "SecureString"
  value_wo         = "CHANGE_ME"
  value_wo_version = 1
}
