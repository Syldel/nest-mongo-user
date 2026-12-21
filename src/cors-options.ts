import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * Combien de temps le navigateur retient la réponse d'une requête préliminaire, en secondes : deux
 * heures, le plafond de Chromium, donc de la WebView du téléphone (page « Access-Control-Max-Age »
 * de MDN, lue le 2026-12-21).
 */
export const PREFLIGHT_MAX_AGE_SECONDS = 7200;

/**
 * Le CORS du service : les origines de l'app permises (`CORS_ORIGINS`).
 *
 * **La requête préliminaire est retenue deux heures** (`Access-Control-Max-Age`) depuis le
 * 2026-12-21. L'app vient d'une autre origine et porte un jeton : le navigateur demande donc la
 * permission (`OPTIONS`) avant chaque requête, et ne la retient que cinq secondes par défaut. Mesuré
 * le même jour, trois lectures espacées de sept secondes : six requêtes sans, quatre avec. Elle est
 * retenue par adresse. Le revers : une origine retirée de `CORS_ORIGINS` peut encore faire partir une
 * écriture pendant ces deux heures, avec un jeton valide. Ses lectures, elles, sont refusées
 * aussitôt : c'est la réponse que le navigateur contrôle.
 *
 * **L'ETag n'est pas exposé** : il l'a été du 2026-12-17 au 2026-12-21, pour une app qui le renvoyait
 * elle-même. Le cache du navigateur le fait seul, sans en avoir besoin (voir `ChartsController`).
 *
 * Une requête sans origine — un service, `curl` — n'est pas une page : elle passe.
 */
export function corsOptionsFor(
  origins: readonly string[] | undefined,
): CorsOptions {
  return {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin) return callback(null, true);
      return callback(null, origins?.includes(origin) ?? false);
    },
    credentials: true,
    maxAge: PREFLIGHT_MAX_AGE_SECONDS,
  };
}
