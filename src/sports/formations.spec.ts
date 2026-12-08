import { FORMATIONS } from './formations.js';

describe('FORMATIONS', () => {
  it.each(Object.entries(FORMATIONS))(
    '%s tem 11 titulares e bate com o nome',
    (code, p) => {
      expect(p.GOL + p.ZAG + p.LAT + p.MEI + p.ATA).toBe(11);
      const [def, mid, att] = code.split('-').map(Number);
      expect(p.ZAG + p.LAT).toBe(def);
      expect(p.MEI).toBe(mid);
      expect(p.ATA).toBe(att);
    },
  );
});
