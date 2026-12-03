import type { ChildProcess, ChildProcessWithoutNullStreams, ExecFileException, SpawnOptions, SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";
import * as platform from "../bin/platform.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const impl = platform as any;

/**
 * Starting, finding and stopping other programs on macOS, Linux and Windows. The code lives in
 * bin/platform.mjs (plain JavaScript, so the launcher and scripts share it); this adds the types.
 * See that file for why Windows needs it: npm's `.cmd` shims, PATHEXT, no signals.
 */

type Opts = { env?: NodeJS.ProcessEnv | Record<string, string | undefined>; platform?: NodeJS.Platform };

/** The file a command would run, or undefined when it isn't installed. */
export const resolveCommand: (name: string, opts?: Opts) => string | undefined = impl.resolveCommand;

/** A command Seamwell runs itself (git), as an absolute path on Windows (PATH only, never the current folder). */
export const commandPath: (name: string, opts?: Opts) => string = impl.commandPath;

/** The absolute, nonexistent path a missing Windows command is started as (fails with ENOENT). */
export const notInstalled: (bin: string) => string = impl.notInstalled;

/** Whether a command is installed. */
export const hasCommand: (name: string, opts?: Opts) => boolean = impl.hasCommand;

/** The Node script an npm `.cmd` shim runs, if it is one. */
export const shimTarget: (file: string) => string | undefined = impl.shimTarget;

/** An environment variable, looked up without regard to case on Windows. */
export const envValue: (env: Record<string, string | undefined>, name: string, platform?: NodeJS.Platform) => string | undefined = impl.envValue;

/** One argument escaped for `cmd /d /s /c "<batch file> …"`. */
export const cmdArg: (arg: string) => string = impl.cmdArg;

/** How a command is actually started: program, arguments, and whether they're pre-quoted for cmd.exe. */
export const toolCommand: (bin: string, args?: string[], opts?: Opts) => { command: string; args: string[]; verbatim: boolean } = impl.toolCommand;

/** `spawn` for another program, found and started the right way for this OS. Always `windowsHide`. */
export const spawnTool: {
  (bin: string, args: string[], opts: SpawnOptions & { stdio: ["pipe", "pipe", "pipe"] | "pipe" }): ChildProcessWithoutNullStreams;
  (bin: string, args?: string[], opts?: SpawnOptions): ChildProcess;
} = impl.spawnTool;

/** `spawnSync`, the same way. */
export const spawnToolSync: (bin: string, args?: string[], opts?: SpawnSyncOptions) => SpawnSyncReturns<string | Buffer> = impl.spawnToolSync;

type ExecCb = (error: ExecFileException | null, stdout: string, stderr: string) => void;
/** `execFile`, the same way. */
export const execTool: (bin: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number; encoding?: BufferEncoding }, cb: ExecCb) => ChildProcess =
  impl.execTool;

/** Runs a program and collects its output. Rejects like `promisify(execFile)` does. */
export function execToolAsync(bin: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number } = {}) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    execTool(bin, args, { ...opts, encoding: "utf8" }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
  });
}

/** Stops a child and everything it started (`taskkill /T /F` on Windows; a signal, or a group signal, elsewhere). */
export const killTree: (child: ChildProcess | undefined, signal?: NodeJS.Signals, opts?: { group?: boolean; sync?: boolean; platform?: NodeJS.Platform }) => void = impl.killTree;

/** `p` relative to `cwd` when inside it (either slash, any case, on Windows). */
export const relPath: <T>(cwd: string | undefined, p: T, platform?: NodeJS.Platform) => T = impl.relPath;

/** Removes every `cwd/` prefix from text. */
export const stripCwd: <T>(text: T, cwd: string | undefined, platform?: NodeJS.Platform) => T = impl.stripCwd;

/** An environment with Windows' case-insensitive duplicates (Path/PATH) merged, the later one winning. */
export const childEnv: <T extends Record<string, string | undefined> | undefined>(env: T, platform?: NodeJS.Platform) => T = impl.childEnv;

/** Git for Windows' sh.exe (or `sh` on PATH), for shell scripts on Windows. */
export const gitShell: (opts?: Opts) => string | undefined = impl.gitShell;

export const isWindows = process.platform === "win32";
