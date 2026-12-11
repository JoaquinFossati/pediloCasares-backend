'use strict';

/**
 * Costo de envío general configurable + override por comercio.
 *
 * - Agrega `costo_envio_global` a la tabla `configuraciones` (por defecto 50).
 * - Hace que `comercios.costoEnvio` sea nullable con default NULL: null
 *   significa "usar el costo general". Los valores actuales se conservan como
 *   override propio de cada comercio.
 */

const TABLA = 'configuraciones';
const CLAVE = 'costo_envio_global';

module.exports = {
  async up(queryInterface, Sequelize) {
    const tablas = await queryInterface.showAllTables();
    const existentes = tablas.map((t) => (typeof t === 'string' ? t : t.tableName));

    if (!existentes.includes(TABLA)) {
      await queryInterface.createTable(TABLA, {
        clave: {
          type: Sequelize.STRING,
          primaryKey: true,
          allowNull: false,
        },
        valor: {
          type: Sequelize.STRING,
          allowNull: false,
        },
        createdAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
        updatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
          defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        },
      });
    }

    await queryInterface.sequelize.query(
      `INSERT INTO "${TABLA}" (clave, valor, "createdAt", "updatedAt")
       VALUES ('${CLAVE}', '50', NOW(), NOW())
       ON CONFLICT (clave) DO NOTHING`
    );

    // Nullable y sin default: null = heredar el costo general.
    await queryInterface.changeColumn('comercios', 'costoEnvio', {
      type: Sequelize.FLOAT,
      allowNull: true,
      defaultValue: null,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      'UPDATE comercios SET "costoEnvio" = 50 WHERE "costoEnvio" IS NULL'
    );

    await queryInterface.changeColumn('comercios', 'costoEnvio', {
      type: Sequelize.FLOAT,
      allowNull: true,
      defaultValue: 50,
    });

    await queryInterface.sequelize.query(
      `DELETE FROM "${TABLA}" WHERE clave = '${CLAVE}'`
    );
  },
};
