output "site_url" {
  description = "Public URL of the site."
  value       = "https://${aws_cloudfront_distribution.site.domain_name}"
}

output "site_bucket" {
  description = "S3 bucket CI syncs out/ into."
  value       = aws_s3_bucket.site.id
}

output "distribution_id" {
  description = "CloudFront distribution to invalidate after a sync."
  value       = aws_cloudfront_distribution.site.id
}

output "api_function_name" {
  value = aws_lambda_function.this["api"].function_name
}

output "worker_function_name" {
  value = aws_lambda_function.this["worker"].function_name
}
