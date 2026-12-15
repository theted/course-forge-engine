#!/usr/bin/env node
// Checks that this engine copy matches its MANIFEST.sha256. Uses only Node's built-ins, so CI can run it
// before npm ci, and it works even when an edit has broken the rest of the engine.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReport } from '../lib/engine-files.mjs';

const { code, lines } = await verifyReport(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
for (const line of lines) console.log(line);
process.exitCode = code;
