import type { ServiceId } from "../board/types";
import type { ServiceDeploy } from "./timeline";

/**
 * "Roll back instead?": when the suspect is a production deploy on Vercel, Netlify, Render or
 * Cloudflare Pages, putting the previous good deploy back is often faster than a fix. Seamwell only
 * suggests it: a link to the provider's rollback page and the exact command to copy. It never runs it.
 *
 * Checked against each provider's docs in December 2026:
 * - Vercel: `vercel rollback <deployment url or id>` (https://vercel.com/docs/cli/rollback). The
 *   Instant Rollback button is on the project's overview (https://vercel.com/docs/instant-rollback).
 * - Netlify: no rollback command. `netlify api restoreSiteDeploy` calls the API's restore endpoint,
 *   POST /api/v1/sites/{site_id}/deploys/{deploy_id}/restore. The dashboard's deploy page has
 *   "Publish deploy" (https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/).
 * - Render: the CLI has no rollback command. The API is POST /v1/services/{id}/rollback with
 *   {"deployId"} (https://render.com/docs/rollbacks, https://api-docs.render.com/reference/rollback-deploy).
 * - Cloudflare Pages: wrangler has no Pages rollback command. The API is POST
 *   /accounts/{account}/pages/projects/{project}/deployments/{id}/rollback
 *   (https://developers.cloudflare.com/pages/configuration/rollbacks/).
 */

export type RollbackProvider = "vercel" | "netlify" | "render" | "cloudflare";
export const ROLLBACK_PROVIDERS: ReadonlySet<ServiceId> = new Set<ServiceId>(["vercel", "netlify", "render", "cloudflare"]);

export interface RollbackSuggestion {
  provider: RollbackProvider;
  providerName: string;
  /** The deploy that shipped the suspect commit. */
  bad: ServiceDeploy;
  /** The last good production deploy before it, when the connector's data has one. */
  target?: ServiceDeploy;
  /** Where to do it in the provider's dashboard, and what the button there is called. */
  href?: string;
  button: string;
  /** The exact command to copy. */
  command: string;
  /** "CLI" or "API": Netlify, Render and Cloudflare Pages have no rollback command, so theirs call the API. */
  via: "CLI" | "API";
  /** One sentence the user should know before running it. */
  caveat: string;
  docsUrl: string;
}

const NAME: Record<RollbackProvider, string> = { vercel: "Vercel", netlify: "Netlify", render: "Render", cloudflare: "Cloudflare Pages" };

/** Single-quoted for a POSIX shell. */
function sq(s: string) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function vercel(bad: ServiceDeploy, target?: ServiceDeploy): Omit<RollbackSuggestion, "provider" | "providerName" | "bad" | "target"> {
  const team = bad.project?.account;
  const ref = target?.url ?? target?.id ?? "<previous-deployment-url>";
  return {
    href: bad.project?.href,
    button: "Instant Rollback",
    command: `vercel rollback ${ref}${team ? ` --scope ${team}` : ""}`,
    via: "CLI",
    caveat: "After a rollback, Vercel stops sending new production deploys live until you promote one. The Hobby plan can only go back one deploy.",
    docsUrl: "https://vercel.com/docs/instant-rollback",
  };
}

function netlify(bad: ServiceDeploy, target?: ServiceDeploy): ReturnType<typeof vercel> {
  const site = bad.project?.id ?? "<site-id>";
  const data = JSON.stringify({ site_id: site, deploy_id: target?.id ?? "<previous-deploy-id>" });
  return {
    href: target?.href ?? (bad.project?.href ? `${bad.project.href}/deploys` : undefined),
    button: "Publish deploy",
    command: `netlify api restoreSiteDeploy --data ${sq(data)}`,
    via: "API",
    caveat: "The next deploy from Git publishes over it, unless you lock auto publishing on the Deploys page.",
    docsUrl: "https://docs.netlify.com/deploy/manage-deploys/manage-deploys-overview/",
  };
}

function render(bad: ServiceDeploy, target?: ServiceDeploy): ReturnType<typeof vercel> {
  const service = bad.project?.id ?? "<service-id>";
  const body = JSON.stringify({ deployId: target?.id ?? "<previous-deploy-id>" });
  return {
    href: bad.project?.href ? `${bad.project.href}/deploys` : undefined,
    button: "Rollback",
    command: `curl -X POST https://api.render.com/v1/services/${service}/rollback -H "Authorization: Bearer $RENDER_API_KEY" -H "Content-Type: application/json" -d ${sq(body)}`,
    via: "API",
    caveat: "Rolling back from the dashboard turns off auto-deploy; from the API it doesn't. Seamwell's key is read-only, so this needs a key that can write.",
    docsUrl: "https://render.com/docs/rollbacks",
  };
}

function cloudflare(bad: ServiceDeploy, target?: ServiceDeploy): ReturnType<typeof vercel> {
  const account = bad.project?.account ?? "<account-id>";
  const project = bad.project?.id ?? "<project-name>";
  const id = target?.id ?? "<previous-deployment-id>";
  return {
    href: bad.project?.href,
    button: "Rollback to this deployment",
    command: `curl -X POST https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${project}/deployments/${id}/rollback -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"`,
    via: "API",
    caveat: "Only production deployments from the last 30 days can be restored. Seamwell's token is read-only, so this needs one with Pages Write.",
    docsUrl: "https://developers.cloudflare.com/pages/configuration/rollbacks/",
  };
}

const BUILD = { vercel, netlify, render, cloudflare };

/**
 * A rollback suggestion when the suspect commit went live in a production deploy on a supported
 * host. `liveDeployId` is the deploy the incident blames when there's no commit to match on.
 */
export function suggestRollback(deploys: ServiceDeploy[], sha: string | undefined, liveDeployId?: string): RollbackSuggestion | undefined {
  const hosted = deploys.filter((d) => ROLLBACK_PROVIDERS.has(d.service));
  const bad = hosted
    .filter((d) => d.ok && ((sha && d.sha === sha) || (liveDeployId && d.id === liveDeployId)))
    .sort((a, b) => b.at - a.at)[0];
  if (!bad) return undefined;
  const provider = bad.service as RollbackProvider;
  // The last deploy that went live before it, in the same project, with different code.
  const target = hosted
    .filter((d) => d.service === bad.service && d.ok && d.at < bad.at && d.project?.id === bad.project?.id && (!bad.sha || d.sha !== bad.sha))
    .sort((a, b) => b.at - a.at)[0];
  return { provider, providerName: NAME[provider], bad, ...(target ? { target } : {}), ...BUILD[provider](bad, target) };
}
