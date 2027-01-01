# YouTube Caption Extractor Demo

This is a Next.js project demonstrating the use of the `youtube-caption-extractor` npm package. It allows users to fetch subtitles and video details from YouTube videos using this package.

## Features

- Fetch subtitles from YouTube videos
- Retrieve video details including title and description
- Support for multiple languages

## Local development

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). By default, the UI calls the local Next.js API routes.

The API app lives in `server/` and can be run separately from Next.js.

For the fastest local loop, run the Hono API directly and point the Next.js API routes at it:

```bash
npm --prefix server install
npm run api:dev
CAPTION_API_BASE_URL=http://localhost:8080 npm run dev
```

To test the full local Worker → Cloudflare Container path, run Wrangler with Docker and point the Next.js API routes at Wrangler:

```bash
npm --prefix server install
npm run cf:dev
CAPTION_API_BASE_URL=http://localhost:8787 CAPTION_API_TOKEN=<token> npm run dev
```

Cloudflare dashboard "live instances" only reflects deployed Cloudflare traffic. It does not change when testing the local Hono API or local Wrangler container.

## Cloudflare container API

This sample includes a self-contained Cloudflare Containers app in `server/`. It runs the API as a Dockerized Hono Node server and proxies requests through a Hono Worker.

The production Worker uses Cloudflare’s native 30-minute inactivity timeout. The platform keeps the container warm while the Durable Object can go inactive between requests. The production class and slot names also allow the Worker to reuse existing instances during a lifecycle-only rollout.

```bash
npm --prefix server install
npm run cf:deploy
```

After deploy, set Vercel/Next.js server-side environment variables to the Worker URL and shared API token:

```bash
CAPTION_API_BASE_URL=https://<your-worker>.<your-subdomain>.workers.dev
CAPTION_API_TOKEN=<same-token-configured-on-the-worker>
```

Do not put `CAPTION_API_TOKEN` in a `NEXT_PUBLIC_*` variable. The browser calls the Next.js API routes, and the Next.js server attaches the token when it calls the Worker.

Both Next.js caption routes allow 60 seconds of execution on Vercel. Their proxy shares one 50-second deadline across all retry attempts and response-body reads. If the deadline expires, it aborts the pending request and returns HTTP 504 with `caption_api_timeout` and `Cache-Control: no-store`. Set `CAPTION_API_PROXY_TIMEOUT_MS` to shorten this deadline; values above 50000 are capped. `CAPTION_API_PROXY_ATTEMPTS` controls attempts, defaults to 3, and is capped at 5.

The nightly canary waits up to 70 seconds per request, so it can receive the API's response before its own timeout. Deploy the Next.js app after changing the route duration; existing deployments retain their previous function limit.

To run the API route regression tests, run `npm ci --prefix sample` and `npm test --prefix sample` from the repository root.

The container endpoint supports:

- `GET /health`
- `GET /api/subtitles?videoID=<id>&lang=en`
- `GET /api/videoDetails?videoID=<id>&lang=en`

Unavailable videos return HTTP 404 with `code: "video_unavailable"`. Explicit playback restrictions return HTTP 403 with `code: "video_access_restricted"` and a `reason` such as `private` or `members_only`. The library checks its alternative YouTube clients in the initial attempt. The captions container, Worker, and Next.js proxy return confirmed access errors with `Cache-Control: no-store` and skip further retries and fallback. Genuine bot challenges and transient caption errors retain their retries.

This membership handling requires redeploying the Cloudflare Worker/container as well as Next.js. Refresh existing container instances when rolling out the new image so they use the updated error handling.

Only responses containing captions are cached. Empty results and extraction errors use `Cache-Control: no-store`. The API retries transient caption failures and returns HTTP 503 with `caption_extraction_failed` if those retries are exhausted. Videos with no caption tracks can still return HTTP 200 with an empty array.

The server also checks empty video-details results through `getSubtitles`, so caption errors are exposed even with the currently pinned library version. When rolling out this fix, refresh container instances and invalidate existing empty responses in the Vercel cache, or allow those cached responses to expire.

Optional runtime environment variables:

- `CAPTION_API_TOKEN` — shared bearer token required by the Worker before it proxies to the container.
- `OUTBOUND_PROXY_URL` — routes YouTube requests through an HTTP(S) proxy via `undici`.
- `CACHE_TTL_SECONDS` — controls the warm in-memory response cache, default `21600`.
- `EXTRACTION_ATTEMPTS` — retries transient YouTube egress failures inside the container, default `4`.
- `EXTRACTION_RETRY_BASE_DELAY_MS` — linear retry backoff base delay, default `300`.
- `ALLOWED_ORIGINS` — comma-separated browser origins for CORS, default `*`.
- `CONTAINER_VERSION` — version prefix for container instance names; bump it to force fresh instances during rollouts.

From `server/`, use `npx wrangler secret put CAPTION_API_TOKEN` to set the shared token on Cloudflare.
From `server/`, use `npx wrangler secret put OUTBOUND_PROXY_URL` if the proxy URL contains credentials.

If the API returns `youtube_blocked_datacenter_ip`, the request reached the Cloudflare container but YouTube blocked the container's outbound datacenter IP. Use direct local API testing (`http://localhost:8080`) for local machine egress, or configure `OUTBOUND_PROXY_URL` with a trusted proxy for deployed Cloudflare container testing.

## Native inactivity canary

The `youtube-caption-extractor-api-canary` Worker runs one Lite instance per arm with the same captions image and a 30-minute idle timeout. `/control` uses the existing SDK lifecycle and `/native` uses `setInactivityTimeout()`. The canary accepts authenticated probes directly and has no production traffic routing.

From `sample/server`, build, deploy, and set a dedicated bearer token for the canary.

```bash
npm run cf:canary:deploy -- --dry-run
npm run cf:canary:deploy
npx wrangler secret put CAPTION_API_TOKEN --config wrangler.canary.jsonc
```

If both arms return `youtube_blocked_datacenter_ip`, use a trusted proxy for the caption benchmark. This sets the same outbound proxy for both canary arms.

```bash
npx wrangler secret put OUTBOUND_PROXY_URL --config wrangler.canary.jsonc
```

Set `CAPTION_CANARY_BASE_URL` to the deployed Worker URL and `CAPTION_CANARY_TOKEN` to the dedicated bearer token in your shell. Run `npm run cf:canary:probe` for a paired health check, or pass the same representative video IDs for both arms. Each JSON result includes wall time through the response body, HTTP status, and cache outcome. Percentiles include successful responses only.

```bash
CAPTION_CANARY_PHASE=cold npm run cf:canary:probe -- 55pTFVoclvE
CAPTION_CANARY_PHASE=warm npm run cf:canary:probe -- 55pTFVoclvE D37Ijn2o5U0
```

For a cold sample, verify both instances are stopped first. For a warm-idle comparison, send a paired request, wait 10 minutes, then probe both again. After the final probe, leave both arms idle for at least 35 minutes and check the Containers dashboard without calling `/health`. Capture one time range covering the same start and stop window for both arms. The SDK refreshes its timer when a request is forwarded. The native timer starts when the Durable Object becomes inactive.

Compare `CaptionApiContainer` and `NativeCaptionApiContainer` under the canary Worker by Durable Object GB-seconds and alarm count. Compare the matching Container apps by active instance time and provisioned memory and disk usage. Compare latency and success rate by phase and `X-Cache` outcome. Use successful caption responses to evaluate YouTube extraction latency. A health check measures container startup and transport even when YouTube rejects data center egress. Treat usage differences as estimates until Cloudflare applies the account's billing allowances and rounding.

## Agent37 traffic canary

On the staged Worker version, set `AGENT37_CANARY_ORIGIN` to the private Agent37 instance's HTTPS origin and `AGENT37_CANARY_UNTIL` to an ISO 8601 cutoff. Add `AGENT37_API_KEY` as a Worker secret on that version. Use a gradual Worker deployment to give the canary a share of traffic.

The Worker authenticates requests as usual and gives Agent37 up to eight seconds to return captions. It forwards confirmed video-access errors directly, and sends other failures, timeouts, and empty results through the existing Cloudflare container path. The `captions_agent37_canary` log event records Agent37 latency, status, and cache outcome before fallback. The Worker routes requests through Cloudflare once the cutoff passes.

## Usage

1. Enter the YouTube video ID in the "Video ID" field.
2. Specify the desired language code in the "Language" field (e.g., 'en', 'es', 'fr') or leave it empty.
3. Click "Fetch Data" to retrieve the subtitles and video details.
