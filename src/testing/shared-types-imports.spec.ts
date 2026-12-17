import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * ============================================================================
 * 🛑 LE SERVICE DU COMPTE N'IMPORTE QUE LE CONTRAT DU COMPTE
 *
 * `@syldel/trading-shared-types` est entré dans ce service le 2026-12-01
 * (étape 5a), pour une seule raison : que le compte contrôle une paire avec
 * le même code que l'app, et rende la forme que le bot et l'app lisent.
 *
 * Le paquet porte bien plus : le catalogue des indicateurs, la grammaire du
 * rule-builder, la validation du sens d'une stratégie, le backtest. Le
 * **sens** d'une stratégie appartient au bot ; un compte qui se mettrait à le
 * juger deviendrait une seconde autorité, libre de diverger d'un bot plus
 * récent. D'où cette liste : seules les **valeurs** du contrat du compte
 * s'importent. Un `import type` est libre, effacé à la compilation.
 *
 * Ajouter un nom ici est une décision, à justifier à côté de lui.
 * ============================================================================
 */

const PACKAGE = '@syldel/trading-shared-types';

const ALLOWED_VALUE_IMPORTS: readonly string[] = [
  // Les paires (`exchange-pairs.ts`), étape 5a.
  'checkPairDocument',
  'checkPairCreate',
  'checkPairWrite',
  'checkExpectedVersion',
  'checkExchangeKey',
  'checkExchangeSwitch',
  // Ce que le bot lit d'une paire : sans la provenance (contrat 0.43.0, qui a
  // retiré `pairDocumentOf`), avec l'id et la version (0.49.0, qui a renommé
  // `exchangePairOf`).
  'botPairOf',
  'MAX_PAIRS_PER_ACCOUNT',
  'MAX_PAIR_DOCUMENT_CHARS',
  'MAX_PAIR_NAME_LENGTH',
  'PAIR_ID_PATTERN',
  'EXCHANGE_KEY_PATTERN',
  // La bibliothèque (`strategy-library.ts`), étape 5b.
  'checkStrategyLibraryDocument',
  'MIN_STRATEGY_LIBRARY_SCHEMA_VERSION',
  'MAX_STRATEGY_DOCUMENT_CHARS',
  'MAX_STRATEGY_LIBRARY_DOCUMENTS',
  'MAX_STRATEGY_NAME_LENGTH',
  'MAX_STRATEGY_DESCRIPTION_LENGTH',
  'STRATEGY_ID_PATTERN',
  // Le corps de `PUT` et la version de `DELETE`, et le délai de purge des
  // traces que l'index TTL applique (contrat 0.42.0) : la forme et la durée de
  // vie du document, rien de son sens.
  'checkStrategyLibraryWrite',
  'checkStrategyLibraryExpectedVersion',
  'STRATEGY_TRACE_RETENTION_DAYS',
  // L'origine d'une copie est immuable (contrat 0.46.0) : le refus d'une
  // écriture qui la change ou l'ajoute. Un fait sur le document, pas son sens.
  'checkForkedFromChange',
  // La marketplace (`strategy-marketplace.ts`), étape 5e, contrat 0.45.0 : la
  // forme du corps de `POST /marketplace` et de l'identifiant d'une fiche.
  // Rien du sens d'une stratégie — le verdict du bot est demandé par l'app.
  'checkMarketplacePublish',
  'isPublishedStrategyId',
  'PUBLISHED_STRATEGY_ID_PATTERN',
  // Un document sans description ne se publie pas (contrat 0.48.0) : la
  // présence d'un texte, la même règle que l'app applique avant d'envoyer.
  'hasPublishableDescription',
  // L'import (contrat 0.47.0) : la forme de son corps. Le compte y fait la
  // copie et pose l'origine ; il contrôle la copie avec
  // `checkStrategyLibraryDocument`, déjà admis plus haut.
  'checkMarketplaceImport',
  // Les décisions réelles du bot (`bot-decision.ts`), étape 4a, contrat
  // 0.54.0 : la forme et la taille d'un envoi, et la concordance de la cause
  // avec sa trace. Le contenu d'une trace n'est pas jugé : il vient du bot.
  'checkBotDecisionBatch',
  // Les charts de la watchlist (`chart-layout.ts`), étape 4b, contrat 0.56.0 :
  // la forme de l'enveloppe, la paire de l'adresse, la version de `DELETE`, la
  // borne du nombre de charts et le délai de purge des traces. La
  // configuration du chart n'est jamais lue.
  'checkChartLayoutWrite',
  'checkChartLayoutCoin',
  'checkChartLayoutExpectedVersion',
  'MAX_CHART_LAYOUTS',
  'CHART_LAYOUT_TRACE_RETENTION_DAYS',
  // L'adresse que l'app appelle : les tests e2e construisent leurs adresses
  // depuis elle, pour qu'un contrôleur monté ailleurs les fasse tomber. Le
  // contrôleur garde son chemin écrit en clair, sans quoi ces tests ne
  // vérifieraient plus rien.
  'CHART_LAYOUTS_ROUTE',
  // L'historique d'une paire (`pair-history.ts`), étape 5a de l'historique des
  // trades, contrat 0.57.0 : la lecture de la requête et ses deux bornes, la
  // fenêtre et le nombre de décisions. Rien du sens d'une stratégie ni d'une
  // décision : le service relit ce qu'il a rangé.
  'readPairHistoryQuery',
  'MAX_PAIR_HISTORY_WINDOW_MS',
  'MAX_PAIR_HISTORY_DECISIONS',
  // L'adresse et le scope que le bot emploiera : les tests e2e les construisent
  // depuis eux, comme pour `CHART_LAYOUTS_ROUTE`. Le contrôleur garde les siens
  // écrits en clair.
  'PAIR_HISTORY_ROUTE',
  'PAIR_HISTORY_SCOPE',
];

