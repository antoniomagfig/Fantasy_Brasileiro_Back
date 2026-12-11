import { POSITIONS, type Position } from '../draft/draft-rules.js';
import { FORMATIONS, type FormationCode } from '../sports/formations.js';

/** Dispensado fica esse tempo sem poder voltar ao time que o dispensou. */
export const DROP_BLOCK_MS = 24 * 3_600_000;
/** Jogadores por lado numa proposta de troca. */
export const MAX_TRADE_SIDE = 5;
/** Lista de free agents: página padrão e máxima. */
export const FREE_AGENTS_PAGE = 50;
export const FREE_AGENTS_MAX_PAGE = 200;

// ---------------------------------------------------------------------------
// Janela da free agency
// ---------------------------------------------------------------------------

/**
 * Controle global do mercado (todas as ligas), só para os admins da
 * plataforma. auto segue o calendário; open abre antes do horário fixo
 * depois do fechamento da rodada; closed fecha até o admin mudar de novo.
 * Rodada em andamento fecha em qualquer modo: o elenco não pode divergir da
 * escalação travada.
 */
export const MARKET_MODES = ['auto', 'open', 'closed'] as const;
export type MarketMode = (typeof MARKET_MODES)[number];

export type WindowClosedReason =
  /** O admin fechou o mercado (vale para todas as ligas). */
  | 'ADMIN_CLOSED'
  /** Há rodada travada ou ao vivo na temporada. */
  | 'ROUND_IN_PROGRESS'
  /** A rodada fechou e a janela abre no horário fixo (fa_opens_at). */
  | 'NOT_OPEN_YET'
  /** Não há próxima rodada aberta (fim da temporada) ou ela já devia ter travado. */
  | 'NO_OPEN_ROUND';

export interface WindowInput {
  now: Date;
  /** Rodadas da temporada em locked ou live. */
  roundsInProgress: number;
  /** Próxima rodada ainda não travada (status scheduled), se houver. */
  next: { locksAt: Date | null } | null;
  /** fa_opens_at da última rodada fechada, se houver. */
  lastOpensAt: Date | null;
  /** Modo global escolhido pelo admin (padrão auto). */
  mode?: MarketMode;
}

export interface WindowState {
  open: boolean;
  reason: WindowClosedReason | null;
  /** Quando abre, se está esperando o horário fixo. */
  opensAt: Date | null;
  /** Quando fecha: a trava da próxima rodada (null = sem horário ainda). */
  closesAt: Date | null;
}

/**
 * A free agency abre no horário fixo depois do fechamento da rodada
 * (fa_opens_at) e fecha na trava da rodada seguinte. Durante uma rodada
 * travada ou ao vivo, fica fechada. Antes da primeira rodada fechada (logo
 * depois do draft), está aberta.
 *
 * O admin pode fechar a qualquer momento (closed) ou abrir sem esperar
 * o horário fixo (open). Rodada em andamento e fim da temporada continuam
 * fechando em qualquer modo.
 */
export function freeAgencyWindow(input: WindowInput): WindowState {
  const closesAt = input.next?.locksAt ?? null;
  const mode = input.mode ?? 'auto';
  if (mode === 'closed') {
    return {
      open: false,
      reason: 'ADMIN_CLOSED',
      opensAt: null,
      closesAt,
    };
  }
  if (input.roundsInProgress > 0) {
    return {
      open: false,
      reason: 'ROUND_IN_PROGRESS',
      opensAt: null,
      closesAt,
    };
  }
  if (!input.next || (closesAt && closesAt <= input.now)) {
    return { open: false, reason: 'NO_OPEN_ROUND', opensAt: null, closesAt };
  }
  if (mode === 'auto' && input.lastOpensAt && input.lastOpensAt > input.now) {
    return {
      open: false,
      reason: 'NOT_OPEN_YET',
      opensAt: input.lastOpensAt,
      closesAt,
    };
  }
  return { open: true, reason: null, opensAt: null, closesAt };
}

export function describeWindowClosed(reason: WindowClosedReason): string {
  switch (reason) {
    case 'ADMIN_CLOSED':
      return 'O mercado está fechado pela administração do jogo';
    case 'ROUND_IN_PROGRESS':
      return 'A free agency fecha enquanto a rodada está em andamento';
    case 'NOT_OPEN_YET':
      return 'A free agency ainda não abriu depois do fechamento da rodada';
    case 'NO_OPEN_ROUND':
      return 'Não há rodada aberta: a free agency está fechada';
  }
}

// ---------------------------------------------------------------------------
// Elenco
// ---------------------------------------------------------------------------

/**
 * Os `count` menores slot_no livres entre 1 e rosterSize, ou null se não
 * couber. (team_id, slot_no) é único, então isso limita o elenco.
 */
