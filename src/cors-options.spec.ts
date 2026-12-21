import { corsOptionsFor, PREFLIGHT_MAX_AGE_SECONDS } from './cors-options';

describe('corsOptionsFor', () => {
  const allowed = (origins: string[] | undefined, origin: string | undefined) =>
    new Promise<boolean | undefined>((resolve, reject) => {
      const decide = corsOptionsFor(origins).origin as (
        origin: string | undefined,
        callback: (err: Error | null, allow?: boolean) => void,
      ) => void;
      decide(origin, (err, allow) => (err ? reject(err) : resolve(allow)));
    });

  it('lets the origins of the app in, and no other', async () => {
    await expect(
      allowed(['http://localhost:4200'], 'http://localhost:4200'),
    ).resolves.toBe(true);
    await expect(
      allowed(['http://localhost:4200'], 'https://elsewhere.example'),
    ).resolves.toBe(false);
    await expect(allowed(undefined, 'http://localhost:4200')).resolves.toBe(
      false,
    );
  });

  // Un service ou `curl` n'envoie pas d'origine : ce n'est pas une page.
  it('lets a request without an origin through', async () => {
    await expect(allowed(['http://localhost:4200'], undefined)).resolves.toBe(
      true,
    );
  });

  // Sans elle, le navigateur redemande la permission toutes les cinq secondes.
  it('lets the browser keep a preflight for two hours', () => {
    expect(PREFLIGHT_MAX_AGE_SECONDS).toBe(2 * 60 * 60);
    expect(corsOptionsFor([]).maxAge).toBe(PREFLIGHT_MAX_AGE_SECONDS);
  });
});
