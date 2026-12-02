const usuarioModel = require('../models/usuario.model');
const rolModel = require('../models/rol.model');

/**
 * GET /api/usuarios/:empresaId
 */
async function getUsuarios(req, res, next) {
    try {
        const { empresaId } = req.params;

        console.log('📥 Listando usuarios - empresa:', empresaId);

        const usuarios = await usuarioModel.getUsuarios(parseInt(empresaId));

        res.json({
            success: true,
            data: usuarios
        });

    } catch (error) {
        console.log('❌ Error:', error.message);
        next(error);
    }
}

/**
 * POST /api/usuarios
 */
async function crearUsuario(req, res, next) {
    try {
        const { empresaId, nombreCompleto, rolId, sedeId, password } = req.body;

        // Validaciones
        if (!nombreCompleto || !nombreCompleto.trim()) {
            return res.status(400).json({
                success: false,
                error: { message: 'El nombre completo es obligatorio' }
            });
        }

        if (!rolId) {
            return res.status(400).json({
                success: false,
                error: { message: 'El rol es obligatorio' }
            });
        }

        if (!password || password.length < 6) {
            return res.status(400).json({
                success: false,
                error: { message: 'La contraseña debe tener al menos 6 caracteres' }
            });
        }

        console.log('📥 Creando usuario:', nombreCompleto);

        const usuario = await usuarioModel.crearUsuario(
            parseInt(empresaId),
            nombreCompleto.trim(),
            parseInt(rolId),
            sedeId ? parseInt(sedeId) : null,
            password
        );

        console.log('✅ Usuario creado:', usuario.nombreUsuario);

        res.json({
            success: true,
            data: usuario
        });

    } catch (error) {
        console.log('❌ Error:', error.message);
        next(error);
    }
}

/**
 * PUT /api/usuarios/:usuarioId
 * Edita un usuario. Solo para roles con permiso GESTIONAR_CONFIG.
 * Body (todos opcionales, solo se cambia lo que venga):
 *   { nombreCompleto, nombreUsuario, email, rolId, sedeId, password }
 * password vacío o ausente = no se cambia la contraseña.
 *
 * Quién edita sale del JWT (req.usuario), no del body: por eso este
 * endpoint exige token aunque JWT_OBLIGATORIO siga en false.
 */
async function actualizarUsuario(req, res, next) {
    const fallo = (status, message) =>
        res.status(status).json({ success: false, error: { message } });

    try {
        if (!req.usuario) {
            return fallo(401, 'Token de autenticación requerido');
        }

        const puedeEditar = await rolModel.rolTienePermiso(req.usuario.rolId, 'GESTIONAR_CONFIG');
        if (!puedeEditar) {
            return fallo(403, 'No tienes permiso para editar usuarios');
        }

        const usuarioId = parseInt(req.params.usuarioId);
        const actual = await usuarioModel.getUsuarioBasico(usuarioId);
        if (!actual || actual.empresaId !== req.usuario.empresaId) {
            return fallo(404, 'Usuario no encontrado');
        }

        const esUnoMismo = usuarioId === Number(req.usuario.id);
        const { nombreCompleto, nombreUsuario, email, rolId, sedeId, password } = req.body;
        const cambios = {};

        // Nombre completo
        if (nombreCompleto !== undefined) {
            if (!String(nombreCompleto).trim()) return fallo(400, 'El nombre completo es obligatorio');
            cambios.nombreCompleto = String(nombreCompleto).trim();
        }

        // Nombre de usuario (con el que se inicia sesión)
        if (nombreUsuario !== undefined) {
            const limpio = String(nombreUsuario).trim().toLowerCase();
            if (!/^[a-z0-9._]{3,50}$/.test(limpio)) {
                return fallo(400, 'El usuario debe tener 3 a 50 caracteres: letras sin tilde, números, punto o guion bajo');
            }
            if (await usuarioModel.nombreUsuarioOcupado(limpio, usuarioId)) {
                return fallo(409, `El usuario "${limpio}" ya existe`);
            }
            cambios.nombreUsuario = limpio;
        }

        // Email (opcional; vacío = sin email)
        if (email !== undefined) {
            const limpio = email ? String(email).trim() : '';
            if (limpio && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpio)) {
                return fallo(400, 'El email no es válido');
            }
            cambios.email = limpio || null;
        }

        // Rol y sede (van juntos: el rol decide si hace falta sede)
        let requiereSede = actual.rolRequiereSede;
        if (rolId !== undefined && parseInt(rolId) !== actual.rolId) {
            if (esUnoMismo) {
                return fallo(400, 'No puedes cambiar tu propio rol (perderías el acceso a Configuración)');
            }
            const rol = await usuarioModel.getRolEmpresa(parseInt(rolId), actual.empresaId);
            if (!rol) return fallo(400, 'El rol no existe');
            cambios.rolId = rol.id;
            requiereSede = rol.requiereSede;
            // Al pasar a un rol global se quita la sede
            if (!requiereSede) cambios.sedeId = null;
        }

        if (requiereSede && sedeId !== undefined) {
            if (!sedeId) return fallo(400, 'Este rol requiere una sede');
            if (!(await usuarioModel.sedeValida(parseInt(sedeId), actual.empresaId))) {
                return fallo(400, 'La sede no existe');
            }
            cambios.sedeId = parseInt(sedeId);
        }
        if (requiereSede && cambios.rolId !== undefined && cambios.sedeId === undefined) {
            return fallo(400, 'Este rol requiere una sede');
        }

        // Contraseña (opcional)
        if (password) {
            if (String(password).length < 6) {
                return fallo(400, 'La contraseña debe tener al menos 6 caracteres');
            }
            cambios.password = String(password);
        }

        console.log('📥 Editando usuario:', usuarioId, 'campos:', Object.keys(cambios).join(', ') || '(ninguno)');

        const actualizado = await usuarioModel.actualizarUsuario(
            usuarioId, cambios, `USR:${req.usuario.id}`
        );
        if (!actualizado) return fallo(404, 'Usuario no encontrado');

        console.log('✅ Usuario actualizado:', actualizado.nombreUsuario);

        res.json({
            success: true,
            data: actualizado
        });

    } catch (error) {
        console.log('❌ Error:', error.message);
        next(error);
    }
}

/**
 * DELETE /api/usuarios/:usuarioId
 */
async function eliminarUsuario(req, res, next) {
    try {
        const { usuarioId } = req.params;

        console.log('📥 Eliminando usuario:', usuarioId);

        await usuarioModel.eliminarUsuario(parseInt(usuarioId));

        console.log('✅ Usuario eliminado');

        res.json({
            success: true,
            message: 'Usuario eliminado'
        });

    } catch (error) {
        console.log('❌ Error:', error.message);
        next(error);
    }
}

module.exports = {
    getUsuarios,
    crearUsuario,
    actualizarUsuario,
    eliminarUsuario
};
