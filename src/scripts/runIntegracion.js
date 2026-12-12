/**
 * Ejecuta el test de integración del ciclo de pedido contra una base real.
 *
 * El test se excluye de `npm test` para que la suite rápida no dependa de
 * PostgreSQL; este runner lo habilita y fuerza `--runInBand`.
 *
 * Uso: npm run test:integracion
 */
const path = require('path');
const { spawnSync } = require('child_process');

const raiz = path.resolve(__dirname, '..', '..');
const jest = require.resolve('jest/bin/jest');

const resultado = spawnSync(
  process.execPath,
  [
    jest,
    'tests/integracion/pedido.test.js',
    '--runInBand',
    '--forceExit',
    // Sobrescribe la exclusión de jest.config para esta corrida puntual.
    '--testPathIgnorePatterns=/node_modules/',
  ],
  { cwd: raiz, stdio: 'inherit', env: process.env }
);

process.exit(resultado.status ?? 1);
