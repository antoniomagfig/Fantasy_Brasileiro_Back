/**
 * Textos das notificações (central do app e push). Funções puras: quem
 * chama decide para quem vai e se também sai push. O campo url é a rota do
 * app (Expo Router) que a notificação abre ao ser tocada; leagueId liga a
 * notificação à liga (botão "Ver liga" e apagada junto com ela).
 */

export type NotificationKind =
  | 'draft_turn'
  | 'trade_received'
  | 'trade_accepted'
  | 'trade_rejected'
  | 'lineup_reminder'
  | 'draft_scheduled'
  | 'draft_started'
  | 'team_joined'
  | 'team_removed'
  | 'league_deleted'
  | 'market_changed';

export interface NotificationContent {
  kind: NotificationKind;
  title: string;
  body: string;
  data: { url: string; leagueId?: string } & Record<string, string | number>;
}

const TITLE_MAX = 100;
const BODY_MAX = 300;

/** Corta no limite com reticências (o banco tem check de tamanho). */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

const finish = (c: NotificationContent): NotificationContent => ({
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
}): NotificationContent {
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
}): NotificationContent {
  return finish({
    kind: 'trade_received',
    title: 'Proposta de troca',
    body: `${p.proposerTeamName} oferece ${joinNames(p.offered)} por ${joinNames(p.requested)} (${p.leagueName}).`,
    data: {
      url: `/liga/${p.leagueId}?aba=mercado&mercado=trocas`,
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
}): NotificationContent {
  return finish({
    kind: 'trade_accepted',
    title: 'Troca aceita',
    body: `${p.receiverTeamName} aceitou: chega ${joinNames(p.incoming)}, sai ${joinNames(p.outgoing)} (${p.leagueName}).`,
    data: {
      url: `/liga/${p.leagueId}?aba=mercado&mercado=trocas`,
      leagueId: p.leagueId,
      tradeId: p.tradeId,
    },
  });
}

function formatIn(
  date: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz, ...options }).format(date);
  try {
    return fmt(timeZone);
  } catch {
    return fmt('America/Sao_Paulo');
  }
}

/** Hora local do usuário, ex.: "sáb., 16:00". Fuso inválido cai em Brasília. */
export function formatLocksAt(locksAt: Date, timeZone: string): string {
  return formatIn(locksAt, timeZone, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Dia e hora locais, ex.: "sáb., 12/12, 20:00". */
export function formatDateTime(date: Date, timeZone: string): string {
  return formatIn(date, timeZone, {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function lineupReminderPush(p: {
  roundNumber: number;
  locksAt: Date;
  timeZone: string;
  /** Ligas do usuário com confronto na rodada. */
  leagues: readonly { id: string; name: string }[];
}): NotificationContent {
  const when = formatLocksAt(p.locksAt, p.timeZone);
  const single = p.leagues.length === 1 ? p.leagues[0]! : null;
  return finish({
    kind: 'lineup_reminder',
    title: `Rodada ${p.roundNumber} fecha ${when}`,
    body: single
      ? `Confira a escalação de ${single.name} antes da trava.`
      : `Confira a escalação nas suas ${p.leagues.length} ligas antes da trava.`,
    data: {
      url: single ? `/liga/${single.id}?aba=escalacao` : '/',
      round: p.roundNumber,
      ...(single ? { leagueId: single.id } : {}),
    },
  });
}

export function tradeRejectedNote(p: {
  leagueId: string;
  leagueName: string;
  tradeId: string;
  receiverTeamName: string;
}): NotificationContent {
  return finish({
    kind: 'trade_rejected',
    title: 'Troca recusada',
    body: `${p.receiverTeamName} recusou sua proposta (${p.leagueName}).`,
    data: {
      url: `/liga/${p.leagueId}?aba=mercado&mercado=trocas`,
      leagueId: p.leagueId,
      tradeId: p.tradeId,
    },
  });
}

/** Draft marcado, remarcado ou desmarcado (scheduledAt null). */
export function draftScheduledNote(p: {
  leagueId: string;
  leagueName: string;
  scheduledAt: Date | null;
  /** Data anterior; com ela, o texto diz que o horário mudou. */
  previous: Date | null;
  timeZone: string;
}): NotificationContent {
  const data = { url: `/liga/${p.leagueId}`, leagueId: p.leagueId };
  if (!p.scheduledAt) {
    return finish({
      kind: 'draft_scheduled',
      title: 'Draft desmarcado',
      body: `${p.leagueName}: o comissário tirou a data do draft.`,
      data,
    });
  }
  const when = formatDateTime(p.scheduledAt, p.timeZone);
  return finish({
    kind: 'draft_scheduled',
    title: p.previous ? 'Horário do draft mudou' : 'Draft marcado',
    body: p.previous
      ? `${p.leagueName}: agora ${when} (era ${formatDateTime(p.previous, p.timeZone)}).`
      : `${p.leagueName}: ${when}.`,
    data,
  });
}

export function draftStartedNote(p: {
  leagueId: string;
  leagueName: string;
}): NotificationContent {
  return finish({
    kind: 'draft_started',
    title: 'O draft começou!',
    body: `${p.leagueName}: entre na sala para acompanhar a sua vez.`,
    data: { url: `/liga/${p.leagueId}/draft`, leagueId: p.leagueId },
  });
}

export function teamJoinedNote(p: {
  leagueId: string;
  leagueName: string;
  ownerName: string;
  teamName: string;
  teams: number;
  size: number;
  tookOver: boolean;
}): NotificationContent {
  return finish({
    kind: 'team_joined',
    title: p.tookOver ? 'Time repassado' : 'Novo time na liga',
    body: p.tookOver
      ? `${p.ownerName} assumiu ${p.teamName} (${p.leagueName}).`
      : `${p.ownerName} entrou em ${p.leagueName} com ${p.teamName} (${p.teams} de ${p.size}).`,
    data: { url: `/liga/${p.leagueId}`, leagueId: p.leagueId },
  });
}

/**
 * Time removido pelo comissário antes do draft. Sem leagueId: o usuário
 * não é mais membro, e o botão levaria a uma liga que ele não vê.
 */
export function teamRemovedNote(p: {
  leagueName: string;
}): NotificationContent {
  return finish({
    kind: 'team_removed',
    title: 'Você saiu de uma liga',
    body: `O comissário removeu seu time de ${p.leagueName}.`,
    data: { url: '/' },
  });
}

/** Liga excluída pelo comissário. Sem leagueId: a liga não existe mais. */
export function leagueDeletedNote(p: {
  leagueName: string;
}): NotificationContent {
  return finish({
    kind: 'league_deleted',
    title: 'Liga excluída',
    body: `O comissário excluiu ${p.leagueName}. Os times e o histórico da liga foram apagados.`,
    data: { url: '/' },
  });
}

/** Comissário abriu ou fechou o mercado (só quando o estado efetivo muda). */
export function marketChangedNote(p: {
  leagueId: string;
  leagueName: string;
  open: boolean;
}): NotificationContent {
  return finish({
    kind: 'market_changed',
    title: p.open ? 'Mercado aberto' : 'Mercado fechado',
    body: p.open
      ? `O comissário abriu o mercado de ${p.leagueName}: já dá para contratar, dispensar e aceitar trocas.`
      : `O comissário fechou o mercado de ${p.leagueName}: contratações, dispensas e aceites de troca ficam parados até ele abrir.`,
    data: { url: `/liga/${p.leagueId}?aba=mercado`, leagueId: p.leagueId },
  });
}
