import { getConfig, saveConfig } from "../board/config";
import type { Connector, ServiceId } from "../board/types";
import { refreshTokens } from "./github";

/** Renew a signed-in token this long before it expires. */
const EARLY_MS = 10 * 60_000;

const g = globalThis as unknown as { __swRefreshing?: Map<ServiceId, Promise<Record<string, string>>> };
const inflight = (g.__swRefreshing ??= new Map());

/**
 * The connection's settings with a usable token: a signed-in token close to expiring is renewed
 * first, and the new one saved. Refresh tokens are single-use, so one renewal at a time per tool.
 * Pasted tokens (no refresh token) come back unchanged. Throws when the sign-in can't be renewed.
 */
export async function freshConfig(c: Connector, cfg: Record<string, string>, now = Date.now()): Promise<Record<string, string>> {
  if (c.id !== "github" || !cfg.refreshToken || !cfg.tokenExpires) return cfg;
  if (Number(cfg.tokenExpires) - now > EARLY_MS) return cfg;
  let p = inflight.get(c.id);
  if (!p) {
    p = (async () => {
      // Another request may have renewed it already: use what's saved now.
      const saved = getConfig(c.id) ?? cfg;
      if (saved.tokenExpires && Number(saved.tokenExpires) - now > EARLY_MS) return saved;
      const t = await refreshTokens(saved.refreshToken ?? cfg.refreshToken);
      const next = { ...saved, token: t.token, ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}), ...(t.tokenExpires ? { tokenExpires: t.tokenExpires } : {}) };
      saveConfig(c, next);
      return next;
    })().finally(() => inflight.delete(c.id));
    inflight.set(c.id, p);
  }
  return p;
}
