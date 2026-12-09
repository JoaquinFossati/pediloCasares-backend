const { authorize } = require('../src/middleware/auth.middleware');

const mockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('authorize', () => {
  test('permite el rol autorizado', () => {
    const next = jest.fn();
    const res = mockRes();
    authorize('admin')({ user: { rol: 'admin' } }, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('rechaza un rol no autorizado con 403', () => {
    const next = jest.fn();
    const res = mockRes();
    authorize('admin')({ user: { rol: 'delivery' } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'No tenés permiso para esta acción' });
  });

  test('permite cualquiera de varios roles', () => {
    const next = jest.fn();
    const res = mockRes();
    authorize('admin', 'comerciante', 'delivery')({ user: { rol: 'comerciante' } }, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
