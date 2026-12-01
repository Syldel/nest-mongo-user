import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { describePlan } from '../src/pairs/pairs-migration';
import { PairsMigrationService } from '../src/pairs/pairs-migration.service';

/**
 * Déplace les paires de `tradingSettings` vers la collection `pairs`
 * (étape 5a). Voir `src/pairs/pairs-migration.ts` pour ce qu'elle garantit.
 *
 *   npm run migrate:pairs              # à blanc : dit ce qu'elle ferait
 *   npm run migrate:pairs -- --apply   # l'écrit
 *
 * La base visée est celle de `MONGO_URI`, contrôlée et journalisée au
 * démarrage (`src/database/database-target.ts`). Vers la production, le dire
 * dans la commande : voir le README, « Which database ».
 *
 * Sort avec le code 1 si un compte est refusé : il n'a pas été migré, et la
 * sortie dit pourquoi.
 *
 * Le bot n'a pas besoin d'être prévenu : `/internal/users` rend les mêmes
 * paires, dans le même ordre, avant et après.
 */
async function bootstrap(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) {
    console.error(
      `Unknown argument(s): ${unknown.join(' ')}. Only --apply is accepted.`,
    );
    process.exit(2);
  }
  const apply = args.includes('--apply');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  let refused = 0;
  try {
    const outcomes = await app.get(PairsMigrationService).run(apply);

    console.log('');
    for (const outcome of outcomes) {
      for (const line of describePlan(outcome.plan)) console.log(line);
    }

    const count = (status: string) =>
      outcomes.filter((outcome) => outcome.status === status).length;
    refused = count('refused');
    console.log('');
    console.log(
      `${outcomes.length} account(s): ${count('applied')} migrated, ` +
        `${count('planned')} to migrate, ${count('nothing')} with nothing to move, ` +
        `${refused} refused.`,
    );
    if (!apply && count('planned') > 0) {
      console.log(
        'Dry run: nothing was written. Run `npm run migrate:pairs -- --apply` to move them.',
      );
    }
  } finally {
    await app.close();
  }

  if (refused > 0) process.exit(1);
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
