import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

export interface OpenerCommand {
  command: string;
  args: string[];
}

/** Select the desktop opener without invoking a shell for POSIX platforms. */
export function openerCommand(file: string, platform: NodeJS.Platform = process.platform): OpenerCommand {
  if (platform === 'darwin') return { command: 'open', args: [file] };
  if (platform === 'win32') return { command: 'cmd.exe', args: ['/d', '/s', '/c', 'start', '""', file] };
  return { command: 'xdg-open', args: [file] };
}

type SpawnLike = (command: string, args: string[], options: SpawnOptions) => ChildProcess;

/**
 * Launch a report in the user's desktop handler. Resolves after the opener
 * exits successfully. A launcher that stays alive is detached after a grace
 * period so it cannot hold the CLI open; a missing opener or non-zero exit
 * rejects so the caller can record a warning.
 */
export async function openReport(
  file: string,
  options: { platform?: NodeJS.Platform; spawn?: SpawnLike; timeoutMs?: number } = {},
): Promise<void> {
  const { command, args } = openerCommand(file, options.platform);
  const launch = options.spawn ?? spawn;
  const timeoutMs = options.timeoutMs ?? 10_000;
  await new Promise<void>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = launch(command, args, { detached: true, stdio: 'ignore' });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      child.unref();
      if (error) reject(error);
      else resolve();
    };
    child.once('error', error => finish(error));
    timer = setTimeout(() => finish(), timeoutMs);
    child.once('exit', (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`Report opener exited with ${signal ?? `code ${code}`}`));
    });
  });
}