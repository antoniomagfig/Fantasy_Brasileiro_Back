#!/usr/bin/env node
// Importa jogos e scouts rodada a rodada, chamando a API que está rodando.
// Cada rodada é uma requisição curta, com progresso no terminal; é
// idempotente, então dá para rodar de novo quantas vezes precisar.
//
//   npm run sync:rounds                    # da 1 até a rodada atual
//   npm run sync:rounds -- --from 10 --to 20
//   npm run sync:rounds -- --api https://minha-api.com
//
// Lê SUPABASE_SERVICE_ROLE_KEY do .env (ou do ambiente).
import 'dotenv/config';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    from: { type: 'string', default: '1' },
    to: { type: 'string' },
    api: {
      type: 'string',
      default:
        process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}`,
    },
  },
});

const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) {
  console.error('Defina SUPABASE_SERVICE_ROLE_KEY no .env');
  process.exit(1);
}
const api = values.api.replace(/\/+$/, '');

async function call(method, path) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      [res.status, body.code, body.message].filter(Boolean).join(' '),
    );
  }
  return body;
}

const from = Number(values.from);
let to = values.to ? Number(values.to) : undefined;
if (to === undefined) {
  const status = await call('GET', '/data/status');
  to = Math.min(status.currentRound, 38);
}
if (
  !Number.isInteger(from) ||
  !Number.isInteger(to) ||
  from < 1 ||
  to > 38 ||
  from > to
) {
  console.error(`Intervalo inválido: ${from} a ${to} (use rodadas de 1 a 38)`);
  process.exit(1);
}

console.log(`Importando rodadas ${from} a ${to} em ${api}`);
const started = Date.now();
const failed = [];
let scouts = 0;
for (let round = from; round <= to; round++) {
  const label = `Rodada ${String(round).padStart(2)} (${round - from + 1}/${to - from + 1})`;
  // Uma nova tentativa por rodada, para falhas passageiras de rede.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const t = Date.now();
      const r = await call('POST', `/v1/internal/ingest/rounds/${round}`);
      scouts += r.scoutRows;
      const skipped = r.skippedStats ? `, ${r.skippedStats} ignoradas` : '';
      console.log(
        `${label}: ${r.appearances} participações, ${r.scoutRows} scouts${skipped} (${Date.now() - t} ms)`,
      );
      break;
    } catch (err) {
      if (attempt === 2) {
        failed.push(round);
        console.error(`${label}: falhou: ${err.message}`);
      } else {
        console.warn(`${label}: erro (${err.message}), tentando de novo`);
      }
    }
  }
}

const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\nPronto em ${secs} s: ${scouts} scouts gravados.`);
if (failed.length > 0) {
  console.error(`Rodadas com falha: ${failed.join(', ')}. Para repetir uma:`);
  console.error(
    `  npm run sync:rounds -- --from ${failed[0]} --to ${failed[0]}`,
  );
  process.exit(1);
}
