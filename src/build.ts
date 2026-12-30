import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Build } from './protocol.js';

export function identify(): Build {
  let build = '0.10.0-archive';
  try {
    build = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
    }).trim();
  } catch {
    // A downloaded source archive has no Git metadata.
  }
  return { build, runtime: process.version };
}
