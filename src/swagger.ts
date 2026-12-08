import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Fantasy Brasileirão API')
    .setDescription('API do fantasy com draft do Brasileirão')
    .setVersion('0.1.0')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // UI em /docs e JSON em /docs-json (para gerar o cliente do app).
  SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs-json' });
}
