# Tools Seamwell reads

Generated from the connectors by `npm run docs:tools`. Every connection is read-only: Seamwell only sends GET requests (and GraphQL queries), and checks each token against the live API before saving it.

## Code & CI

| Tool | What the board shows | Token |
| --- | --- | --- |
| **GitHub** | Pull requests and Actions runs | Create a fine-grained personal access token for this one repository with read-only access to Metadata, Pull requests and Actions. [Create one](https://github.com/settings/personal-access-tokens/new). Fields: Repository, Access token (optional). |
| **GitLab** | Merge requests and pipelines | Create a personal access token under User settings → Access tokens with only the read_api scope. A project access token with the Reporter role and read_api also works. [Create one](https://gitlab.com/-/user_settings/personal_access_tokens). Fields: Project, Access token, GitLab URL (optional). |

## Hosting & deploys

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Vercel** | Production and preview deploys | Create an access token under Account Settings → Tokens, scoped to the team that owns the project. [Create one](https://vercel.com/account/settings/tokens). Fields: Project ID or name, Team ID (optional), Access token. |
| **Netlify** | Site deploys and failed builds | Create a personal access token under User settings → Applications → Personal access tokens. Netlify tokens can't be limited to read-only, so give it a short expiry; Seamwell only reads with it. [Create one](https://app.netlify.com/user/applications#personal-access-tokens). Fields: Site ID, Access token. |
| **Cloudflare** | Pages deployments | Create an API token under My Profile → API Tokens with one permission, Account → Cloudflare Pages → Read, limited to the account that owns the project. [Create one](https://dash.cloudflare.com/profile/api-tokens). Fields: Account ID, Pages project name, API token. |
| **Render** | Service deploys and health | Create an API key under Account Settings → API Keys, pick the workspace that owns your services, and choose Read only. [Create one](https://dashboard.render.com/u/settings#api-keys). Fields: API key. |

## Errors & monitoring

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Sentry** | Regressions, new and escalating issues | Create a personal or organization auth token with the read scopes org:read, project:read and event:read. [Create one](https://sentry.io/settings/account/api/auth-tokens/). Fields: Organization slug, Project slug, Auth token, Sentry URL (optional). |
| **Datadog** | Monitors that are alerting | Copy an API key from Organization Settings → API Keys, and create an application key under Organization Settings → Application Keys scoped to monitors_read only. [Create one](https://docs.datadoghq.com/account_management/api-app-keys/). Fields: Datadog site, API key, Application key. |

## Uptime & incidents

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Better Stack** | Uptime monitors and incidents | Create a team-based token with Incidents selected under Better Stack → API tokens → Team-based tokens. Better Stack tokens can't be limited to read-only; Seamwell only sends GET requests. [Create one](https://betterstack.com/docs/uptime/api/getting-started-with-uptime-api/). Fields: Incidents API token. |
| **PagerDuty** | Open incidents and who's on call | Create a general access API key under Integrations → Developer Tools → API Access Keys with Read-only API Key checked. Only admins and the account owner can create one. [Create one](https://docs.pagerduty.com/account-admin/api-access-keys). Fields: Read-only API key, Service IDs (optional). |

## Issues

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Linear** | Urgent bugs and what's in progress | Create a personal API key in Settings › Account › Security & access, with only the Read permission. You can also limit it to the team below. [Create one](https://linear.app/settings/account/security). Fields: Personal API key, Team key (optional). |

## Database & auth

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Supabase** | Project health and services | Create an access token under Account → Access Tokens, limited to this project, with Project settings and Usage analytics set to Read only. Avoid a legacy token: it has full access to your account. [Create one](https://supabase.com/dashboard/account/tokens). Fields: Project ref, Access token. |
| **Clerk** | Sign-ups and total users | Copy the secret key from API keys in the Clerk dashboard, for your production instance. Clerk has no read-only key, so it can also change users; Seamwell only reads them. [Create one](https://dashboard.clerk.com/last-active?path=api-keys). Fields: Secret key. |

## Payments

| Tool | What the board shows | Token |
| --- | --- | --- |
| **Stripe** | MRR, revenue and failed payments | Create a restricted key with Read access to Charges and Subscriptions only. A test-mode key works too and shows a test badge. [Create one](https://dashboard.stripe.com/apikeys). Fields: Restricted key. |
| **Lemon Squeezy** | Revenue, subscriptions and past-due | Create an API key in Settings › API. Lemon Squeezy keys can't be limited to read access, so Seamwell only sends GET requests with it. A test-mode key works too and shows a test badge. [Create one](https://app.lemonsqueezy.com/settings/api). Fields: API key, Store ID. |

## Product analytics

| Tool | What the board shows | Token |
| --- | --- | --- |
| **PostHog** | Active users and a key event | Create a personal API key with the Query: Read scope, limited to this project. [Create one](https://us.posthog.com/settings/user-api-keys). Fields: Project ID, Personal API key, Key event (optional), PostHog URL (optional). |
| **Plausible** | Visitors, pageviews and bounce rate | In Plausible, open Account settings › API Keys, choose New API Key and pick Stats API. Stats API keys are read-only and only see the team that was selected when you made it. [Create one](https://plausible.io/settings/api-keys). Fields: Site domain, Stats API key, Plausible URL (optional). |

