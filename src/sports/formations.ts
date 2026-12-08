import { ApiProperty } from '@nestjs/swagger';

/**
 * Formações do Cartola, com 1 goleiro. Com 3 atrás não há laterais; com 4,
 * 2 zagueiros e 2 laterais; com 5, 3 zagueiros e 2 laterais. (S) a conferir
 * contra o Cartola, como diz o modelo.
 */
export const FORMATIONS = {
  '3-4-3': { GOL: 1, ZAG: 3, LAT: 0, MEI: 4, ATA: 3 },
  '3-5-2': { GOL: 1, ZAG: 3, LAT: 0, MEI: 5, ATA: 2 },
  '4-3-3': { GOL: 1, ZAG: 2, LAT: 2, MEI: 3, ATA: 3 },
  '4-4-2': { GOL: 1, ZAG: 2, LAT: 2, MEI: 4, ATA: 2 },
  '4-5-1': { GOL: 1, ZAG: 2, LAT: 2, MEI: 5, ATA: 1 },
  '5-3-2': { GOL: 1, ZAG: 3, LAT: 2, MEI: 3, ATA: 2 },
  '5-4-1': { GOL: 1, ZAG: 3, LAT: 2, MEI: 4, ATA: 1 },
} as const;

export type FormationCode = keyof typeof FORMATIONS;

export class PositionCountsDto {
  @ApiProperty({ example: 1 }) GOL: number;
  @ApiProperty({ example: 2 }) ZAG: number;
  @ApiProperty({ example: 2 }) LAT: number;
  @ApiProperty({ example: 3 }) MEI: number;
  @ApiProperty({ example: 3 }) ATA: number;
}

export class FormationDto {
  @ApiProperty({ example: '4-3-3', enum: Object.keys(FORMATIONS) })
  code: FormationCode;

  @ApiProperty({ type: PositionCountsDto })
  positions: PositionCountsDto;
}
