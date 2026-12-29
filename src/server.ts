import { hostname } from 'node:os';
import { startServer } from './supervisor.js';

const host = process.env.HOST || (process.argv.includes('--lan') ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 8090);
const navDelay = Number(process.env.NAV_DELAY_MS || 0);
if (!Number.isInteger(port) || port < 0 || port > 65535 ||
    !Number.isInteger(navDelay) || navDelay < 0 || navDelay > 5000) {
  throw new Error('Expected PORT between 0 and 65535 and NAV_DELAY_MS between 0 and 5000');
}

const app = await startServer({ host, port, navDelay, onFailure(error) {
  console.error(error);
  process.exitCode = 1;
} });
console.log(`SimIsland  ${app.info.build}  Node ${app.info.runtime}  ${app.world.revision}
Generation, navigation, simulation and networking ready
Listening on ${host} port ${app.port}`);
if (host === '0.0.0.0' || host === '::') {
  const name = hostname().split('.')[0].toLowerCase();
  console.log(`Open http://${name}.local:${app.port}/ on the browser machine or use the server's LAN IP.
Trusted LAN only. Connected browsers share control of this run.`);
} else {
  const address = host.includes(':') ? `[${host}]` : host;
  console.log(`Open http://${address}:${app.port}/`);
}
if (navDelay) console.log(`Navigation delay test enabled: ${navDelay} ms`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close(); });
}
