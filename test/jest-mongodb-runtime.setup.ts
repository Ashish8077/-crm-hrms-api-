import * as os from 'node:os';
import { createRequire } from 'node:module';
import * as path from 'node:path';

interface RuntimeAdaptersOptions {
  readonly runtimeAdapters?: {
    readonly os?: typeof os;
  };
}

interface RuntimeAdaptersModule {
  resolveRuntimeAdapters: (
    options?: RuntimeAdaptersOptions,
  ) => Promise<{ readonly os: typeof os }>;
}

/**
 * MongoDB driver >= 7.8.0 resolves Node's `os` runtime adapter via `await import('os')`,
 * which fails inside Jest's default CJS VM sandbox without `--experimental-vm-modules` and
 * causes empty client metadata (`Missing required sub-document 'driver'`). Supply Node's `os`
 * module for Jest test runs when no explicit `runtimeAdapters.os` override was provided.
 */
const mongooseEntry = require.resolve('mongoose');
const mongooseRequire = createRequire(mongooseEntry);
const mongodbEntry = mongooseRequire.resolve('mongodb');
const mongodbRequire = createRequire(mongodbEntry);
const runtimeAdaptersPath = path.resolve(
  path.dirname(mongodbEntry),
  'runtime_adapters.js',
);
const runtimeAdapters = mongodbRequire(
  runtimeAdaptersPath,
) as RuntimeAdaptersModule;

const originalResolveRuntimeAdapters = runtimeAdapters.resolveRuntimeAdapters;
runtimeAdapters.resolveRuntimeAdapters = async (
  options: RuntimeAdaptersOptions = {},
) => {
  if (options.runtimeAdapters?.os) {
    return originalResolveRuntimeAdapters(options);
  }
  return { os };
};
