import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RUNTIME } from '../dist/gen/runtime.js';

/** Load the generated runtime as a module so its request builder can be unit-tested. */
export async function buildRequest(ep, args, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aa-rt-'));
  const file = path.join(dir, 'rt.mjs');
  fs.writeFileSync(file, RUNTIME);
  const m = await import(pathToFileURL(file).href);
  return m.buildRequest(ep, args, opts);
}
