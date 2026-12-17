locals {
  tables = [
    "wishlists",
    "apps",
    "app_itad",
    "game_matches",
    "itad_steam",
    "itad_history",
    "itad_info",
    "steam_prices",
    "aks",
    "catalog",
    "meta",
    "jobs",
  ]

  # steam_prices holds price history we can't re-fetch, so it can't be dropped by accident.
  protected_tables = ["steam_prices"]
}

resource "aws_dynamodb_table" "this" {
  for_each = toset(local.tables)

  name         = "${local.prefix}-${each.key}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  deletion_protection_enabled = contains(local.protected_tables, each.key)

  attribute {
    name = "pk"
    type = "S"
  }
}
