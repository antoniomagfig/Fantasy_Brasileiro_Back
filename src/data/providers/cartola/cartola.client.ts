import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';
import { ProviderError } from '../../football-data-provider.js';
import { CARTOLA } from './cartola.mapper.js';

/** Cliente HTTP fino da API do Cartola. Usa o fetch nativo do Node. */
@Injectable()
export class CartolaClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.baseUrl = config
      .get('CARTOLA_BASE_URL', { infer: true })
      .replace(/\/+$/, '');
    this.timeoutMs = config.get('CARTOLA_TIMEOUT_MS', { infer: true });
  }

  /** GET em JSON. Devolve null quando a API responde 204 (sem conteúdo). */
  async get<T>(path: string): Promise<T | null> {
    const url = `${this.baseUrl}${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new ProviderError(CARTOLA, `falha ao chamar ${path}: ${reason}`);
    }
    if (res.status === 204) return null;
    if (!res.ok) {
      throw new ProviderError(
        CARTOLA,
        `${path} respondeu HTTP ${res.status}`,
        res.status,
      );
    }
    const text = await res.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ProviderError(CARTOLA, `${path} não devolveu JSON válido`);
    }
  }
}
