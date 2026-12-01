import type { ServiceId } from "@/lib/board/types";

export const SERVICE_NAME: Record<ServiceId, string> = {
  github: "GitHub",
  vercel: "Vercel",
  sentry: "Sentry",
  stripe: "Stripe",
  posthog: "PostHog",
};

const CHIP: Record<ServiceId, string> = { github: "GH", vercel: "VC", sentry: "SE", stripe: "ST", posthog: "PH" };

/** Plain monogram rather than vendor logos. */
export function ServiceChip({ id }: { id: ServiceId }) {
  return (
    <span className="svc-chip" title={SERVICE_NAME[id]} aria-hidden="true">
      {CHIP[id]}
    </span>
  );
}
