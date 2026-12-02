import { deleteConfig, resolveValues, saveConfig, view } from "@/lib/board/config";
import { connector, DEMO, invalidate, remember, runRecorded } from "@/lib/board/service";
import { getPrefs, savePrefs } from "@/lib/prefs";
import { endSignIn, signInResult } from "@/lib/oauth/github";
import { body, error, guard, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Tests the credentials against the live API first, and only saves them if that works. */
export async function PUT(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  if (DEMO) return error(400, "Connections can't be changed in demo mode.");

  const b = await body<{ values: Record<string, unknown>; signin: string }>(req);
  const incoming = b.values ?? {};
  // Saving from Sign in with GitHub: the token comes from the finished sign-in on this server, not the form.
  const signedIn = typeof b.signin === "string" && c.id === "github" ? signInResult(b.signin) : undefined;
  if (typeof b.signin === "string" && !signedIn) return error(400, "That sign-in has ended. Sign in again.");
  const { values: resolved, error: invalid } = resolveValues(c, signedIn ? { ...incoming, token: "" } : incoming);
  if (!resolved) return error(400, invalid ?? "Check the fields.");
  const values = signedIn
    ? {
        ...resolved,
        token: signedIn.token,
        ...(signedIn.refreshToken ? { refreshToken: signedIn.refreshToken } : {}),
        ...(signedIn.tokenExpires ? { tokenExpires: signedIn.tokenExpires } : {}),
        ...(signedIn.login ? { account: signedIn.login } : {}),
      }
    : resolved;

  // Recorded, so Inspect can show what went wrong when the test fails.
  const snap = await runRecorded(c, values);
  if (!snap.ok) return error(400, `Not saved. ${snap.error}`);

  saveConfig(c, values);
  if (signedIn) endSignIn(b.signin!);
  remember(snap);
  // A tool you connect goes on the board. A stack you picked by hand is only ever added to.
  const stack = getPrefs().stack;
  if (stack && !stack.includes(c.id)) savePrefs({ stack: [...stack, c.id] });
  return json({ connection: view(c), snapshot: snap });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const blocked = guard(req);
  if (blocked) return blocked;
  const c = connector((await params).id);
  if (!c) return error(404, "Unknown service.");
  if (DEMO) return error(400, "Connections can't be changed in demo mode.");
  deleteConfig(c);
  invalidate(c.id);
  return json({ connection: view(c) });
}
