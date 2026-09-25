/**
 * CONFIGURACIÓN JWT
 * Firma y verificación de tokens de sesión
 */

const jwt = require('jsonwebtoken');

const EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h';

function getSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        throw new Error('JWT_SECRET no está configurado en las variables de entorno');
    }
    return secret;
}

/**
 * Firmar un token con los datos mínimos del usuario.
 * Los permisos NO van en el token: se consultan en la BD para que
 * un cambio en la matriz de permisos aplique de inmediato.
 */
function firmarToken(user) {
    const payload = {
        sub: user.UsuarioID,
        rolId: user.RolID,
        empresaId: user.EmpresaID,
        accesoGlobal: user.AccesoGlobal
    };
    return jwt.sign(payload, getSecret(), { expiresIn: EXPIRES_IN });
}

/**
 * Verificar un token. Lanza error si es inválido o expiró.
 */
function verificarToken(token) {
    return jwt.verify(token, getSecret());
}

module.exports = {
    firmarToken,
    verificarToken,
    EXPIRES_IN
};
