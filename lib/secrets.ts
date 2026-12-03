import { spawnSync } from "node:child_process";

/**
 * Where tokens live. The macOS Keychain, the Linux Secret Service or the Windows Credential Manager
 * when available; otherwise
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

/**
 * Windows Credential Manager, through PowerShell calling CredRead/CredWrite/CredDelete (advapi32).
 * No native module: PowerShell compiles the small wrapper below each time it runs. The secret goes
 * in on stdin (base64) and comes back on stdout (base64), never on a command line; the key travels
 * in the environment. Each call starts PowerShell (about a second), so values are cached here.
 * Generic credentials hold up to 2,560 bytes.
 */
const CRED_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SeamwellCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref CREDENTIAL cred, int flags);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr cred);
  public static string Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize];
      if (b.Length > 0) Marshal.Copy(c.CredentialBlob, b, 0, b.Length);
      return Encoding.UTF8.GetString(b);
    } finally { CredFree(p); }
  }
  public static bool Write(string target, string user, string value) {
    byte[] b = Encoding.UTF8.GetBytes(value);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; c.TargetName = target; c.UserName = user; c.Persist = 2;
    c.CredentialBlobSize = b.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(Math.Max(b.Length, 1));
    try {
      Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
      return CredWrite(ref c, 0);
    } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static bool Delete(string target) { return CredDelete(target, 1, 0); }
}
"@
$t = $env:SEAMWELL_CRED_TARGET
$u = $env:SEAMWELL_CRED_USER
$utf8 = [Text.Encoding]::UTF8
switch ($env:SEAMWELL_CRED_OP) {
  'get' {
    $v = [SeamwellCred]::Read($t)
    if ($null -eq $v) { exit 2 }
    [Console]::Out.Write([Convert]::ToBase64String($utf8.GetBytes($v)))
  }
  'set' {
    $v = $utf8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))
    if (-not [SeamwellCred]::Write($t, $u, $v)) { [Console]::Error.Write('CredWrite failed'); exit 1 }
  }
  'delete' { [void][SeamwellCred]::Delete($t) }
  'probe' {
    if (-not [SeamwellCred]::Write($t, $u, 'ok')) { exit 1 }
    $v = [SeamwellCred]::Read($t)
    [void][SeamwellCred]::Delete($t)
    if ($v -ne 'ok') { exit 1 }
  }
}
`;

function credCall(op: "get" | "set" | "delete" | "probe", key: string, input?: string) {
  return spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(CRED_SCRIPT, "utf16le").toString("base64")],
    {
      input: input ?? "",
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
      env: { ...process.env, SEAMWELL_CRED_OP: op, SEAMWELL_CRED_TARGET: `${SERVICE}:${key}`, SEAMWELL_CRED_USER: key },
    },
  );
}

const credCache = new Map<string, string | undefined>();

const windowsCredentials: SecretStore & { probe(): boolean } = {
  label: "Windows Credential Manager",
  get(key) {
    if (credCache.has(key)) return credCache.get(key);
    const r = credCall("get", key);
    const v = r.status === 0 ? Buffer.from(r.stdout.trim(), "base64").toString("utf8") : undefined;
    credCache.set(key, v);
    return v;
  },
  set(key, value) {
    if (Buffer.byteLength(value) > 2560) throw new Error("This token is too long for the Windows Credential Manager (2,560 bytes at most).");
    const r = credCall("set", key, Buffer.from(value, "utf8").toString("base64"));
    if (r.status !== 0) throw new Error(`Couldn't save the token to the Windows Credential Manager. ${r.stderr?.trim() ?? r.error?.message ?? ""}`.trim());
    credCache.set(key, value);
  },
  delete(key) {
    credCall("delete", key);
    credCache.delete(key);
  },
  /** One PowerShell start for the whole round trip. */
  probe() {
    return credCall("probe", `probe-${process.pid}-${Date.now()}`).status === 0;
  },
};

/** A store works only if a real round trip does (no D-Bus session, a locked keyring and so on fail here). */
function works(store: SecretStore) {
  if (store === windowsCredentials) return windowsCredentials.probe();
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
    const candidate =
      process.platform === "darwin" ? macosKeychain : process.platform === "linux" ? secretService : process.platform === "win32" ? windowsCredentials : null;
    if (candidate && works(candidate)) store = candidate;
    else if (mode === "keychain") throw new Error("SEAMWELL_SECRETS=keychain, but no working system keychain was found.");
  }
  g.__swSecretStore = store;
  return store;
}

export function storageLabel() {
  return secretStore()?.label ?? "a file only your user can read";
}

/** The Windows store itself, for a test that runs only on Windows. */
export const windowsCredentialStore = windowsCredentials;

/** Tests swap in an in-memory store (or null for the file). */
export function setSecretStoreForTests(store: SecretStore | null) {
  g.__swSecretStore = store;
}
