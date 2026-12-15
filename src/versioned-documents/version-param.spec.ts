import { versionParamOf } from './version-param';

describe('versionParamOf', () => {
  it('reads a query parameter made of digits only', () => {
    expect(versionParamOf('12')).toBe(12);
  });

  // Lus, ces textes deviendraient une version : rendus tels quels, le contrat les refuse.
  it.each(['3abc', '3.0', '-1', ' 3', ''])(
    'leaves %j for the contract to refuse',
    (raw) => {
      expect(versionParamOf(raw)).toBe(raw);
    },
  );
});
