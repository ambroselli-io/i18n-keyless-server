#!/usr/bin/env node
// Sends an anonymous boot ping to the SaaS. Called from entrypoint.sh with two
// arguments: install_id and version. Errors are swallowed: a failed ping must
// never prevent the instance from starting.
import https from 'node:https';

const [install_id, version] = process.argv.slice(2);
if (!install_id) process.exit(0);

const data = JSON.stringify({ install_id, version: version || 'unknown' });

const req = https.request(
  'https://api.i18n-keyless.com/self-hosted/ping',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    timeout: 10_000,
  },
  () => {},
);
req.on('error', () => {});
req.on('timeout', () => req.destroy());
req.end(data);
