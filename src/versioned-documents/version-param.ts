/**
 * Le paramètre `expectedVersion` d'une suppression (`DELETE …?expectedVersion=n`),
 * arrivé en chaîne : converti s'il n'est fait que de chiffres, rendu tel quel
 * sinon, pour que `3abc` ou `3.0` soient refusés par le contrôle du contrat et
 * non lus. Commun aux collections versionnées : bibliothèque et charts.
 */
export function versionParamOf(raw: unknown): unknown {
  return typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw;
}
