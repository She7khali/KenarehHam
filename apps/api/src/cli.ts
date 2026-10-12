import { pipeline } from 'node:stream/promises';
import { BackupFormatError, openStream, sealStream } from './backup';
import { readSecret } from './config';
import { Keyring } from './crypto';

/**
 * Small command line tool that runs inside the API container (where the master key is mounted), used by
 * ./kenareham.sh for backups:
 *
 *   node dist/cli.js seal   encrypts stdin to stdout (a backup file)
 *   node dist/cli.js open   decrypts and verifies stdin to stdout; fails if anything was changed or cut off
 *
 * Nothing is ever written to disk by this tool.
 */
async function main() {
  const command = process.argv[2];
  if (command !== 'seal' && command !== 'open') {
    console.error('Usage: node dist/cli.js seal|open   (reads stdin, writes stdout)');
    process.exit(2);
  }
  const hex = readSecret(process.env, 'MASTER_KEY');
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    console.error('The master key is missing or invalid (MASTER_KEY or MASTER_KEY_FILE: 64 hex characters).');
    process.exit(2);
  }
  const keyring = new Keyring({ 0: Buffer.from(hex, 'hex') });
  await pipeline(process.stdin, command === 'seal' ? sealStream(keyring) : openStream(keyring), process.stdout);
}

main().catch((err) => {
  console.error(err instanceof BackupFormatError ? err.message : `Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
