const { MercadoPagoConfig } = require('mercadopago');

/**
 * Cliente único de MercadoPago.
 * Compartido por pagos de pedidos y cargas de saldo de billetera.
 */
const getMPClient = () => {
  if (!process.env.MP_ACCESS_TOKEN) {
    throw new Error('MP_ACCESS_TOKEN no configurado en .env');
  }
  return new MercadoPagoConfig({
    accessToken: process.env.MP_ACCESS_TOKEN,
    options: { timeout: 10000 },
  });
};

module.exports = { getMPClient };
