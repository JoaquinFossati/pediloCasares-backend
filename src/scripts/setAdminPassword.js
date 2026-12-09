/**
 * Rota la contraseña de un admin sin tocar el resto de la base.
 *
 * Uso:
 *   ADMIN_EMAIL=admin@tudominio.com ADMIN_PASSWORD='una-clave-larga-y-unica' npm run admin:password
 *
 * También acepta SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD como fallback.
 * No imprime la contraseña en consola.
 */
require('dotenv').config();
const sequelize = require('../config/database');
const User = require('../models/User');

const email = process.env.ADMIN_EMAIL || process.env.SEED_ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD;

const main = async () => {
  if (!email || !password) {
    console.error('Definí ADMIN_EMAIL y ADMIN_PASSWORD en el entorno.');
    process.exit(1);
  }
  if (password.length < 12) {
    console.error('La contraseña debe tener al menos 12 caracteres.');
    process.exit(1);
  }

  try {
    await sequelize.authenticate();
    const admin = await User.findOne({ where: { email, rol: 'admin' } });
    if (!admin) {
      console.error(`No existe un admin con email ${email}.`);
      process.exit(1);
    }

    // Al actualizar por instancia se dispara el hook que hashea la contraseña.
    await admin.update({ password, refreshToken: null });

    console.log(`Contraseña actualizada para ${email}. Se cerraron las sesiones activas.`);
  } catch (err) {
    console.error('Error al actualizar la contraseña:', err.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
};

main();
