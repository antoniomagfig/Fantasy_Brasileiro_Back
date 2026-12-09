import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Fantasy Brasileirão API')
    .setDescription('API do fantasy com draft do Brasileirão')
    .setVersion('0.3.0')
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description:
        'Access token do Supabase Auth. Nas rotas /v1/internal, a chave de serviço.',
    })
    .build();
  const document = SwaggerModule.createDocument(app, config);
  // UI em /docs e JSON em /docs-json (para gerar o cliente do app).
  SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs-json' });
}
