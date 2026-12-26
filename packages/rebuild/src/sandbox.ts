import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface Limits {
  seconds: number;
  /** Memory of each process. The container limit bounds the whole job. */
  memoryMb: number;
  /** Size of the only writable folders that are not outputs. */
  diskMb: number;
  /** Largest file any process may write. */
  fileMb: number;
  processes: number;
}
export const DEFAULT_LIMITS: Limits = { seconds: 600, memoryMb: 6144, diskMb: 2048, fileMb: 1024, processes: 128 };

export interface SandboxRun {
  command: string[];
  /** Read-only inputs, host path to sandbox path. */
  read?: Record<string, string>;
  /** Folder that becomes /out. */
  out?: string;
  /** Fixed values only. Nothing from the host environment is passed in. */
  env?: Record<string, string>;
  tools: string;
  limits?: Partial<Limits>;
}
export interface SandboxResult {
  code: number | null;
  timedOut: boolean;
  log: string;
}

const LOG_LIMIT = 256 * 1024;

/**
 * Runs one command with no network, no host environment, no secrets, a read-only system, its own process
 * and user namespaces, and no capabilities. Everything it writes is thrown away except /out.
 */
export function runSandboxed(run: SandboxRun): Promise<SandboxResult> {
  const limits = { ...DEFAULT_LIMITS, ...run.limits };
  const mb = 1024 * 1024;
  const size = String(limits.diskMb * mb);
  const args = [
    ...['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--clearenv'],
    ...['--uid', '65534', '--gid', '65534', '--hostname', 'sandbox'],
    ...['--ro-bind', '/usr', '/usr'],
    ...['bin', 'lib', 'lib64'].flatMap((d) => (existsSync(`/usr/${d}`) ? ['--symlink', `usr/${d}`, `/${d}`] : [])),
    ...['--proc', '/proc', '--dev', '/dev'],
    ...['--size', size, '--tmpfs', '/tmp', '--size', size, '--tmpfs', '/work'],
    ...['--ro-bind', run.tools, '/tools', '--ro-bind', process.execPath, '/opt/node'],
    ...Object.entries(run.read ?? {}).flatMap(([from, to]) => ['--ro-bind', from, to]),
    ...(run.out ? ['--bind', run.out, '/out'] : []),
    ...Object.entries({ PATH: '/opt:/usr/bin', HOME: '/work', LANG: 'C.UTF-8', ...run.env }).flatMap(([k, v]) => [
      '--setenv',
      k,
      v,
    ]),
    ...['--chdir', '/work', '--remount-ro', '/'],
    // Applied inside the namespaces, so the process limit counts only this sandbox.
    ...['prlimit', `--data=${limits.memoryMb * mb}`, `--fsize=${limits.fileMb * mb}`, '--core=0', '--nofile=1024'],
    ...[`--nproc=${limits.processes}`, `--cpu=${limits.seconds * 8}`, '--'],
    ...run.command,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('bwrap', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env['PATH'] ?? '' } });
    let log = '';
    let cut = false;
    const add = (chunk: Buffer) => {
      if (cut) return;
      log += chunk.toString('utf8');
      if (log.length > LOG_LIMIT) {
        log = `${log.slice(0, LOG_LIMIT)}\n[log cut here]`;
        cut = true;
      }
    };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, limits.seconds * 1000);
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`could not start the sandbox: ${e.message}`));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, log: plain(log) });
    });
  });
}

/** Removes terminal control sequences, which a hostile build could use to forge a log. */
export const plain = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');

/** Proves the sandbox works on this machine. The worker refuses jobs when this fails. */
export async function checkSandbox(tools: string): Promise<string | null> {
  const script = [
    'test "$(id -u)" = 65534 || { echo "wrong user"; exit 1; }',
    'grep -q "^CapEff:\\s*0*$" /proc/self/status || { echo "has capabilities"; exit 1; }',
    'test "$(tail -n +3 /proc/net/dev | grep -vc "^ *lo:")" = 0 || { echo "has network"; exit 1; }',
    'if touch /usr/x /tools/x /x 2>/dev/null; then echo "system is writable"; exit 1; fi',
    'test -z "$VKSCOPE_CANARY" || { echo "environment leaked"; exit 1; }',
    'echo ready',
  ].join('\n');
  process.env['VKSCOPE_CANARY'] = 'set';
  try {
    const r = await runSandboxed({ command: ['sh', '-c', script], tools, limits: { seconds: 10 } });
    return r.code === 0 && r.log.trim() === 'ready' ? null : r.log.trim() || `exit ${r.code}`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    delete process.env['VKSCOPE_CANARY'];
  }
}
