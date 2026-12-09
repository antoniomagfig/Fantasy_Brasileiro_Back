import {
  clip,
  draftTurnPush,
  formatLocksAt,
  joinNames,
  lineupReminderPush,
  tradeAcceptedPush,
  tradeReceivedPush,
} from './push-messages.js';

describe('push-messages', () => {
  it('junta nomes em português e corta depois de 3', () => {
    expect(joinNames([])).toBe('nenhum jogador');
    expect(joinNames(['Hulk'])).toBe('Hulk');
    expect(joinNames(['Hulk', 'Paulinho'])).toBe('Hulk e Paulinho');
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B e C');
    expect(joinNames(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C e mais 2');
  });

  it('corta texto comprido com reticências', () => {
    expect(clip('abc', 5)).toBe('abc');
    expect(clip('abcdefgh', 5)).toBe('abcd…');
    expect(clip('x'.repeat(400), 300)).toHaveLength(300);
  });

  it('sua vez no draft abre a sala do draft', () => {
    const p = draftTurnPush({
      leagueId: 'L1',
      leagueName: 'Liga dos Amigos',
      pickNo: 7,
      totalPicks: 72,
      pickSeconds: 30,
    });
    expect(p.kind).toBe('draft_turn');
    expect(p.title).toBe('Sua vez no draft!');
    expect(p.body).toBe('Liga dos Amigos: escolha 7 de 72. Você tem 30 s.');
    expect(p.data.url).toBe('/liga/L1/draft');
  });

  it('troca recebida e aceita abrem a aba de trocas da liga', () => {
    const r = tradeReceivedPush({
      leagueId: 'L1',
      leagueName: 'Liga',
      tradeId: 'T1',
      proposerTeamName: 'Os Boleiros',
      offered: ['Hulk'],
      requested: ['Arrascaeta', 'Pedro'],
    });
    expect(r.body).toBe(
      'Os Boleiros oferece Hulk por Arrascaeta e Pedro (Liga).',
    );
    expect(r.data).toEqual({
      url: '/free-agency?liga=L1&aba=trocas',
      leagueId: 'L1',
      tradeId: 'T1',
    });
    const a = tradeAcceptedPush({
      leagueId: 'L1',
      leagueName: 'Liga',
      tradeId: 'T1',
      receiverTeamName: 'Fúria',
      incoming: ['Arrascaeta'],
      outgoing: ['Hulk'],
    });
    expect(a.title).toBe('Troca aceita');
    expect(a.body).toBe('Fúria aceitou: chega Arrascaeta, sai Hulk (Liga).');
  });

  it('lembrete usa o fuso do usuário e cai em Brasília se o fuso for ruim', () => {
    const locksAt = new Date('2026-05-16T19:00:00Z'); // sábado
    expect(formatLocksAt(locksAt, 'America/Sao_Paulo')).toMatch(/sáb.*16:00/);
    expect(formatLocksAt(locksAt, 'Europe/Lisbon')).toMatch(/sáb.*20:00/);
    expect(formatLocksAt(locksAt, 'Nada/Disso')).toMatch(/16:00/);
  });

  it('lembrete com uma liga abre a escalação; com várias, Meu time', () => {
    const locksAt = new Date('2026-05-16T19:00:00Z');
    const one = lineupReminderPush({
      roundNumber: 12,
      locksAt,
      timeZone: 'America/Sao_Paulo',
      leagues: [{ id: 'L1', name: 'Liga dos Amigos' }],
    });
    expect(one.title).toMatch(/^Rodada 12 fecha sáb.*16:00$/);
    expect(one.body).toBe(
      'Confira a escalação de Liga dos Amigos antes da trava.',
    );
    expect(one.data).toEqual({
      url: '/liga/L1?aba=escalacao',
      round: 12,
      leagueId: 'L1',
    });
    const many = lineupReminderPush({
      roundNumber: 12,
      locksAt,
      timeZone: 'America/Sao_Paulo',
      leagues: [
        { id: 'L1', name: 'A' },
        { id: 'L2', name: 'B' },
      ],
    });
    expect(many.body).toBe(
      'Confira a escalação nas suas 2 ligas antes da trava.',
    );
    expect(many.data).toEqual({ url: '/meu-time', round: 12 });
  });
});
