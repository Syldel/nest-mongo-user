import {
  databaseNameOf,
  MONGO_DEFAULT_DATABASE,
  requireDatabaseTarget,
  requireWorkspaceDatabase,
  retiredDatabaseVariableWarning,
} from './database-target';

/**
 * Quelle base un processus a le droit d'ouvrir. Le développement a écrit sur la
 * production jusqu'au 2026-11-27 sans que rien ne le montre : ces règles sont
 * ce qui l'empêche désormais, en plus des droits Atlas.
 */
const SRV =
  'mongodb+srv://mongo-user-dev:s3cr%40t@cluster0.example.mongodb.net';

describe('databaseNameOf', () => {
  it('reads the database named after the host', () => {
    expect(
      databaseNameOf(`${SRV}/nest-mongo-user-dev?retryWrites=true&w=majority`),
    ).toBe('nest-mongo-user-dev');
  });

  // La forme qu'avait le `MONGO_URI` de production : l'hôte, puis les options.
  it('finds no database in a URI that stops at the host', () => {
    expect(databaseNameOf(SRV)).toBeNull();
    expect(databaseNameOf(`${SRV}/`)).toBeNull();
    expect(databaseNameOf(`${SRV}/?retryWrites=true`)).toBeNull();
  });

  it('reads it behind several hosts and without credentials', () => {
    expect(
      databaseNameOf(
        'mongodb://a:27017,b:27017,c:27017/app-test?replicaSet=rs0',
      ),
    ).toBe('app-test');
    expect(databaseNameOf('mongodb://localhost:27017/nest-mongo-user')).toBe(
      'nest-mongo-user',
    );
  });

  // Un « / » ou un « @ » encodé dans le mot de passe ne doit pas passer pour un nom de base.
  it('is not misled by an encoded password', () => {
    expect(
      databaseNameOf('mongodb+srv://u:p%2Fq%40r@host.example.net/app-dev'),
    ).toBe('app-dev');
  });

  it('refuses what is not a MongoDB connection string', () => {
    expect(() => databaseNameOf('postgres://host/db')).toThrow(
      'not a MongoDB connection string',
    );
  });
});

describe('requireDatabaseTarget', () => {
  it('lets development run on its own database', () => {
    expect(
      requireDatabaseTarget(`${SRV}/nest-mongo-user-dev`, 'development'),
    ).toBe('nest-mongo-user-dev');
  });

  it('lets the tests run on a test database', () => {
    expect(requireDatabaseTarget(`${SRV}/nest-mongo-user-test`, 'test')).toBe(
      'nest-mongo-user-test',
    );
  });

  // L'incident du 2026-11-27, verrouillé : une URI sans nom ouvrait la production, sans le dire.
  it.each([undefined, 'development', 'test', 'production'])(
    'refuses a URI that names no database (NODE_ENV=%p)',
    (nodeEnv) => {
      expect(() => requireDatabaseTarget(SRV, nodeEnv)).toThrow(
        `names no database, so the driver would open "${MONGO_DEFAULT_DATABASE}"`,
      );
    },
  );

  it('stops development on any database that is not a dev or test one', () => {
    expect(() =>
      requireDatabaseTarget(`${SRV}/nest-mongo-user`, 'development'),
    ).toThrow('the database "nest-mongo-user"');
    // Une restauration de la production nommée « …-test-restore » reste la production.
    expect(() =>
      requireDatabaseTarget(`${SRV}/accounts-test-restore`, 'development'),
    ).toThrow('the database "accounts-test-restore"');
    // Le suffixe, pas une sous-chaîne : « dev » au milieu d'un nom ne suffit pas.
    expect(() =>
      requireDatabaseTarget(`${SRV}/dev-accounts`, 'development'),
    ).toThrow('the database "dev-accounts"');
  });

  // `test`, l'ancienne base de production, reste ouvrable exprès : c'est le retour en arrière.
  it.each(['nest-mongo-user', 'test'])(
    'lets the production run on %p when it is named',
    (name) => {
      expect(requireDatabaseTarget(`${SRV}/${name}`, 'production')).toBe(name);
    },
  );

  // L'erreur inverse : la production déployée sur une URI de développement.
  it('stops the production on a dev or test database', () => {
    expect(() =>
      requireDatabaseTarget(`${SRV}/nest-mongo-user-dev`, 'production'),
    ).toThrow('from a production process');
  });

  it.each([undefined, '', '  '])('names a missing URI %p', (uri) => {
    expect(() => requireDatabaseTarget(uri, 'development')).toThrow(
      'MONGO_URI is not defined in environment variables',
    );
  });

  // L'URI porte le mot de passe : aucun message ne doit le recopier.
  it('never repeats the URI in its message', () => {
    for (const [uri, env] of [
      [SRV, 'development'],
      [`${SRV}/nest-mongo-user-dev`, 'production'],
    ] as const) {
      try {
        requireDatabaseTarget(uri, env);
        throw new Error('expected a refusal');
      } catch (error) {
        expect((error as Error).message).not.toContain('s3cr');
        expect((error as Error).message).not.toContain('cluster0');
      }
    }
  });
});

