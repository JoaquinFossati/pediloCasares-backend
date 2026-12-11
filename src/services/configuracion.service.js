const { Configuracion } = require('../models');

const CLAVE_COMISION_GLOBAL = 'comision_global';
const COMISION_POR_DEFECTO = 2;

let cacheComisionGlobal = null;

const normalizarPorcentaje = (valor, porDefecto = COMISION_POR_DEFECTO) => {
  const n = parseFloat(valor);
  if (!Number.isFinite(n) || n < 0 || n > 100) return porDefecto;
  return n;
};

/**
 * Comisión general de la plataforma, configurable desde el panel de admin.
 * Se cachea en memoria y se invalida al actualizarla desde la API.
 */
const obtenerComisionGlobal = async ({ refrescar = false } = {}) => {
  if (!refrescar && cacheComisionGlobal !== null) return cacheComisionGlobal;

  try {
    const fila = await Configuracion.findByPk(CLAVE_COMISION_GLOBAL);
    cacheComisionGlobal = normalizarPorcentaje(fila?.valor);
  } catch (err) {
    // Si todavía no corrió la migración, usar el valor por defecto.
    console.error('[configuracion] No se pudo leer la comisión global:', err.message);
    cacheComisionGlobal = COMISION_POR_DEFECTO;
  }
  return cacheComisionGlobal;
};

const actualizarComisionGlobal = async (valor) => {
  const n = normalizarPorcentaje(valor, null);
  if (n === null) throw new Error('La comisión debe ser un número entre 0 y 100');

  await Configuracion.upsert({ clave: CLAVE_COMISION_GLOBAL, valor: String(n) });
  cacheComisionGlobal = n;
  return n;
};

/**
 * Resuelve el porcentaje que corresponde a un comercio:
 * - si el comercio tiene una comisión propia (no nula), se usa esa;
 * - si no, se usa la comisión general de la plataforma.
 */
const resolverComisionPorcentaje = async (comercio) => {
  const override = comercio?.comisionPorcentaje;
  if (override !== null && override !== undefined && override !== '') {
    return normalizarPorcentaje(override, await obtenerComisionGlobal());
  }
  const global = await obtenerComisionGlobal();
  return global;
};

const invalidarCache = () => { cacheComisionGlobal = null; };

module.exports = {
  CLAVE_COMISION_GLOBAL,
  COMISION_POR_DEFECTO,
  obtenerComisionGlobal,
  actualizarComisionGlobal,
  resolverComisionPorcentaje,
  invalidarCache,
};
