const {
  round2,
  calcularComision,
  calcularDistribucion,
  calcularTotalPedido,
  calcularEfectivoARendir,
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
  test('calcula el porcentaje sobre el subtotal', () => {
    expect(calcularComision(1000, 10)).toBe(100);
    expect(calcularComision(1000, 2)).toBe(20);
    expect(calcularComision(1000, 5)).toBe(50);
  });

  test('usa 2% por defecto cuando no hay porcentaje', () => {
    expect(calcularComision(1000, undefined)).toBe(20);
  });

  test('redondea montos con centavos', () => {
    expect(calcularComision(1234.56, 7.5)).toBe(92.59);
  });

  test('soporta porcentaje 0', () => {
    expect(calcularComision(500, 0)).toBe(0);
  });
});

describe('calcularDistribucion', () => {
  test('el comercio cobra el subtotal completo y el delivery el envío', () => {
    expect(
      calcularDistribucion({ subtotal: 1000, costoEnvio: 300, comision: 20 })
    ).toEqual({ comision: 20, comercianteShare: 1000, deliveryShare: 300 });
  });

  test('sin costo de envío el delivery share es 0', () => {
    const { deliveryShare } = calcularDistribucion({ subtotal: 500, costoEnvio: 0, comision: 10 });
    expect(deliveryShare).toBe(0);
  });

  test('la suma repartida + comisión equivale al total del cliente', () => {
    const subtotal = 1000;
    const costoEnvio = 300;
    const comision = 20;
    const total = calcularTotalPedido({ subtotal, costoEnvio, descuento: 0, comision });
    const { comercianteShare, deliveryShare } = calcularDistribucion({ subtotal, costoEnvio, comision });

    expect(round2(comercianteShare + deliveryShare + comision)).toBe(total);
  });
});

describe('calcularTotalPedido', () => {
  test('suma la comisión que paga el cliente además del pedido y el envío', () => {
    expect(
      calcularTotalPedido({ subtotal: 1000, costoEnvio: 300, descuento: 0, comision: 20 })
    ).toBe(1320);
  });

  test('aplica el descuento del cupón', () => {
    expect(
      calcularTotalPedido({ subtotal: 1000, costoEnvio: 300, descuento: 100, comision: 20 })
    ).toBe(1220);
  });

  test('redondea a 2 decimales', () => {
    expect(
      calcularTotalPedido({ subtotal: 99.99, costoEnvio: 0, descuento: 0, comision: 2 })
    ).toBe(101.99);
  });
});

describe('calcularEfectivoARendir', () => {
  test('en efectivo el delivery rinde el total menos el envío que se queda', () => {
    expect(calcularEfectivoARendir({ total: 10500, costoEnvio: 300 })).toBe(10200);
  });

  test('sin envío rinde el total completo', () => {
    expect(calcularEfectivoARendir({ total: 10500, costoEnvio: 0 })).toBe(10500);
  });

  test('redondea a 2 decimales', () => {
    expect(calcularEfectivoARendir({ total: 101.99, costoEnvio: 1.5 })).toBe(100.49);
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
