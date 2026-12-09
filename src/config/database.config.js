require('dotenv').config();

// Configuración compatible con sequelize-cli (migraciones).
// El runtime de la app sigue usando src/config/database.js.

const usarSSL = process.env.DB_SSL === 'true' || Boolean(process.env.DATABASE_URL);

const dialectOptions = usarSSL
  ? { ssl: { require: true, rejectUnauthorized: false } }
  : {};

const desdeUrl = (url) => {
  const parsed = new URL(url);
  return {
    username: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    host: parsed.hostname,
    port: parsed.port || 5432,
    dialect: 'postgres',
    logging: false,
    dialectOptions,
  };
};

const base = process.env.DATABASE_URL
  ? desdeUrl(process.env.DATABASE_URL)
  : {
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      host: process.env.DB_HOST,
      port: process.env.DB_PORT || 5432,
      dialect: 'postgres',
      logging: false,
      dialectOptions,
    };

module.exports = {
  development: base,
  test: base,
  production: base,
};
