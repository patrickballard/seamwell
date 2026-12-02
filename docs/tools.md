# Tools Seamwell reads

Generated from the connectors by `npm run docs:tools`. Every connection is read-only: Seamwell only sends GET requests, plus GraphQL queries and metrics queries that read data, and checks each token against the live API before saving it. Where a service has no read-only tokens, its setup says so.

## Code & CI

| Tool | What the board shows | Token |
| --- | --- | --- |
| **GitHub** | Pull requests and Actions runs | Create a fine-grained personal access token for this one repository with read-only access to Metadata, Pull requests and Actions. [Create one](https://github.com/settings/personal-access-tokens/new). Fields: Repository, Access token (optional), Refresh token (optional), Token expires (optional), Signed in as (optional). |
| **GitLab** (Beta) | Merge requests and pipelines | Create a personal access token under User settings → Access tokens with only the read_api scope. A project access token with the Reporter role and read_api also works. [Create one](https://gitlab.com/-/user_settings/personal_access_tokens). Fields: Project, Access token, GitLab URL (optional). |

## Hosting & deploys

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Vercel** | Production and preview deploys | Create an access token under Account Settings → Tokens, scoped to the team that owns the project. [Create one](https://vercel.com/account/settings/tokens). Fields: Project ID or name, Team ID (optional), Access token. |
| **Netlify** (Beta) | Site deploys and failed builds | Create a personal access token under User settings → Applications → Personal access tokens. Netlify tokens can't be limited to read-only, so give it a short expiry; Seamwell only reads with it. [Create one](https://app.netlify.com/user/applications#personal-access-tokens). Fields: Site ID, Access token. |
| **Cloudflare** (Beta) | Pages deployments | Create an API token under My Profile → API Tokens with one permission, Account → Cloudflare Pages → Read, limited to the account that owns the project. [Create one](https://dash.cloudflare.com/profile/api-tokens). Fields: Account ID, Pages project name, API token. |
| **Render** (Beta) | Service deploys and health | Create an API key under Account Settings → API Keys, pick the workspace that owns your services, and choose Read only. [Create one](https://dashboard.render.com/u/settings#api-keys). Fields: API key. |

## Errors & monitoring

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Sentry** | Regressions, new and escalating issues | Create a personal or organization auth token with the read scopes org:read, project:read and event:read. [Create one](https://sentry.io/settings/account/api/auth-tokens/). Fields: Organization slug, Project slug, Auth token, Sentry URL (optional). |
| **Datadog** (Beta) | Monitors that are alerting | Copy an API key from Organization Settings → API Keys, and create an application key under Organization Settings → Application Keys scoped to monitors_read only. [Create one](https://docs.datadoghq.com/account_management/api-app-keys/). Fields: Datadog site, API key, Application key. |

## Uptime & incidents

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Better Stack** (Beta) | Uptime monitors and incidents | Create a team-based token with Incidents selected under Better Stack → API tokens → Team-based tokens. Better Stack tokens can't be limited to read-only; Seamwell only sends GET requests. [Create one](https://betterstack.com/docs/uptime/api/getting-started-with-uptime-api/). Fields: Incidents API token. |
| **PagerDuty** (Beta) | Open incidents and who's on call | Create a general access API key under Integrations → Developer Tools → API Access Keys with Read-only API Key checked. Only admins and the account owner can create one. [Create one](https://docs.pagerduty.com/account-admin/api-access-keys). Fields: Read-only API key, Service IDs (optional). |

## Issues

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Linear** (Beta) | Urgent bugs and what's in progress | Create a personal API key in Settings › Account › Security & access, with only the Read permission. You can also limit it to the team below. [Create one](https://linear.app/settings/account/security). Fields: Personal API key, Team key (optional). |

## Database & auth

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Supabase** (Beta) | Project health and services | Create an access token under Account → Access Tokens, limited to this project, with Project settings and Usage analytics set to Read only. Avoid a legacy token: it has full access to your account. [Create one](https://supabase.com/dashboard/account/tokens). Fields: Project ref, Access token. |
| **Clerk** (Beta) | Sign-ups and total users | Copy the secret key from API keys in the Clerk dashboard, for your production instance. Clerk has no read-only key, so it can also change users; Seamwell only reads them. [Create one](https://dashboard.clerk.com/last-active?path=api-keys). Fields: Secret key. |

## AI & GPUs

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Replicate** (Beta) | Prediction failures and latency | Create an API token under Account → API tokens. Replicate tokens can't be limited to read-only: a token can also run models and spend credit, so give Seamwell its own and revoke it when you stop using it. Seamwell only sends GET requests. [Create one](https://replicate.com/docs/reference/http). Fields: API token, Deployments (optional). |
| **RunPod** (Beta) | Serverless queues, workers and spend | Create an API key under Settings → API Keys with the Read Only permission. It needs read access to Serverless (serverless:read); Billing (billing:read) and Account (account:read) add balance and spend, and are skipped if the key can't read them. [Create one](https://docs.runpod.io/get-started/api-keys). Fields: API key, Endpoint IDs (optional). |
| **Hugging Face** (Beta) | Inference Endpoints health and spend | Create a fine-grained token at huggingface.co/settings/tokens. Under the user or organization that owns the endpoints, give it only the Inference Endpoints read permission (inference.endpoints.read). Seamwell sends GET requests, and POST requests that only read metrics. [Create one](https://huggingface.co/docs/inference-endpoints/api_reference). Fields: Access token, User or organization, Endpoint name contains (optional). |
| **Baseten** (Beta) | Model deployments, traffic and spend | Baseten has no read-only key for its management API. Ask a Team Admin to give you, or a machine user, the Viewer role on the team that owns the models, then create a personal API key under Settings → API keys: it inherits Viewer's read-only access to models, deployments and metrics. Spend this month also needs billing access; without it the rest still works. [Create one](https://docs.baseten.co/organization/api-keys). Fields: API key. |

## Payments

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Stripe** (Beta) | MRR, revenue and failed payments | Create a restricted key with Read access to Charges and Subscriptions only (and Prices, if you use tiered pricing). A test-mode key works too and shows a test badge. [Create one](https://dashboard.stripe.com/apikeys). Fields: Restricted key. |
| **Lemon Squeezy** (Beta) | Revenue, subscriptions and past-due | Lemon Squeezy stops taking sign-ups and shuts down on March 31, 2027. Create an API key in Settings › API. Lemon Squeezy keys can't be limited to read access, so Seamwell only sends GET requests with it. A test-mode key works too and shows a test badge. [Create one](https://app.lemonsqueezy.com/settings/api). Fields: API key, Store ID. |

## Product analytics

| Tool | What the board shows | Token |
| --- | --- | --- |
| **PostHog** (Beta) | Active users and a key event | Create a personal API key with the Query: Read scope, limited to this project. [Create one](https://us.posthog.com/settings/user-api-keys). Fields: Project ID, Personal API key, Key event (optional), PostHog URL (optional). |
| **Plausible** (Beta) | Visitors, pageviews and bounce rate | In Plausible, open Account settings › API Keys, choose New API Key and pick Stats API. Stats API keys are read-only and only see the team that was selected when you made it. [Create one](https://plausible.io/settings/api-keys). Fields: Site domain, Stats API key, Plausible URL (optional). |

**Beta** tools are tested against sample responses shaped like each API's documentation, but haven't passed the nightly checks against a real account yet. If a Beta tool's numbers differ from the tool's own dashboard, open Connections, use **Inspect**, and [open an issue](https://github.com/patrickballard/seamwell/issues) with the copied report.

## Settings for live checks

The [live checks](live-checks.md) read each tool's settings from one environment variable holding JSON with these keys. Keys marked ? are optional.

| Tool | Variable | Keys |
| --- | --- | --- |
| GitHub | `SEAMWELL_LIVE_GITHUB` | `repo`, `token`?, `refreshToken`?, `tokenExpires`?, `account`? |
| GitLab | `SEAMWELL_LIVE_GITLAB` | `project`, `token`, `host`? |
| Vercel | `SEAMWELL_LIVE_VERCEL` | `project`, `team`?, `token` |
| Netlify | `SEAMWELL_LIVE_NETLIFY` | `site`, `token` |
| Cloudflare | `SEAMWELL_LIVE_CLOUDFLARE` | `account`, `project`, `token` |
| Render | `SEAMWELL_LIVE_RENDER` | `token` |
| Sentry | `SEAMWELL_LIVE_SENTRY` | `org`, `project`, `token`, `host`? |
| Datadog | `SEAMWELL_LIVE_DATADOG` | `site`, `apiKey`, `appKey` |
| Better Stack | `SEAMWELL_LIVE_BETTERSTACK` | `token` |
| PagerDuty | `SEAMWELL_LIVE_PAGERDUTY` | `token`, `services`? |
| Linear | `SEAMWELL_LIVE_LINEAR` | `key`, `team`? |
| Supabase | `SEAMWELL_LIVE_SUPABASE` | `project`, `token` |
| Clerk | `SEAMWELL_LIVE_CLERK` | `key` |
| Replicate | `SEAMWELL_LIVE_REPLICATE` | `token`, `deployments`? |
| RunPod | `SEAMWELL_LIVE_RUNPOD` | `apiKey`, `endpoints`? |
| Hugging Face | `SEAMWELL_LIVE_HUGGINGFACE` | `token`, `namespace`, `filter`? |
| Baseten | `SEAMWELL_LIVE_BASETEN` | `apiKey` |
| Stripe | `SEAMWELL_LIVE_STRIPE` | `key` |
| Lemon Squeezy | `SEAMWELL_LIVE_LEMONSQUEEZY` | `key`, `store` |
| PostHog | `SEAMWELL_LIVE_POSTHOG` | `project`, `token`, `keyEvent`?, `host`? |
| Plausible | `SEAMWELL_LIVE_PLAUSIBLE` | `site`, `key`, `host`? |
