import { spawnSync } from "node:child_process";

/**
 * Where tokens live. The macOS Keychain or the Linux Secret Service when available; otherwise
 * `lib/board/config.ts` keeps them in its owner-only file. Secrets are always passed to the
 * helper tools on stdin, never as arguments, so they don't show up in a process listing.
 *
 * SEAMWELL_SECRETS = "auto" (default) | "keychain" | "file".
 */
export interface SecretStore {
  label: string;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

const SERVICE = process.env.SEAMWELL_KEYCHAIN_SERVICE ?? "Seamwell";

/** `security -i` reads commands from stdin; quote each argument for its tokenizer. */
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const macosKeychain: SecretStore = {
  label: "macOS Keychain",
  get(key) {
    const r = spawnSync("security", ["find-generic-password", "-s", SERVICE, "-a", key, "-w"], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.replace(/\n$/, "") : undefined;
  },
  set(key, value) {
    if (/[\r\n]/.test(value)) throw new Error("Tokens can't contain line breaks.");
    const r = spawnSync("security", ["-i"], {
      input: `add-generic-password -U -s ${q(SERVICE)} -a ${q(key)} -l ${q(`${SERVICE}: ${key}`)} -w ${q(value)}\n`,
      encoding: "utf8",
    });
    // `security -i` exits 0 even when a command fails, so confirm by reading it back.
    if (r.error || this.get(key) !== value) throw new Error(`Couldn't save the token to the Keychain. ${r.stderr?.trim() ?? ""}`.trim());
  },
  delete(key) {
    spawnSync("security", ["delete-generic-password", "-s", SERVICE, "-a", key], { encoding: "utf8" });
  },
};

const secretService: SecretStore = {
  label: "Secret Service",
  get(key) {
    const r = spawnSync("secret-tool", ["lookup", "service", SERVICE, "account", key], { encoding: "utf8" });
    return r.status === 0 && r.stdout ? r.stdout.replace(/\n$/, "") : undefined;
  },
  set(key, value) {
    const r = spawnSync("secret-tool", ["store", "--label", `${SERVICE}: ${key}`, "service", SERVICE, "account", key], {
      input: value,
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`Couldn't save the token to the Secret Service. ${r.stderr?.trim() ?? ""}`.trim());
  },
  delete(key) {
    spawnSync("secret-tool", ["clear", "service", SERVICE, "account", key], { encoding: "utf8" });
  },
};

/** A store works only if a real round trip does (no D-Bus session, a locked keyring and so on fail here). */
function works(store: SecretStore) {
  const key = `probe-${process.pid}-${Date.now()}`;
  try {
    store.set(key, "ok");
    const ok = store.get(key) === "ok";
    store.delete(key);
    return ok;
  } catch {
    return false;
  }
}

const g = globalThis as unknown as { __swSecretStore?: SecretStore | null };

/** The system store to use, or null for the owner-only file. Probed once per server. */
export function secretStore(): SecretStore | null {
  if (g.__swSecretStore !== undefined) return g.__swSecretStore;
  const mode = process.env.SEAMWELL_SECRETS ?? "auto";
  let store: SecretStore | null = null;
  if (mode !== "file") {
    const candidate = process.platform === "darwin" ? macosKeychain : process.platform === "linux" ? secretService : null;
    if (candidate && works(candidate)) store = candidate;
    else if (mode === "keychain") throw new Error("SEAMWELL_SECRETS=keychain, but no working system keychain was found.");
  }
  g.__swSecretStore = store;
  return store;
}

export function storageLabel() {
  return secretStore()?.label ?? "a file only your user can read";
}

/** Tests swap in an in-memory store (or null for the file). */
export function setSecretStoreForTests(store: SecretStore | null) {
  g.__swSecretStore = store;
}
