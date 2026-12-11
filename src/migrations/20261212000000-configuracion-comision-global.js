'use strict';

/**
 * Comisión general configurable + override por comercio.
 *
 * - Crea la tabla `configuraciones` (clave/valor) con `comision_global = 2`.
 * - Hace que `comercios.comisionPorcentaje` sea nullable: null significa
 *   "usar la comisión general". Los valores actuales pasan a NULL para que
 *   todos hereden la configuración global; desde el panel de admin se puede
 *   volver a poner un porcentaje propio a un comercio puntual.
 */

const TABLA = 'configuraciones';
const CLAVE = 'comision_global';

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
       VALUES ('${CLAVE}', '2', NOW(), NOW())
       ON CONFLICT (clave) DO NOTHING`
    );

    await queryInterface.changeColumn('comercios', 'comisionPorcentaje', {
      type: Sequelize.FLOAT,
      allowNull: true,
      defaultValue: null,
    });

    await queryInterface.sequelize.query(
      'UPDATE comercios SET "comisionPorcentaje" = NULL'
    );
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.query(
      'UPDATE comercios SET "comisionPorcentaje" = 2 WHERE "comisionPorcentaje" IS NULL'
    );

    await queryInterface.changeColumn('comercios', 'comisionPorcentaje', {
      type: Sequelize.FLOAT,
      allowNull: false,
      defaultValue: 2,
    });

    await queryInterface.dropTable(TABLA);
  },
};