describe('requireWorkspaceDatabase', () => {
  it('lets development use its own workspace database', () => {
    expect(
      requireWorkspaceDatabase(
        'workspace-dev',
        'nest-mongo-user-dev',
        'development',
      ),
    ).toBe('workspace-dev');
  });

  it('lets the production use its workspace database', () => {
    expect(
      requireWorkspaceDatabase('workspace', 'nest-mongo-user', 'production'),
    ).toBe('workspace');
  });

  // Un repli sur la base des comptes défairait la séparation sans le dire.
  it('stops the service when the variable is missing, naming it', () => {
    for (const missing of [undefined, '', '  ']) {
      expect(() =>
        requireWorkspaceDatabase(missing, 'nest-mongo-user-dev', 'development'),
      ).toThrow(/WORKSPACE_DATABASE is not defined/);
    }
  });

  // Un déploiement qui n'a que l'ancienne variable doit dire laquelle poser à la place.
  it('names the variable it replaced when it is missing', () => {
    expect(() =>
      requireWorkspaceDatabase(undefined, 'nest-mongo-user', 'production'),
    ).toThrow(/replaced STRATEGIES_DATABASE on 2026-12-15/);
  });

  it('refuses the database of the accounts', () => {
    expect(() =>
      requireWorkspaceDatabase(
        'nest-mongo-user-dev',
        'nest-mongo-user-dev',
        'development',
      ),
    ).toThrow(/the database of the accounts/);
  });

  it('refuses a production database outside production', () => {
    expect(() =>
      requireWorkspaceDatabase(
        'workspace',
        'nest-mongo-user-dev',
        'development',
      ),
    ).toThrow(/outside production/);
  });

  it('refuses a development database in production', () => {
    expect(() =>
      requireWorkspaceDatabase('workspace-dev', 'test', 'production'),
    ).toThrow(/from a production process/);
  });

  it('refuses what is not a database name', () => {
    for (const name of ['workspace/dev', 'workspace.dev', 'a'.repeat(64)]) {
      expect(() =>
        requireWorkspaceDatabase(name, 'nest-mongo-user-dev', 'development'),
      ).toThrow(/is not a database name/);
    }
  });
});

describe('retiredDatabaseVariableWarning', () => {
  // Renommée le 2026-12-15 : une variable qu'on croit encore lue se retire au lieu de vieillir.
  it('names the old variable, its value and its replacement when it is still set', () => {
    const warning = retiredDatabaseVariableWarning('strategies');

    expect(warning).toContain(
      'STRATEGIES_DATABASE ("strategies") is no longer read',
    );
    expect(warning).toContain('WORKSPACE_DATABASE');
  });

  it('says nothing once it is removed', () => {
    expect(retiredDatabaseVariableWarning(undefined)).toBeNull();
  });
});
