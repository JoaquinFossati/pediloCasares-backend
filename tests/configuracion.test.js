jest.mock('../src/models', () => ({
  Configuracion: {
    findByPk: jest.fn(),
    upsert: jest.fn(),
  },
}));

const { Configuracion } = require('../src/models');
const {
  obtenerComisionGlobal,
  actualizarComisionGlobal,
  resolverComisionPorcentaje,
  obtenerCostoEnvioGlobal,
  actualizarCostoEnvioGlobal,
  resolverCostoEnvio,
  invalidarCache,
  COMISION_POR_DEFECTO,
  COSTO_ENVIO_POR_DEFECTO,
} = require('../src/services/configuracion.service');

beforeEach(() => {
  invalidarCache();
  jest.clearAllMocks();
  Configuracion.upsert.mockResolvedValue([{}, 1]);
});

describe('comisión global', () => {
  test('usa el 2% por defecto si no hay fila de configuración', async () => {
    Configuracion.findByPk.mockResolvedValue(null);
    await expect(obtenerComisionGlobal()).resolves.toBe(COMISION_POR_DEFECTO);
  });

  test('lee el valor guardado', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '5' });
    await expect(obtenerComisionGlobal()).resolves.toBe(5);
  });

  test('cachea el valor hasta invalidar o pedir refresco', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '3' });

    await obtenerComisionGlobal();
    await obtenerComisionGlobal();
    expect(Configuracion.findByPk).toHaveBeenCalledTimes(1);

    Configuracion.findByPk.mockResolvedValue({ valor: '4' });
    await obtenerComisionGlobal({ refrescar: true });
    expect(Configuracion.findByPk).toHaveBeenCalledTimes(2);
  });

  test('actualiza la config y el cache', async () => {
    await expect(actualizarComisionGlobal(7)).resolves.toBe(7);
    expect(Configuracion.upsert).toHaveBeenCalledWith({ clave: 'comision_global', valor: '7' });

    Configuracion.findByPk.mockResolvedValue(null);
    await expect(obtenerComisionGlobal()).resolves.toBe(7);
  });

  test('rechaza valores fuera de rango o inválidos', async () => {
    await expect(actualizarComisionGlobal(-1)).rejects.toThrow();
    await expect(actualizarComisionGlobal(101)).rejects.toThrow();
    await expect(actualizarComisionGlobal('abc')).rejects.toThrow();
    expect(Configuracion.upsert).not.toHaveBeenCalled();
  });

  test('el override del comercio pisa al global', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '2' });
    await expect(resolverComisionPorcentaje({ comisionPorcentaje: 7 })).resolves.toBe(7);
  });

  test('sin override usa el global', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '2' });
    await expect(resolverComisionPorcentaje({ comisionPorcentaje: null })).resolves.toBe(2);
    await expect(resolverComisionPorcentaje({})).resolves.toBe(2);
  });

  test('un override de 0 es válido y no hereda', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '5' });
    await expect(resolverComisionPorcentaje({ comisionPorcentaje: 0 })).resolves.toBe(0);
  });
});

describe('costo de envío global', () => {
  test('usa el default si no hay fila de configuración', async () => {
    Configuracion.findByPk.mockResolvedValue(null);
    await expect(obtenerCostoEnvioGlobal()).resolves.toBe(COSTO_ENVIO_POR_DEFECTO);
  });

  test('lee el valor guardado', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '350' });
    await expect(obtenerCostoEnvioGlobal()).resolves.toBe(350);
  });

  test('cachea el valor hasta invalidar o pedir refresco', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '350' });

    await obtenerCostoEnvioGlobal();
    await obtenerCostoEnvioGlobal();
    expect(Configuracion.findByPk).toHaveBeenCalledTimes(1);

    Configuracion.findByPk.mockResolvedValue({ valor: '400' });
    await obtenerCostoEnvioGlobal({ refrescar: true });
    expect(Configuracion.findByPk).toHaveBeenCalledTimes(2);
  });

  test('actualiza la config y el cache, incluido envío gratis (0)', async () => {
    await expect(actualizarCostoEnvioGlobal(0)).resolves.toBe(0);
    expect(Configuracion.upsert).toHaveBeenCalledWith({ clave: 'costo_envio_global', valor: '0' });

    Configuracion.findByPk.mockResolvedValue(null);
    await expect(obtenerCostoEnvioGlobal()).resolves.toBe(0);
  });

  test('rechaza montos negativos o inválidos', async () => {
    await expect(actualizarCostoEnvioGlobal(-1)).rejects.toThrow();
    await expect(actualizarCostoEnvioGlobal('abc')).rejects.toThrow();
    await expect(actualizarCostoEnvioGlobal('')).rejects.toThrow();
    expect(Configuracion.upsert).not.toHaveBeenCalled();
  });

  test('el override del comercio pisa al global', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '50' });
    await expect(resolverCostoEnvio({ costoEnvio: 400 })).resolves.toBe(400);
  });

  test('sin override usa el global', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '50' });
    await expect(resolverCostoEnvio({ costoEnvio: null })).resolves.toBe(50);
    await expect(resolverCostoEnvio({})).resolves.toBe(50);
  });

  test('un override de 0 (envío gratis) es válido y no hereda', async () => {
    Configuracion.findByPk.mockResolvedValue({ valor: '50' });
    await expect(resolverCostoEnvio({ costoEnvio: 0 })).resolves.toBe(0);
  });
});
