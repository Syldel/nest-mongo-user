/**
 * La connexion de la base `workspace` (`WORKSPACE_DATABASE`), ouverte dans
 * `AppModule` avec les identifiants de `MONGO_URI` sous un autre nom.
 *
 * Elle range ce que l'utilisateur écrit et que le bot ne lit jamais : la
 * bibliothèque des stratégies, la marketplace et, à l'étape 4b, les charts de
 * la watchlist. Ce que le bot exécute ou écrit (comptes, paires, décisions)
 * reste dans la base des comptes, avec les clés d'agent scellées
 * (`hyperliquid-mobile/docs/watchlist/account-sync.md`, « La base
 * `workspace` »).
 *
 * Tout modèle et toute injection de ces modules la nomment : un modèle
 * enregistré sans elle irait dans la base des comptes.
 */
export const WORKSPACE_CONNECTION = 'workspace';
