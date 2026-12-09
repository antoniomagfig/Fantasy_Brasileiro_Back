/**
 * Textos das notificações push. Funções puras: quem chama decide para quem
 * vai e quando expira. O campo url é a rota do app (Expo Router) que a
 * notificação abre ao ser tocada.
 */

export type PushKind =
  'draft_turn' | 'trade_received' | 'trade_accepted' | 'lineup_reminder';

export interface PushContent {
  kind: PushKind;
  title: string;
  body: string;
  data: { url: string } & Record<string, string | number>;
}

const TITLE_MAX = 100;
const BODY_MAX = 300;

/** Corta no limite com reticências (o banco tem check de tamanho). */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

const finish = (c: PushContent): PushContent => ({
  ...c,
  title: clip(c.title, TITLE_MAX),
  body: clip(c.body, BODY_MAX),
});

/** "A", "A e B", "A, B e C"; depois de max nomes, "e mais N". */
export function joinNames(names: readonly string[], max = 3): string {
  if (names.length === 0) return 'nenhum jogador';
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} e mais ${rest}`;
  if (shown.length === 1) return shown[0]!;
  return `${shown.slice(0, -1).join(', ')} e ${shown.at(-1)}`;
}

export function draftTurnPush(p: {
  leagueId: string;
  leagueName: string;
  pickNo: number;
  totalPicks: number;
  pickSeconds: number;
}): PushContent {
  return finish({
    kind: 'draft_turn',
    title: 'Sua vez no draft!',
    body: `${p.leagueName}: escolha ${p.pickNo} de ${p.totalPicks}. Você tem ${p.pickSeconds} s.`,
    data: {
      url: `/liga/${p.leagueId}/draft`,
      leagueId: p.leagueId,
      pickNo: p.pickNo,
    },
  });
}

export function tradeReceivedPush(p: {
  leagueId: string;
  leagueName: string;
  tradeId: string;
  proposerTeamName: string;
  /** Jogadores que quem propôs oferece (chegam para quem recebe). */
  offered: readonly string[];
  /** Jogadores que quem propôs pede. */
  requested: readonly string[];
}): PushContent {
  return finish({
    kind: 'trade_received',
    title: 'Proposta de troca',
    body: `${p.proposerTeamName} oferece ${joinNames(p.offered)} por ${joinNames(p.requested)} (${p.leagueName}).`,
    data: {
      url: `/free-agency?liga=${p.leagueId}&aba=trocas`,
      leagueId: p.leagueId,
      tradeId: p.tradeId,
    },
  });
}

export function tradeAcceptedPush(p: {
  leagueId: string;
  leagueName: string;
  tradeId: string;
  receiverTeamName: string;
  /** Jogadores que chegam para quem propôs. */
  incoming: readonly string[];
  /** Jogadores que saem de quem propôs. */
  outgoing: readonly string[];
}): PushContent {
  return finish({
    kind: 'trade_accepted',
    title: 'Troca aceita',
    body: `${p.receiverTeamName} aceitou: chega ${joinNames(p.incoming)}, sai ${joinNames(p.outgoing)} (${p.leagueName}).`,
    data: {
      url: `/free-agency?liga=${p.leagueId}&aba=trocas`,
      leagueId: p.leagueId,
      tradeId: p.tradeId,
    },
  });
}

/** Hora local do usuário, ex.: "sáb., 16:00". Fuso inválido cai em Brasília. */
export function formatLocksAt(locksAt: Date, timeZone: string): string {
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat('pt-BR', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(locksAt);
  try {
    return fmt(timeZone);
  } catch {
    return fmt('America/Sao_Paulo');
  }
}

export function lineupReminderPush(p: {
  roundNumber: number;
  locksAt: Date;
  timeZone: string;
  /** Ligas do usuário com confronto na rodada. */
  leagues: readonly { id: string; name: string }[];
}): PushContent {
  const when = formatLocksAt(p.locksAt, p.timeZone);
  const single = p.leagues.length === 1 ? p.leagues[0]! : null;
  return finish({
    kind: 'lineup_reminder',
    title: `Rodada ${p.roundNumber} fecha ${when}`,
    body: single
      ? `Confira a escalação de ${single.name} antes da trava.`
      : `Confira a escalação nas suas ${p.leagues.length} ligas antes da trava.`,
    data: {
      url: single ? `/liga/${single.id}?aba=escalacao` : '/meu-time',
      round: p.roundNumber,
      ...(single ? { leagueId: single.id } : {}),
    },
  });
}
