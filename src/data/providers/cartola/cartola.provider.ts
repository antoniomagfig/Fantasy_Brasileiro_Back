import { Injectable } from '@nestjs/common';
import type {
  Club,
  Match,
  Player,
  PlayerRoundStats,
  RoundStatus,
} from '../../domain/models.js';
import {
  ProviderError,
  type FootballDataProvider,
} from '../../football-data-provider.js';
import { CartolaClient } from './cartola.client.js';
import {
  CARTOLA,
  mapClub,
  mapMatch,
  mapPlayer,
  mapRoundStats,
  mapRoundStatus,
} from './cartola.mapper.js';
import type {
  CartolaAtletasMercado,
  CartolaAtletasPontuados,
  CartolaMercadoStatus,
  CartolaPartidas,
} from './cartola.types.js';

const notNull = <T>(v: T | null): v is T => v !== null;

/**
 * Adaptador da API não oficial do Cartola. Serve para desenvolvimento;
 * não tem termos de uso e não deve ir para produção (ver README).
 */
@Injectable()
export class CartolaProvider implements FootballDataProvider {
  readonly name = CARTOLA;

  constructor(private readonly client: CartolaClient) {}

  async getRoundStatus(): Promise<RoundStatus> {
    const raw = await this.required<CartolaMercadoStatus>('/mercado/status');
    return mapRoundStatus(raw);
  }

  /** Usa os clubes do mercado, que são só os 20 da Série A (/clubes traz 60+). */
  async getClubs(): Promise<Club[]> {
    const raw = await this.required<CartolaAtletasMercado>('/atletas/mercado');
    return Object.values(raw.clubes ?? {}).map(mapClub);
  }

  async getPlayers(): Promise<Player[]> {
    const raw = await this.required<CartolaAtletasMercado>('/atletas/mercado');
    return (raw.atletas ?? []).map(mapPlayer).filter(notNull);
  }

  async getMatches(round: number): Promise<Match[]> {
    const raw = await this.client.get<CartolaPartidas>(`/partidas/${round}`);
    return (raw?.partidas ?? []).map((p) => mapMatch(p, round));
  }

  async getRoundStats(round: number): Promise<PlayerRoundStats[]> {
    // 204 quando a rodada ainda não tem parciais.
    const raw = await this.client.get<CartolaAtletasPontuados>(
      `/atletas/pontuados/${round}`,
    );
    return Object.entries(raw?.atletas ?? {})
      .map(([id, a]) => mapRoundStats(id, a, round))
      .filter(notNull);
  }

  private async required<T>(path: string): Promise<T> {
    const raw = await this.client.get<T>(path);
    if (raw === null) throw new ProviderError(CARTOLA, `${path} veio vazio`);
    return raw;
  }
}
