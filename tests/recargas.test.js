const {
  referenciaDeRecarga,
  parsearReferencia,
  estadoSegunPago,
  validarMonto,
  montoCoincide,
  elegirPagoAprobado,
  MONTO_MIN,
  MONTO_MAX,
} = require('../src/utils/recargas');

describe('referenciaDeRecarga', () => {
  test('genera la referencia con el prefijo esperado', () => {
    expect(referenciaDeRecarga('abc-123')).toBe('recarga:abc-123');
  });
});

describe('parsearReferencia', () => {
  test('detecta una recarga de billetera', () => {
    expect(parsearReferencia('recarga:abc-123')).toEqual({ tipo: 'recarga', id: 'abc-123' });
  });

  test('detecta un pedido (id plano)', () => {
    expect(parsearReferencia('123e4567-e89b-12d3-a456-426614174000')).toEqual({
      tipo: 'pedido',
      id: '123e4567-e89b-12d3-a456-426614174000',
    });
  });

  test('una referencia vacía es desconocida', () => {
    expect(parsearReferencia('')).toEqual({ tipo: 'desconocida', id: null });
    expect(parsearReferencia(undefined)).toEqual({ tipo: 'desconocida', id: null });
  });

  test('un prefijo sin id es desconocido', () => {
    expect(parsearReferencia('recarga:')).toEqual({ tipo: 'desconocida', id: null });
    expect(parsearReferencia('recarga:   ')).toEqual({ tipo: 'desconocida', id: null });
  });

  test('tolera espacios alrededor', () => {
    expect(parsearReferencia('  recarga:xyz  ')).toEqual({ tipo: 'recarga', id: 'xyz' });
  });
});

describe('estadoSegunPago', () => {
  test('aprobado acredita', () => {
    expect(estadoSegunPago('approved')).toBe('aprobada');
  });

  test('pendiente o rechazado no acredita', () => {
    expect(estadoSegunPago('pending')).toBe('pendiente');
    expect(estadoSegunPago('in_process')).toBe('pendiente');
    expect(estadoSegunPago('rejected')).toBe('pendiente');
    expect(estadoSegunPago('cancelled')).toBe('pendiente');
    expect(estadoSegunPago(undefined)).toBe('pendiente');
  });
});

describe('validarMonto', () => {
  test('acepta un monto normal y lo normaliza a 2 decimales', () => {
    expect(validarMonto(1500)).toEqual({ valido: true, monto: 1500 });
    expect(validarMonto('1500.999')).toEqual({ valido: true, monto: 1501 });
  });

  test('rechaza montos inválidos o no positivos', () => {
    expect(validarMonto(0).valido).toBe(false);
    expect(validarMonto(-10).valido).toBe(false);
    expect(validarMonto('abc').valido).toBe(false);
    expect(validarMonto(undefined).valido).toBe(false);
  });

  test('respeta el mínimo', () => {
    expect(validarMonto(MONTO_MIN - 1).valido).toBe(false);
    expect(validarMonto(MONTO_MIN).valido).toBe(true);
  });

  test('respeta el máximo', () => {
    expect(validarMonto(MONTO_MAX + 1).valido).toBe(false);
    expect(validarMonto(MONTO_MAX).valido).toBe(true);
  });
});

describe('montoCoincide', () => {
  test('acepta el mismo monto', () => {
    expect(montoCoincide(1500, 1500)).toBe(true);
    expect(montoCoincide('1500.00', 1500)).toBe(true);
  });

  test('acepta diferencias de centavos', () => {
    expect(montoCoincide(1500, 1500.01)).toBe(true);
    expect(montoCoincide(1500, 1499.99)).toBe(true);
  });

  test('rechaza diferencias reales', () => {
    expect(montoCoincide(1500, 1501)).toBe(false);
    expect(montoCoincide(1500, 1000)).toBe(false);
  });

  test('rechaza valores no numéricos', () => {
    expect(montoCoincide(1500, 'mucho')).toBe(false);
    expect(montoCoincide(undefined, 1500)).toBe(false);
  });
});

describe('elegirPagoAprobado', () => {
  test('prioriza el pago aprobado entre los resultados', () => {
    const resultados = [
      { id: '1', status: 'pending' },
      { id: '2', status: 'approved' },
      { id: '3', status: 'rejected' },
    ];
    expect(elegirPagoAprobado(resultados)).toEqual({ id: '2', status: 'approved' });
  });

  test('devuelve null si ninguno está aprobado', () => {
    expect(elegirPagoAprobado([{ id: '1', status: 'pending' }])).toBeNull();
    expect(elegirPagoAprobado([])).toBeNull();
    expect(elegirPagoAprobado(undefined)).toBeNull();
  });
});
