# steam-pricing-tool

Your Steam wishlist with Steam price history (IsThereAnyDeal + our own snapshots) next to Loaded.com prices (AllKeyShop).

## Local development

```sh
docker compose up -d        # DynamoDB Local on :8000
cp .env.example .env        # add STEAM_API_KEY / ITAD_API_KEY
pnpm install
pnpm db:setup               # create the tables
pnpm dev                    # http://localhost:3000
pnpm worker                 # processes AKS jobs (separate terminal)
pnpm test
```

The login gate is off locally unless `AUTH_REQUIRED=1` (then set `PASSWORD_HASH` from `pnpm hash-password <pw>` and `COOKIE_SECRET`).

## AWS

Static export on S3 + CloudFront, `/api/*` on a Lambda Function URL (CloudFront OAC), a worker Lambda for background work and the daily refresh, DynamoDB on demand. Pushing to `main` deploys via GitHub Actions. See [terraform/README.md](terraform/README.md).

```sh
pnpm build:static   # out/
pnpm build:lambda   # dist/lambda/{api,worker}/index.mjs
```
