const {
  round2,
  calcularComision,
  calcularDistribucion,
  calcularDescuentoCupon,
} = require('../src/utils/money');

describe('round2', () => {
  test('redondea a 2 decimales', () => {
    expect(round2(10.005)).toBe(10.01);
    expect(round2(10.004)).toBe(10);
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });
});

describe('calcularComision', () => {
  test('aplica el porcentaje sobre el subtotal', () => {
    expect(calcularComision(1000, 10)).toEqual({ comision: 100, comercianteShare: 900 });
  });

  test('usa 10% por defecto cuando no hay porcentaje', () => {
    expect(calcularComision(1000, undefined)).toEqual({ comision: 100, comercianteShare: 900 });
  });

  test('redondea montos con centavos', () => {
    const { comision, comercianteShare } = calcularComision(1234.56, 7.5);
    expect(comision).toBe(92.59);
    expect(comercianteShare).toBe(1141.97);
    expect(comision + comercianteShare).toBe(1234.56);
  });

  test('no pierde ni crea centavos: comisión + share = subtotal', () => {
    for (const subtotal of [99.99, 333.33, 1000.01, 7.77]) {
      const { comision, comercianteShare } = calcularComision(subtotal, 13.37);
      expect(round2(comision + comercianteShare)).toBe(round2(subtotal));
    }
  });

  test('soporta porcentaje 0', () => {
    expect(calcularComision(500, 0)).toEqual({ comision: 0, comercianteShare: 500 });
  });
});

describe('calcularDistribucion', () => {
  test('reparte subtotal y costo de envío correctamente', () => {
    expect(
      calcularDistribucion({ subtotal: 1000, costoEnvio: 300, comisionPorcentaje: 10 })
    ).toEqual({ comision: 100, comercianteShare: 900, deliveryShare: 300 });
  });

  test('sin costo de envío el delivery share es 0', () => {
    const { deliveryShare } = calcularDistribucion({ subtotal: 500, costoEnvio: 0, comisionPorcentaje: 15 });
    expect(deliveryShare).toBe(0);
  });
});

describe('calcularDescuentoCupon', () => {
  test('cupón porcentual', () => {
    expect(calcularDescuentoCupon({ tipo: 'porcentaje', valor: 15, subtotal: 1000 })).toBe(150);
  });

  test('cupón fijo', () => {
    expect(calcularDescuentoCupon({ tipo: 'fijo', valor: 200, subtotal: 1000 })).toBe(200);
  });

  test('el descuento fijo nunca supera el subtotal', () => {
    expect(calcularDescuentoCupon({ tipo: 'fijo', valor: 5000, subtotal: 1000 })).toBe(1000);
  });

  test('subtotal 0 no genera descuento', () => {
    expect(calcularDescuentoCupon({ tipo: 'porcentaje', valor: 10, subtotal: 0 })).toBe(0);
  });

  test('redondea el porcentaje a 2 decimales', () => {
    expect(calcularDescuentoCupon({ tipo: 'porcentaje', valor: 33.33, subtotal: 99.99 })).toBe(33.33);
  });
});
