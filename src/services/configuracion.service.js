const { Configuracion } = require('../models');

const CLAVE_COMISION_GLOBAL = 'comision_global';
const CLAVE_COSTO_ENVIO_GLOBAL = 'costo_envio_global';
const COMISION_POR_DEFECTO = 2;
const COSTO_ENVIO_POR_DEFECTO = 50;

let cacheComisionGlobal = null;
let cacheCostoEnvioGlobal = null;

const normalizarPorcentaje = (valor, porDefecto = COMISION_POR_DEFECTO) => {
  const n = parseFloat(valor);
  if (!Number.isFinite(n) || n < 0 || n > 100) return porDefecto;
  return n;
};

// Un monto puede ser 0 (ej: envío gratis). null/undefined/inválido usa el default.
const normalizarMonto = (valor, porDefecto = COSTO_ENVIO_POR_DEFECTO) => {
  if (valor === null || valor === undefined || valor === '') return porDefecto;
  const n = parseFloat(valor);
  if (!Number.isFinite(n) || n < 0) return porDefecto;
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

/**
 * Costo de envío general de la plataforma. Mismo esquema que la comisión:
 * cada comercio puede pisarlo con su propio `costoEnvio`.
 */
const obtenerCostoEnvioGlobal = async ({ refrescar = false } = {}) => {
  if (!refrescar && cacheCostoEnvioGlobal !== null) return cacheCostoEnvioGlobal;

  try {
    const fila = await Configuracion.findByPk(CLAVE_COSTO_ENVIO_GLOBAL);
    cacheCostoEnvioGlobal = normalizarMonto(fila?.valor);
  } catch (err) {
    console.error('[configuracion] No se pudo leer el costo de envío global:', err.message);
    cacheCostoEnvioGlobal = COSTO_ENVIO_POR_DEFECTO;
  }
  return cacheCostoEnvioGlobal;
};

const actualizarCostoEnvioGlobal = async (valor) => {
  const n = normalizarMonto(valor, null);
  if (n === null) throw new Error('El costo de envío debe ser un número mayor o igual a 0');

  await Configuracion.upsert({ clave: CLAVE_COSTO_ENVIO_GLOBAL, valor: String(n) });
  cacheCostoEnvioGlobal = n;
  return n;
};

/**
 * Resuelve el costo de envío de un comercio:
 * - si el comercio tiene un costo propio (no nulo), se usa ese;
 * - si no, se usa el costo general de la plataforma.
 */
const resolverCostoEnvio = async (comercio) => {
  const override = comercio?.costoEnvio;
  if (override !== null && override !== undefined && override !== '') {
    return normalizarMonto(override, await obtenerCostoEnvioGlobal());
  }
  return obtenerCostoEnvioGlobal();
};

const invalidarCache = () => {
  cacheComisionGlobal = null;
  cacheCostoEnvioGlobal = null;
};

module.exports = {
  CLAVE_COMISION_GLOBAL,
  CLAVE_COSTO_ENVIO_GLOBAL,
  COMISION_POR_DEFECTO,
  COSTO_ENVIO_POR_DEFECTO,
  obtenerComisionGlobal,
  actualizarComisionGlobal,
  resolverComisionPorcentaje,
  obtenerCostoEnvioGlobal,
  actualizarCostoEnvioGlobal,
  resolverCostoEnvio,
  invalidarCache,
};
