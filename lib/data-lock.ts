import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * One Seamwell per data folder. The desktop app and `npx seamwell` both use ~/.seamwell, and two
 * servers writing the same thread index and worktrees would lose each other's changes. The server
 * claims the folder when it starts (instrumentation.ts); a second one finds the claim and stops
 * with a message saying where the first one is.
 *
 * The lock holds the pid and port only, never the launch token: agents run as you and could read it.
 */
export const ALREADY_RUNNING_EXIT = 3;

interface Holder {
  pid: number;
  port: number;
}

export type Claim = { ok: true; release: () => void } | { ok: false; holder: Holder; lockFile: string };

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else, so it's alive.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function listening(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = (v: boolean) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

function read(lockFile: string): Holder | null {
  try {
    const h = JSON.parse(fs.readFileSync(lockFile, "utf8")) as Partial<Holder>;
    return Number.isInteger(h.pid) && Number.isInteger(h.port) ? { pid: h.pid!, port: h.port! } : null;
  } catch {
    return null;
  }
}

/**
 * Takes the data folder for this server, unless another live Seamwell has it. A claim left by a
 * server that crashed or was killed (its process is gone, or nothing listens on its port, as after
 * a restart reuses the pid) is taken over.
 */
export async function claimDataDir(dataDir: string, port: number, pid = process.pid): Promise<Claim> {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lockFile = path.join(dataDir, "server.lock");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // wx: fails if the file exists, so two servers starting at once can't both win.
      fs.writeFileSync(lockFile, JSON.stringify({ pid, port }), { flag: "wx", mode: 0o600 });
      const release = () => {
        try {
          if (read(lockFile)?.pid === pid) fs.unlinkSync(lockFile);
        } catch {
          // Already gone.
        }
      };
      return { ok: true, release };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const holder = read(lockFile);
    if (holder && holder.pid !== pid && alive(holder.pid) && (await listening(holder.port))) {
      return { ok: false, holder, lockFile };
    }
    // Stale, half-written or our own: clear it and try again.
    try {
      fs.unlinkSync(lockFile);
    } catch {
      // Another server starting at the same moment removed it first.
    }
  }
  throw new Error(`Couldn't claim ${lockFile}`);
}

export function alreadyRunningMessage(dataDir: string, c: Extract<Claim, { ok: false }>) {
  // ~/.seamwell reads better than the full path (macOS and Linux; Windows has no ~).
  const home = os.homedir();
  const short = (p: string) => (process.platform !== "win32" && p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p);
  return (
    `Seamwell is already running at http://127.0.0.1:${c.holder.port} with the same data folder (${short(dataDir)}), ` +
    `maybe in the desktop app or another terminal. Use that one, or quit it and try again. ` +
    `If it isn't running, delete ${short(c.lockFile)}.`
  );
}
