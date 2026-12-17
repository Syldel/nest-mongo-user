import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/**
 * Le CORS du service : les origines de l'app permises (`CORS_ORIGINS`), et ce qu'elles peuvent lire.
 *
 * **L'ETag est exposé** (`Access-Control-Expose-Headers`) depuis le 2026-12-17 : l'app relit
 * `GET /charts` sous condition (`If-None-Match`), et la page vient d'une autre origine — le serveur
 * de développement, la WebView du téléphone. Or un en-tête de réponse que CORS ne laisse pas lire
 * d'office n'arrive pas au code de la page : la spécification Fetch n'y met que `Cache-Control`,
 * `Content-Language`, `Content-Length`, `Content-Type`, `Expires`, `Last-Modified` et `Pragma`.
 * Sans cette ligne, l'app ne verrait jamais d'ETag, et relirait toute la liste à chaque fois.
 *
 * `If-None-Match`, lui, passe sans réglage : sans `allowedHeaders`, le paquet `cors` permet les
 * en-têtes que la requête préliminaire demande. Les deux sont figés par `test/charts.e2e-spec.ts`.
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
    exposedHeaders: ['ETag'],
  };
}
