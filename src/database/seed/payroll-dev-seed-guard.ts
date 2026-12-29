import * as fs from 'fs';
import * as path from 'path';

export const ALLOWED_DEV_SEED_DATABASE_NAME = 'crm_hrms_dev';

const PROTECTED_PROD_PATTERN =
  /(?:^|[_.\-/])(prod|production|live)(?:$|[_.\-/])/i;

function sanitizeTargetLabel(value: string): string {
  return value.trim();
}

function assertNotProductionIdentifier(label: string, kind: string): void {
  const normalized = sanitizeTargetLabel(label);
  if (!normalized) {
    return;
  }
  if (
    PROTECTED_PROD_PATTERN.test(normalized) ||
    normalized.toLowerCase().includes('prod')
  ) {
    throw new Error(
      `Refusing to run against protected ${kind} '${normalized}'. Production databases are strictly forbidden.`,
    );
  }
}

/**
 * Extracts and validates the database name from a MongoDB URI without
 * including credentials, hosts, or query strings in any thrown errors.
 */
export function extractMongoDatabaseNameSafe(mongodbUri?: string): string {
  const trimmed = mongodbUri?.trim() ?? '';
  if (!trimmed) {
    throw new Error(
      'Refusing to run: configured MONGODB_URI is missing or empty.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'Refusing to run: configured MONGODB_URI is invalid and cannot be verified.',
    );
  }

  if (parsed.protocol !== 'mongodb:' && parsed.protocol !== 'mongodb+srv:') {
    throw new Error(
      `Refusing to run: unsupported MongoDB URI protocol '${parsed.protocol}'.`,
    );
  }

  if (!parsed.hostname) {
    throw new Error(
      'Refusing to run: configured MONGODB_URI does not contain a valid hostname.',
    );
  }

  assertNotProductionIdentifier(parsed.hostname, 'database host');

  const dbName =
    parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim() ?? '';
  if (!dbName) {
    throw new Error(
      'Refusing to run: configured MONGODB_URI must specify an explicit target database name.',
    );
  }

  return dbName;
}

function extractMongoUriFromEnvText(rawEnv: string): string | undefined {
  for (const line of rawEnv.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const normalizedLine = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = normalizedLine.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = normalizedLine.slice(0, eqIndex).trim();
    if (key !== 'MONGODB_URI') {
      continue;
    }
    let val = normalizedLine.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    const cleanVal = val.trim();
    if (cleanVal) {
      return cleanVal;
    }
  }
  return undefined;
}

/**
 * Resolves MONGODB_URI following ConfigModule envFilePath precedence
 * (process.env -> .env.<NODE_ENV> -> .env) without mutating process.env
 * or logging secrets.
 */
export function resolveConfiguredMongoUri(params?: {
  nodeEnv?: string;
  cwd?: string;
  processEnv?: NodeJS.ProcessEnv;
}): string | undefined {
  const processEnv = params?.processEnv ?? process.env;
  const fromProcess = processEnv.MONGODB_URI?.trim();
  if (fromProcess) {
    return fromProcess;
  }

  const nodeEnv = params?.nodeEnv ?? processEnv.NODE_ENV ?? 'production';
  const cwd = params?.cwd ?? process.cwd();
  const candidates = [`.env.${nodeEnv}`, '.env'];

  for (const relPath of candidates) {
    const absPath = path.resolve(cwd, relPath);
    if (!fs.existsSync(absPath)) {
      continue;
    }
    const uri = extractMongoUriFromEnvText(fs.readFileSync(absPath, 'utf8'));
    if (uri) {
      return uri;
    }
  }

  return undefined;
}

/**
 * Enforces strict development-only database execution for payroll dev seeders.
 * Rejects production, test, staging, unverified URIs, empty DB names, and
 * non-development database names, failing closed before any writes occur.
 */
export function assertStrictDevDatabaseIdentity(params: {
  nodeEnv?: string;
  databaseName?: string;
  mongodbUri?: string;
  expectedDatabaseName?: string;
}): void {
  const expectedDb = sanitizeTargetLabel(
    params.expectedDatabaseName ?? ALLOWED_DEV_SEED_DATABASE_NAME,
  );
  if (!expectedDb) {
    throw new Error(
      'Refusing to run: expected development database name is empty.',
    );
  }
  assertNotProductionIdentifier(expectedDb, 'database');

  if (params.nodeEnv !== 'development') {
    throw new Error(
      `Refusing to run: NODE_ENV must be 'development' (received '${String(params.nodeEnv ?? 'undefined')}').`,
    );
  }

  let uriDbName: string | undefined;
  if (params.mongodbUri !== undefined) {
    uriDbName = extractMongoDatabaseNameSafe(params.mongodbUri);
    assertNotProductionIdentifier(uriDbName, 'database');
    if (uriDbName !== expectedDb) {
      throw new Error(
        `Refusing to run: MONGODB_URI target database must be '${expectedDb}' (received '${uriDbName}').`,
      );
    }
  }

  let runtimeDbName: string | undefined;
  if (params.databaseName !== undefined) {
    runtimeDbName = sanitizeTargetLabel(params.databaseName);
    if (!runtimeDbName) {
      throw new Error(
        'Refusing to run: resolved MongoDB database name is empty.',
      );
    }
    assertNotProductionIdentifier(runtimeDbName, 'database');
    if (runtimeDbName !== expectedDb) {
      throw new Error(
        `Refusing to run: target database must be '${expectedDb}' (received '${runtimeDbName}').`,
      );
    }
  }

  if (uriDbName === undefined && runtimeDbName === undefined) {
    throw new Error(
      'Refusing to run: target MongoDB database identity could not be verified.',
    );
  }

  if (
    uriDbName !== undefined &&
    runtimeDbName !== undefined &&
    uriDbName !== runtimeDbName
  ) {
    throw new Error(
      `Refusing to run: database mismatch between URI ('${uriDbName}') and connection ('${runtimeDbName}').`,
    );
  }
}

export function assertSeedWriteConfirmed(params: {
  mode: string;
  confirmed: boolean;
}): void {
  if (params.mode !== 'dry-run' && !params.confirmed) {
    throw new Error(
      `Explicit confirmation is required for '${params.mode}'. Pass '--confirm' or set CONFIRM_PAYROLL_TEST_SEED=YES, or pass '--dry-run'.`,
    );
  }
}

export function assertPreBootstrapDevSeedSafety(params: {
  mode: string;
  confirmed: boolean;
  nodeEnv?: string;
  mongodbUri?: string;
  cwd?: string;
  processEnv?: NodeJS.ProcessEnv;
  expectedDatabaseName?: string;
}): void {
  const effectiveNodeEnv =
    params.nodeEnv ?? (params.processEnv ?? process.env).NODE_ENV;
  const resolvedUri =
    params.mongodbUri ??
    resolveConfiguredMongoUri({
      nodeEnv: effectiveNodeEnv,
      cwd: params.cwd,
      processEnv: params.processEnv,
    });

  assertStrictDevDatabaseIdentity({
    nodeEnv: effectiveNodeEnv,
    mongodbUri: resolvedUri ?? '',
    expectedDatabaseName: params.expectedDatabaseName,
  });

  assertSeedWriteConfirmed({
    mode: params.mode,
    confirmed: params.confirmed,
  });
}
