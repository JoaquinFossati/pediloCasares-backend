const crypto = require('crypto');
const { parseSignatureHeader, validarFirmaMP } = require('../src/utils/mercadoPago');

const SECRET = 'super-secret-webhook-key';

const firmar = ({ dataId, requestId, ts }) => {
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', SECRET).update(manifest).digest('hex');
  return `ts=${ts},v1=${v1}`;
};

describe('parseSignatureHeader', () => {
  test('parsea ts y v1 del header', () => {
    expect(parseSignatureHeader('ts=1700000000,v1=abcdef')).toEqual({
      ts: '1700000000',
      v1: 'abcdef',
    });
  });

  test('header vacío devuelve objeto vacío', () => {
    expect(parseSignatureHeader('')).toEqual({});
    expect(parseSignatureHeader(undefined)).toEqual({});
  });
});

describe('validarFirmaMP', () => {
  const dataId = '1234567890';
  const requestId = 'req-abc-123';
  const ts = '1700000000';

  test('acepta una firma válida', () => {
    expect(
      validarFirmaMP({
        xSignature: firmar({ dataId, requestId, ts }),
        xRequestId: requestId,
        dataId,
        secret: SECRET,
      })
    ).toBe(true);
  });

  test('rechaza una firma con otro secreto', () => {
    const xSignature = firmar({ dataId, requestId, ts });
    expect(
      validarFirmaMP({ xSignature, xRequestId: requestId, dataId, secret: 'otro-secreto' })
    ).toBe(false);
  });

  test('rechaza si el dataId fue manipulado', () => {
    const xSignature = firmar({ dataId, requestId, ts });
    expect(
      validarFirmaMP({ xSignature, xRequestId: requestId, dataId: '999', secret: SECRET })
    ).toBe(false);
  });

  test('rechaza si cambia el request-id', () => {
    const xSignature = firmar({ dataId, requestId, ts });
    expect(
      validarFirmaMP({ xSignature, xRequestId: 'otro-request', dataId, secret: SECRET })
    ).toBe(false);
  });

  test('rechaza si falta el header de firma', () => {
    expect(
      validarFirmaMP({ xSignature: '', xRequestId: requestId, dataId, secret: SECRET })
    ).toBe(false);
  });

  test('rechaza si falta el request-id', () => {
    expect(
      validarFirmaMP({ xSignature: firmar({ dataId, requestId, ts }), xRequestId: '', dataId, secret: SECRET })
    ).toBe(false);
  });

  test('devuelve null si no hay secret configurado', () => {
    expect(
      validarFirmaMP({ xSignature: 'algo', xRequestId: requestId, dataId, secret: undefined })
    ).toBeNull();
  });

  test('no explota con una firma mal formada', () => {
    expect(
      validarFirmaMP({ xSignature: 'basura', xRequestId: requestId, dataId, secret: SECRET })
    ).toBe(false);
  });
});
