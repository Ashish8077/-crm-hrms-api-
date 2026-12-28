import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertPreBootstrapDevSeedSafety,
  assertStrictDevDatabaseIdentity,
  extractMongoDatabaseNameSafe,
  resolveConfiguredMongoUri,
} from './payroll-dev-seed-guard';

describe('payroll-dev-seed-guard', () => {
  describe('extractMongoDatabaseNameSafe', () => {
    it('extracts database name cleanly from mongodb+srv and mongodb URIs', () => {
      expect(
        extractMongoDatabaseNameSafe(
          'mongodb+srv://devUser:superSecret99@cluster0.example.net/crm_hrms_dev?retryWrites=true',
        ),
      ).toBe('crm_hrms_dev');

      expect(
        extractMongoDatabaseNameSafe('mongodb://127.0.0.1:27017/crm_hrms_dev'),
      ).toBe('crm_hrms_dev');
    });

    it('fails closed on missing, invalid, or credential-bearing URIs without exposing secrets', () => {
      expect(() => extractMongoDatabaseNameSafe(undefined)).toThrow(
        /missing or empty/i,
      );
      expect(() => extractMongoDatabaseNameSafe('   ')).toThrow(
        /missing or empty/i,
      );

      let malformedError = '';
      try {
        extractMongoDatabaseNameSafe('not-a-uri://secretUser:secretPass@bad');
      } catch (err) {
        malformedError = (err as Error).message;
      }
      expect(malformedError).toMatch(/unsupported MongoDB URI protocol/i);
      expect(malformedError).not.toContain('secretUser');
      expect(malformedError).not.toContain('secretPass');

      expect(() => extractMongoDatabaseNameSafe(':::bad-uri:::')).toThrow(
        /invalid/i,
      );

      expect(() =>
        extractMongoDatabaseNameSafe(
          'mongodb+srv://user:pass@cluster0.example.net/',
        ),
      ).toThrow(/explicit target database name/i);

      expect(() =>
        extractMongoDatabaseNameSafe(
          'mongodb+srv://user:pass@prod-cluster.example.net/crm_hrms_dev',
        ),
      ).toThrow(/protected database host/i);
    });
  });

  describe('assertStrictDevDatabaseIdentity', () => {
    it('allows NODE_ENV=development matching crm_hrms_dev', () => {
      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
          databaseName: 'crm_hrms_dev',
          mongodbUri: 'mongodb://127.0.0.1:27017/crm_hrms_dev',
        }),
      ).not.toThrow();
    });

    it('rejects production, test, staging, and undefined NODE_ENV values', () => {
      for (const badEnv of ['production', 'test', 'staging', '', undefined]) {
        expect(() =>
          assertStrictDevDatabaseIdentity({
            nodeEnv: badEnv,
            databaseName: 'crm_hrms_dev',
            mongodbUri: 'mongodb://127.0.0.1:27017/crm_hrms_dev',
          }),
        ).toThrow(/NODE_ENV must be 'development'/);
      }
    });

    it('rejects production DB names, other non-dev DBs, empty DBs, and mismatched URI vs connection DBs', () => {
      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
          databaseName: 'crm_hrms_prod',
        }),
      ).toThrow(/protected database/i);

      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
          databaseName: 'crm_hrms_staging',
        }),
      ).toThrow(/crm_hrms_dev/);

      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
          databaseName: '',
        }),
      ).toThrow(/empty/i);

      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
        }),
      ).toThrow(/could not be verified/i);

      expect(() =>
        assertStrictDevDatabaseIdentity({
          nodeEnv: 'development',
          databaseName: 'crm_hrms_dev',
          mongodbUri: 'mongodb://127.0.0.1:27017/other_db',
        }),
      ).toThrow(/crm_hrms_dev/);
    });
  });

  describe('assertPreBootstrapDevSeedSafety', () => {
    it('blocks execution before any bootstrap or DB write when env/URI targets non-dev DB', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-guard-test-'));
      try {
        fs.writeFileSync(
          path.join(tmpDir, '.env.development'),
          'MONGODB_URI=mongodb://127.0.0.1:27017/crm_hrms_prod\n',
          'utf8',
        );

        let bootstrapCalled = false;
        const fakeBootstrapAndWrite = (opts: {
          mode: string;
          confirmed: boolean;
          nodeEnv?: string;
        }) => {
          assertPreBootstrapDevSeedSafety({
            mode: opts.mode,
            confirmed: opts.confirmed,
            nodeEnv: opts.nodeEnv,
            cwd: tmpDir,
            processEnv: { NODE_ENV: opts.nodeEnv },
          });
          bootstrapCalled = true;
        };

        expect(() =>
          fakeBootstrapAndWrite({
            mode: 'seed',
            confirmed: true,
            nodeEnv: 'development',
          }),
        ).toThrow(/protected database/i);
        expect(bootstrapCalled).toBe(false);

        fs.writeFileSync(
          path.join(tmpDir, '.env.development'),
          'MONGODB_URI=mongodb://127.0.0.1:27017/crm_hrms_dev\n',
          'utf8',
        );
        expect(() =>
          fakeBootstrapAndWrite({
            mode: 'seed',
            confirmed: true,
            nodeEnv: 'test',
          }),
        ).toThrow(/NODE_ENV must be 'development'/);
        expect(bootstrapCalled).toBe(false);

        expect(() =>
          fakeBootstrapAndWrite({
            mode: 'seed',
            confirmed: false,
            nodeEnv: 'development',
          }),
        ).toThrow(/--confirm/);
        expect(bootstrapCalled).toBe(false);

        expect(() =>
          fakeBootstrapAndWrite({
            mode: 'dry-run',
            confirmed: false,
            nodeEnv: 'development',
          }),
        ).not.toThrow();
        expect(bootstrapCalled).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('resolves processEnv.MONGODB_URI before env files without mutating processEnv', () => {
      const envCopy: NodeJS.ProcessEnv = {
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/crm_hrms_dev',
      };
      expect(
        resolveConfiguredMongoUri({
          nodeEnv: 'development',
          cwd: process.cwd(),
          processEnv: envCopy,
        }),
      ).toBe('mongodb://127.0.0.1:27017/crm_hrms_dev');
    });
  });

  describe('Application startup isolation', () => {
    it('does not wire development payroll seeders into AppModule, main, core seed, or AttendanceModule', () => {
      const srcRoot = path.resolve(__dirname, '..', '..');
      const guardedFiles = [
        path.join(srcRoot, 'app.module.ts'),
        path.join(srcRoot, 'main.ts'),
        path.join(srcRoot, 'database', 'seed', 'seed.ts'),
        path.join(srcRoot, 'modules', 'attendance', 'attendance.module.ts'),
      ];

      for (const filePath of guardedFiles) {
        const contents = fs.readFileSync(filePath, 'utf8');
        expect(contents).not.toMatch(/payroll-test-data-emp0030/);
        expect(contents).not.toMatch(/payroll-test-data-all-dev/);
      }
    });
  });
});
