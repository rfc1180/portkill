#!/usr/bin/env node
import { EXIT_CODES, runCli } from '../src/cli.js';

runCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = EXIT_CODES.ERROR;
  });
