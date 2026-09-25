/**
 * MIDDLEWARE DE AUTENTICACIÓN (JWT)
 *
 * Lee el header "Authorization: Bearer <token>", lo valida y deja los
 * datos del usuario en req.usuario = { id, rolId, empresaId, accesoGlobal }.
 *
 * Modo de transición (JWT_OBLIGATORIO distinto de 'true'):
 *   - Sin token -> deja pasar (compatibilidad con el frontend actual).
 *   - Token inválido/expirado -> 401.
 * Modo obligatorio (JWT_OBLIGATORIO=true):
 *   - Sin token -> 401.
 */

const { verificarToken } = require('../config/jwt');

function error401(message) {
    const error = new Error(message);
    error.statusCode = 401;
    return error;
}

function autenticar(req, res, next) {
    const header = req.headers.authorization || '';
    const [tipo, token] = header.split(' ');

    if (!token || tipo !== 'Bearer') {
        if (process.env.JWT_OBLIGATORIO === 'true') {
            return next(error401('Token de autenticación requerido'));
        }
        return next();
    }

    try {
        const payload = verificarToken(token);
        req.usuario = {
            id: payload.sub,
            rolId: payload.rolId,
            empresaId: payload.empresaId,
            accesoGlobal: payload.accesoGlobal
        };
        next();
    } catch (err) {
        const message = err.name === 'TokenExpiredError'
            ? 'La sesión expiró, inicia sesión de nuevo'
            : 'Token inválido';
        next(error401(message));
    }
}

module.exports = { autenticar };
