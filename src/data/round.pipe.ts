import {
  BadRequestException,
  Injectable,
  type PipeTransform,
} from '@nestjs/common';

export const ROUNDS_PER_SEASON = 38;

@Injectable()
export class RoundPipe implements PipeTransform<number, number> {
  transform(value: number): number {
    if (value < 1 || value > ROUNDS_PER_SEASON) {
      throw new BadRequestException(
        `Rodada deve estar entre 1 e ${ROUNDS_PER_SEASON}`,
      );
    }
    return value;
  }
}