export function freeSlots(
  used: readonly number[],
  rosterSize: number,
  count: number,
): number[] | null {
  const taken = new Set(used);
  const out: number[] = [];
  for (let n = 1; n <= rosterSize && out.length < count; n++) {
    if (!taken.has(n)) out.push(n);
  }
  return out.length === count ? out : null;
}

export interface LineupEntry {
  playerId: string;
  role: 'starter' | 'bench';
}

export interface RosterEntry {
  playerId: string;
  position: Position;
}

/**
 * Ajusta a escalação depois de uma mudança no elenco:
 *
 * - quem saiu do elenco sai da escalação;
 * - quem chegou entra no banco;
 * - cada posição com titular faltando (pela formação do time) é completada
 *   primeiro por quem chegou nesta operação e depois pelo banco, na ordem
 *   em que já estava. Assim, quem contrata um atacante dispensando o
 *   atacante titular já sai com o novo titular.
 *
 * Se não houver ninguém da posição, o buraco fica (pontua 0), como na
 * escalação manual.
 */
export function repairLineup(
  formation: FormationCode,
  roster: readonly RosterEntry[],
  current: readonly LineupEntry[],
  incoming: readonly string[] = [],
): { starters: string[]; bench: string[] } {
  const byId = new Map(roster.map((p) => [p.playerId, p]));
  const kept = current.filter((e) => byId.has(e.playerId));
  const inLineup = new Set(kept.map((e) => e.playerId));
  const starters = kept
    .filter((e) => e.role === 'starter')
    .map((e) => e.playerId);
  const incomingSet = new Set(incoming);
  const newcomers = roster
    .filter((p) => !inLineup.has(p.playerId))
    .map((p) => p.playerId);
  // Candidatos ao banco: quem chegou agora (na ordem de `incoming`) e
  // depois o banco antigo.
  const benchPool = [
    ...incoming.filter((id) => newcomers.includes(id)),
    ...kept.filter((e) => e.role === 'bench').map((e) => e.playerId),
    ...newcomers.filter((id) => !incomingSet.has(id)),
  ];

  const promoted = new Set<string>();
  for (const position of POSITIONS) {
    let missing =
      FORMATIONS[formation][position] -
      starters.filter((id) => byId.get(id)!.position === position).length;
    for (const id of benchPool) {
      if (missing <= 0) break;
      if (byId.get(id)!.position === position && !promoted.has(id)) {
        promoted.add(id);
        starters.push(id);
        missing--;
      }
    }
  }
  return {
    starters,
    bench: benchPool.filter((id) => !promoted.has(id)),
  };
}

// ---------------------------------------------------------------------------
// Trocas
// ---------------------------------------------------------------------------

export type TradeShapeProblem =
  | 'EMPTY_SIDE'
  | 'TOO_MANY_PLAYERS'
  | 'DUPLICATE_PLAYER'
  | 'PROPOSER_ROSTER_OVERFLOW'
  | 'RECEIVER_ROSTER_OVERFLOW';

/**
 * Confere o formato da troca: os dois lados com ao menos um jogador, sem
 * repetição, e os dois elencos dentro do tamanho da liga depois da troca.
 * Lados com quantidades diferentes valem.
 */
export function tradeShapeProblem(input: {
  give: readonly string[];
  get: readonly string[];
  proposerRosterCount: number;
  receiverRosterCount: number;
  rosterSize: number;
}): TradeShapeProblem | null {
  const { give, get } = input;
  if (give.length === 0 || get.length === 0) return 'EMPTY_SIDE';
  if (give.length > MAX_TRADE_SIDE || get.length > MAX_TRADE_SIDE) {
    return 'TOO_MANY_PLAYERS';
  }
  if (new Set([...give, ...get]).size !== give.length + get.length) {
    return 'DUPLICATE_PLAYER';
  }
  if (input.proposerRosterCount - give.length + get.length > input.rosterSize) {
    return 'PROPOSER_ROSTER_OVERFLOW';
  }
  if (input.receiverRosterCount - get.length + give.length > input.rosterSize) {
    return 'RECEIVER_ROSTER_OVERFLOW';
  }
  return null;
}

export function describeTradeShapeProblem(p: TradeShapeProblem): string {
  switch (p) {
    case 'EMPTY_SIDE':
      return 'Cada lado da troca precisa de ao menos um jogador';
    case 'TOO_MANY_PLAYERS':
      return `No máximo ${MAX_TRADE_SIDE} jogadores por lado`;
    case 'DUPLICATE_PLAYER':
      return 'Jogador repetido na proposta';
    case 'PROPOSER_ROSTER_OVERFLOW':
      return 'Seu elenco passaria do tamanho máximo da liga';
    case 'RECEIVER_ROSTER_OVERFLOW':
      return 'O elenco do outro time passaria do tamanho máximo da liga';
  }
}
