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
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
  }

  # Partial config: the bucket comes from -backend-config="bucket=..." (see .github/workflows).
  backend "s3" {
    key          = "steam-pricing-tool/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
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
}