const IMPORT_RE =
  /(?:import|export)\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]@syldel\/trading-shared-types['"]/g;
// Un espace de noms (`import * as x`), un import par défaut (`import x` — mais
// pas `import type { … }`, que `(?!type\b)` écarte) ou un `require(…)`.
const OTHER_FORM_RE =
  /(?:import\s+\*\s+as\s+\w+\s+from|import\s+(?!type\b)\w+\s*(?:,\s*\{[^}]*\})?\s+from|require\s*\()\s*['"]@syldel\/trading-shared-types['"]/g;

/** Les noms importés comme valeurs, hors de la liste. Pure, testée ci-dessous. */
export function findForbiddenImports(content: string): string[] {
  const violations: string[] = [];

  for (const match of content.matchAll(IMPORT_RE)) {
    if (match[1]) continue; // `import type { … }` : effacé à la compilation
    for (const raw of match[2].split(',')) {
      const specifier = raw.trim();
      if (specifier === '' || specifier.startsWith('type ')) continue;
      const name = specifier.split(/\s+as\s+/)[0].trim();
      if (!ALLOWED_VALUE_IMPORTS.includes(name)) violations.push(name);
    }
  }

  // Un espace de noms ou un `require` ouvre tout le paquet : refusé en bloc.
  for (const match of content.matchAll(OTHER_FORM_RE)) {
    violations.push(match[0].replace(/\s+/g, ' '));
  }

  return violations;
}

function listTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...listTsFiles(full));
    else if (full.endsWith('.ts')) files.push(full);
  }
  return files;
}

describe('imports of the shared types', () => {
  const root = join(__dirname, '..', '..');
  const self = relative(root, __filename);

  it('keeps every file of src, scripts and test on the account contract', () => {
    const offending: Record<string, string[]> = {};
    for (const dir of ['src', 'scripts', 'test']) {
      for (const file of listTsFiles(join(root, dir))) {
        const name = relative(root, file);
        if (name === self) continue;
        const violations = findForbiddenImports(readFileSync(file, 'utf8'));
        if (violations.length > 0) offending[name] = violations;
      }
    }
    expect(offending).toEqual({});
  });

  describe('findForbiddenImports', () => {
    it('accepts the account contract', () => {
      expect(
        findForbiddenImports(
          `import { checkPairCreate, MAX_PAIRS_PER_ACCOUNT } from '${PACKAGE}';`,
        ),
      ).toEqual([]);
    });

    it('accepts any type, imported alone or beside a value', () => {
      expect(
        findForbiddenImports(
          `import type { IExchangeStrategy } from '${PACKAGE}';\n` +
            `import {\n  botPairOf,\n  type RuleNode,\n} from '${PACKAGE}';`,
        ),
      ).toEqual([]);
    });

    it('refuses the validation of what a strategy means, which is the bot', () => {
      expect(
        findForbiddenImports(
          `import { validateStrategy, checkPairWrite } from '${PACKAGE}';`,
        ),
      ).toEqual(['validateStrategy']);
    });

    it('refuses the catalogue, under an alias too', () => {
      expect(
        findForbiddenImports(
          `import { INDICATOR_REGISTRY as registry } from '${PACKAGE}';`,
        ),
      ).toEqual(['INDICATOR_REGISTRY']);
    });

    it('refuses a re-export of something outside the contract', () => {
      expect(
        findForbiddenImports(
          `export { RULE_BUILDER_GRAMMAR } from '${PACKAGE}';`,
        ),
      ).toEqual(['RULE_BUILDER_GRAMMAR']);
    });

    it('refuses a namespace import or a require, which open the whole package', () => {
      expect(
        findForbiddenImports(`import * as shared from '${PACKAGE}';`),
      ).toHaveLength(1);
      expect(
        findForbiddenImports(`const shared = require('${PACKAGE}');`),
      ).toHaveLength(1);
    });
  });
});
