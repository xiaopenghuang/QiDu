import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sha256, validateRelease } from './package-release-lib.mjs';
const { values } = parseArgs({ options: { directory: { type: 'string' }, 'manifest-sha256': { type: 'string' }, zip: { type: 'string' }, 'zip-sha256': { type: 'string' }, help: { type: 'boolean' } }, strict: true });
if (values.help) console.log('node scripts/verify-release.mjs --directory <bundle> [--manifest-sha256 <trusted-sha256>] [--zip <archive> --zip-sha256 <trusted-sha256>]');
else {
  if (!values.directory) throw new Error('--directory is required.');
  for (const key of ['manifest-sha256', 'zip-sha256']) if (values[key] && !/^[a-fA-F0-9]{64}$/.test(values[key])) throw new Error('Invalid SHA-256: ' + key);
  const result = await validateRelease(resolve(values.directory), values['manifest-sha256']);
  let zipSha256 = null;
  if (values.zip) {
    if (!values['zip-sha256']) throw new Error('--zip-sha256 is required with --zip.');
    zipSha256 = await sha256(resolve(values.zip)); if (zipSha256 !== values['zip-sha256'].toLowerCase()) throw new Error('ZIP SHA-256 mismatch.');
  } else if (values['zip-sha256']) throw new Error('--zip is required with --zip-sha256.');
  console.log(JSON.stringify({ passed: true, version: result.manifest.application.version, electron: result.manifest.runtime.electron, files: result.fileCount, bytes: result.bytes, manifestSha256: result.manifestSha256, zipSha256, publisherAuthenticated: false, nativeApplicationTested: false }, null, 2));
}
