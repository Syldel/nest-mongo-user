import { corsOptionsFor } from './cors-options';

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

  // L'app relit `GET /charts` sous condition : sans cela, elle ne voit jamais l'ETag.
  it('lets the app read the ETag', () => {
    expect(corsOptionsFor([]).exposedHeaders).toEqual(['ETag']);
  });
});
