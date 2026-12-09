import type { Tx } from '../database/prisma.service.js';
import { shuffle } from './draft-rules.js';

/**
 * Ordem do draft (teams.draft_slot). O comissário sorteia antes do início
 * (ou o início sorteia, se ninguém sorteou), e todos veem a ordem antes de
 * o draft começar. Depois do início ela não muda.
 */

/** Sorteia a ordem de todos os times da liga (uma vez, antes do início). */
export async function drawOrder(tx: Tx, leagueId: string): Promise<void> {
  const teams = await tx.team.findMany({
    where: { leagueId },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  await writeOrder(
    tx,
    leagueId,
    shuffle(teams).map((t) => t.id),
  );
}

/**
 * Fecha buracos (time que saiu) e põe no fim quem entrou depois do sorteio,
 * sem mexer na posição relativa de quem já estava sorteado. Só faz algo se
 * a ordem já existe.
 */
export async function settleOrder(tx: Tx, leagueId: string): Promise<void> {
  const teams = await tx.team.findMany({
    where: { leagueId },
    orderBy: [
      { draftSlot: { sort: 'asc', nulls: 'last' } },
      { createdAt: 'asc' },
    ],
    select: { id: true, draftSlot: true },
  });
  if (!teams.some((t) => t.draftSlot !== null)) return;
  const inOrder = teams.every((t, i) => t.draftSlot === i + 1);
  if (inOrder) return;
  await writeOrder(
    tx,
    leagueId,
    teams.map((t) => t.id),
  );
}

async function writeOrder(
  tx: Tx,
  leagueId: string,
  teamIds: string[],
): Promise<void> {
  // Zera antes para não bater no unique (league_id, draft_slot).
  await tx.team.updateMany({ where: { leagueId }, data: { draftSlot: null } });
  for (const [i, id] of teamIds.entries()) {
    await tx.team.update({ where: { id }, data: { draftSlot: i + 1 } });
  }
}
