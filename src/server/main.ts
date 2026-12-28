// Entry point of the hosted server. Settings come from the environment (see config.ts); secrets are never logged.
import { configFromEnv } from './config.ts';
import { startServer } from './app.ts';

async function main() {
  const cfg = configFromEnv(process.env);
  const run = await startServer(cfg);
  console.log(JSON.stringify({ ev: 'listening', port: run.port, base: cfg.baseUrl, issuer: cfg.issuer, roles: cfg.roles }));
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { run.close().then(() => process.exit(0)); });
}
main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
