'use strict';

/**
 * Comisión que paga el cliente.
 *
 * Hasta ahora la comisión se descontaba de la parte del comerciante. A partir
 * de este cambio el cliente la paga aparte (subtotal + envío + comisión) y el
 * comerciante cobra el 100% del subtotal.
 *
 * Guardamos el monto en el pedido para que el reparto sea idempotente y no
 * dependa del porcentaje configurado en el comercio al momento de entregar.
 * En pedidos anteriores la columna queda NULL: el servicio de wallet detecta
 * ese caso y mantiene el cálculo viejo.
 */

const TABLA = 'pedidos';
const COLUMNA = 'comision';

module.exports = {
  async up(queryInterface, Sequelize) {
    const columnas = await queryInterface.describeTable(TABLA);
    if (columnas[COLUMNA]) return;

    await queryInterface.addColumn(TABLA, COLUMNA, {
      type: Sequelize.DECIMAL(10, 2),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    const columnas = await queryInterface.describeTable(TABLA);
    if (!columnas[COLUMNA]) return;

    await queryInterface.removeColumn(TABLA, COLUMNA);
  },
};
