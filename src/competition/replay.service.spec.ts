import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ReplayService } from './replay.service.js';
import type { RoundsService } from './rounds.service.js';

describe('ReplayService', () => {
  const make = (on: boolean) => {
    const transaction = vi.fn();
    const service = new ReplayService(
      { get: () => on } as unknown as ConfigService<Env, true>,
      { transaction } as unknown as PrismaService,
      {} as RoundsService,
    );
    return { service, transaction };
  };

  it('desligado: recusa reset e advance sem tocar no banco', async () => {
    const { service, transaction } = make(false);
    await expect(service.reset(1)).rejects.toMatchObject({
      code: 'REPLAY_DISABLED',
    });
    await expect(service.advance()).rejects.toMatchObject({
      code: 'REPLAY_DISABLED',
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('ligado: segue para o banco', async () => {
    const { service, transaction } = make(true);
    transaction.mockResolvedValue({ season: 2026, from: 1, reopened: 38 });
    await expect(service.reset(1)).resolves.toMatchObject({ reopened: 38 });
  });
});
