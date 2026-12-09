import {
  clip,
  draftScheduledNote,
  draftStartedNote,
  formatDateTime,
  leagueDeletedNote,
  teamJoinedNote,
  teamRemovedNote,
  tradeRejectedNote,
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
      url: '/liga/L1?aba=mercado&mercado=trocas',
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
    expect(many.data).toEqual({ url: '/', round: 12 });
  });
});

describe('notificações da central', () => {
  const at = new Date('2026-12-12T23:00:00Z'); // sáb., 20:00 em Brasília

  it('dia e hora no fuso do usuário', () => {
    expect(formatDateTime(at, 'America/Sao_Paulo')).toMatch(
      /^sáb.*12\/12.*20:00$/,
    );
    expect(formatDateTime(at, 'Fuso/Inexistente')).toMatch(/20:00$/);
  });

  it('draft marcado, remarcado e desmarcado', () => {
    const base = {
      leagueId: 'L1',
      leagueName: 'Liga',
      timeZone: 'America/Sao_Paulo',
    };
    const marked = draftScheduledNote({
      ...base,
      scheduledAt: at,
      previous: null,
    });
    expect(marked.title).toBe('Draft marcado');
    expect(marked.body).toMatch(/^Liga: sáb.*20:00\.$/);
    expect(marked.data).toEqual({ url: '/liga/L1', leagueId: 'L1' });
    const moved = draftScheduledNote({
      ...base,
      scheduledAt: at,
      previous: new Date('2026-12-12T22:00:00Z'),
    });
    expect(moved.title).toBe('Horário do draft mudou');
    expect(moved.body).toMatch(/agora .*20:00 \(era .*19:00\)/);
    expect(
      draftScheduledNote({ ...base, scheduledAt: null, previous: at }).title,
    ).toBe('Draft desmarcado');
  });

  it('links: liga quando ela existe para o usuário, início quando não', () => {
    expect(
      draftStartedNote({ leagueId: 'L1', leagueName: 'Liga' }).data.url,
    ).toBe('/liga/L1/draft');
    expect(
      tradeRejectedNote({
        leagueId: 'L1',
        leagueName: 'Liga',
        tradeId: 'T1',
        receiverTeamName: 'Rival',
      }).body,
    ).toBe('Rival recusou sua proposta (Liga).');
    const joined = teamJoinedNote({
      leagueId: 'L1',
      leagueName: 'Liga',
      ownerName: 'Bia',
      teamName: 'Furacão',
      teams: 3,
      size: 8,
      tookOver: false,
    });
    expect(joined.body).toBe('Bia entrou em Liga com Furacão (3 de 8).');
    expect(teamRemovedNote({ leagueName: 'Liga' }).data).toEqual({ url: '/' });
    expect(leagueDeletedNote({ leagueName: 'Liga' }).data).toEqual({
      url: '/',
    });
  });
});
