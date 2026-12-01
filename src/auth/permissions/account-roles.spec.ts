import { permissionsOfRoles } from './account-roles';

/**
 * La table rôle → droits et sa lecture. Refusé par défaut : tout ce qui n'est
 * pas un rôle connu ne donne rien, et se nomme.
 */
describe('permissionsOfRoles', () => {
  it('gives an admin the right to publish and unpublish strategies', () => {
    expect(permissionsOfRoles(['admin'])).toEqual({
      permissions: ['strategy:publish', 'strategy:unpublish'],
      unknown: [],
    });
  });

  // Un compte créé avant l'étape 5d n'a pas le champ, et une lecture `lean()`
  // n'applique pas le défaut du schéma.
  it.each([undefined, null, []])(
    'gives no permission, and reports nothing, for %j',
    (stored) => {
      expect(permissionsOfRoles(stored)).toEqual({
        permissions: [],
        unknown: [],
      });
    },
  );

  it('gives nothing for an unknown role, and names it', () => {
    expect(permissionsOfRoles(['Admin', 'publisher'])).toEqual({
      permissions: [],
      unknown: ['Admin', 'publisher'],
    });
  });

  it('keeps the permissions of the known roles next to an unknown one', () => {
    expect(permissionsOfRoles(['superuser', 'admin'])).toEqual({
      permissions: ['strategy:publish', 'strategy:unpublish'],
      unknown: ['superuser'],
    });
  });

  // Une chaîne seule n'est pas lue comme une liste : `includes` y chercherait
  // une sous-chaîne, comme le scope de service le faisait avant le 2026-11.
  it.each([
    ['admin', '"admin"'],
    [{ admin: true }, '{"admin":true}'],
    [1, '1'],
  ])(
    'gives nothing for roles stored as %j, which is not a list',
    (stored, named) => {
      expect(permissionsOfRoles(stored)).toEqual({
        permissions: [],
        unknown: [named],
      });
    },
  );

  it('names an entry of the list that is not a string', () => {
    expect(permissionsOfRoles([{ role: 'admin' }, 7])).toEqual({
      permissions: [],
      unknown: ['{"role":"admin"}', '7'],
    });
  });

  it('lists each permission once, whatever the repetitions', () => {
    expect(permissionsOfRoles(['admin', 'admin']).permissions).toEqual([
      'strategy:publish',
      'strategy:unpublish',
    ]);
  });
});
