# TripMood — Cloudflare Workers

TripMood is a responsive Russian-language travel discovery site. It geocodes a city or a metro/station mentioned in free-text wishes, then searches OpenStreetMap around that point. Cloudflare Workers AI optionally classifies the request; deterministic fallback keeps search available if AI is unavailable.

## Deploy
Add GitHub Actions repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The token needs permission to deploy Workers. Push to `main` or run the workflow manually under Actions.

## Local development
Run `npm install` and `npm run dev`.

## API
- `GET /api/health`
- `POST /api/search-plan` with `country`, `city`, `wishes`, `kind`, `radius`

No secret is stored in browser code. Places and geocoding are provided by OpenStreetMap services.