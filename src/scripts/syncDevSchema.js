/**
 * Reconcilia el esquema de la base LOCAL de desarrollo con los modelos.
 *
 * Esto usa sync({ alter: true }) a propósito: es la única forma rápida de
 * agregar columnas que quedaron viejas en una base de desarrollo existente.
 *
 * ⚠️  NUNCA se debe ejecutar contra producción. En producción el esquema se
 *     gestiona con migraciones (npm run db:migrate).
 *
 * Uso:
 *   npm run db:sync:dev
 */
require('dotenv').config();
const sequelize = require('../config/database');
require('../models');

const main = async () => {
  if (process.env.NODE_ENV === 'production') {
    console.error('Bloqueado: este script es solo para desarrollo. Usá npm run db:migrate en producción.');
    process.exit(1);
  }

  try {
    await sequelize.authenticate();
    console.log('Reconciliando esquema local (alter: true)...');
    await sequelize.sync({ alter: true });
    console.log('Esquema local actualizado.');
  } catch (err) {
    console.error('Error al sincronizar el esquema:', err.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
};

main();
