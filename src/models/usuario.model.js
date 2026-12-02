const { getPool } = require('../config/database');

/**
 * Listar usuarios de una empresa
 */
async function getUsuarios(empresaId) {
    const pool = getPool();
    const result = await pool.query(`
        SELECT
            u.UsuarioID AS "id",
            u.NombreCompleto AS "nombreCompleto",
            u.NombreUsuario AS "nombreUsuario",
            u.Email AS "email",
            r.RolID AS "rolId",
            r.Nombre AS "rolNombre",
            r.Codigo AS "rolCodigo",
            r.EsSistema AS "rolEsSistema",
            s.SedeID AS "sedeId",
            s.Nombre AS "sedeNombre"
        FROM Usuario u
        INNER JOIN Rol r ON u.RolID = r.RolID
        LEFT JOIN UsuarioSede us ON u.UsuarioID = us.UsuarioID AND us.EsPrincipal = TRUE
        LEFT JOIN Sede s ON us.SedeID = s.SedeID
        WHERE u.EmpresaID = $1 AND u.Activo = TRUE
        ORDER BY u.NombreCompleto
    `, [empresaId]);
    return result.rows;
}

/**
 * Generar NombreUsuario único a partir del nombre completo
 */
async function generarNombreUsuario(nombreCompleto) {
    const pool = getPool();

    // Normalizar: "Juan Pérez García" -> "juan.perez"
    const limpio = nombreCompleto
        .toLowerCase()
        .normalize('NFD').replace(/[̀-ͯ]/g, '') // quitar tildes
        .replace(/[^a-z\s]/g, '')                         // solo letras y espacios
        .trim()
        .split(/\s+/);

    const base = limpio.length >= 2
        ? `${limpio[0]}.${limpio[1]}`
        : limpio[0];

    // Verificar si existe, agregar número si es necesario
    let candidato = base;
    let contador = 1;

    while (true) {
        const result = await pool.query(
            `SELECT COUNT(*) AS total FROM Usuario WHERE NombreUsuario = $1`,
            [candidato]
        );

        if (parseInt(result.rows[0].total) === 0) {
            return candidato;
        }

        contador++;
        candidato = `${base}${contador}`;
    }
}

/**
 * Crear un nuevo usuario
 */
async function crearUsuario(empresaId, nombreCompleto, rolId, sedeId, password) {
    const pool = getPool();

    const nombreUsuario = await generarNombreUsuario(nombreCompleto);

    // INSERT ... SELECT permite generar el salt una vez y usarlo dos veces
    const result = await pool.query(`
        INSERT INTO Usuario
            (EmpresaID, RolID, NombreCompleto, NombreUsuario, PasswordHash, PasswordSalt, RequiereCambioPass, CreadoPor)
        SELECT
            $1, $2, $3, $4,
            fn_HashPassword($5, s.salt), s.salt, FALSE, 'CONFIG'
        FROM (SELECT gen_random_bytes(32) AS salt) s
        RETURNING UsuarioID AS "id", NombreUsuario AS "nombreUsuario"
    `, [empresaId, rolId, nombreCompleto, nombreUsuario, password]);

    const nuevoUsuario = result.rows[0];

    if (sedeId) {
        await pool.query(`
            INSERT INTO UsuarioSede (UsuarioID, SedeID, EsPrincipal)
            VALUES ($1, $2, TRUE)
        `, [nuevoUsuario.id, sedeId]);
    }

    return {
        id: nuevoUsuario.id,
        nombreUsuario: nuevoUsuario.nombreUsuario
    };
}

/**
 * Eliminar (desactivar) un usuario
 */
async function eliminarUsuario(usuarioId) {
    const pool = getPool();
    await pool.query(`
        UPDATE Usuario
        SET Activo = FALSE,
            FechaModificacion = NOW(),
            ModificadoPor = 'CONFIG'
        WHERE UsuarioID = $1
    `, [usuarioId]);
    return { success: true };
}

/**
 * Actualizar un usuario existente.
 * Solo toca los campos que vienen en `cambios`:
 *   { nombreCompleto, nombreUsuario, email, rolId, sedeId, password }
 * - password: si viene, se genera salt nuevo y se desbloquea la cuenta.
 * - sedeId: undefined = no tocar; null = sin sede (rol global); número = nueva sede principal.
 * Todo en una transacción: o se aplica completo o nada.
 */
async function actualizarUsuario(usuarioId, cambios, modificadoPor) {
    const pool = getPool();
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const sets = [];
        const valores = [];
        const agregar = (sql, valor) => {
            valores.push(valor);
            sets.push(sql.replace('?', `$${valores.length}`));
        };

        if (cambios.nombreCompleto !== undefined) agregar('NombreCompleto = ?', cambios.nombreCompleto);
        if (cambios.nombreUsuario !== undefined) agregar('NombreUsuario = ?', cambios.nombreUsuario);
        if (cambios.email !== undefined) agregar('Email = ?', cambios.email);
        if (cambios.rolId !== undefined) agregar('RolID = ?', cambios.rolId);

        if (cambios.password !== undefined) {
            // Salt nuevo por cada cambio de contraseña; se reutiliza vía subconsulta
            agregar('PasswordSalt = s.salt, PasswordHash = fn_HashPassword(?, s.salt)', cambios.password);
            sets.push('IntentosFallidos = 0', 'BloqueadoHasta = NULL');
        }

        agregar('ModificadoPor = ?', modificadoPor);
        sets.push('FechaModificacion = NOW()');

        valores.push(usuarioId);
        const from = cambios.password !== undefined
            ? 'FROM (SELECT gen_random_bytes(32) AS salt) s'
            : '';

        const result = await client.query(`
            UPDATE Usuario
            SET ${sets.join(', ')}
            ${from}
            WHERE UsuarioID = $${valores.length} AND Activo = TRUE
            RETURNING UsuarioID AS "id", NombreUsuario AS "nombreUsuario"
        `, valores);

        if (result.rowCount === 0) {
            await client.query('ROLLBACK');
            return null;
        }

        if (cambios.sedeId !== undefined) {
            // Un usuario tiene como máximo una sede (la principal)
            await client.query(`DELETE FROM UsuarioSede WHERE UsuarioID = $1`, [usuarioId]);
            if (cambios.sedeId !== null) {
                await client.query(`
                    INSERT INTO UsuarioSede (UsuarioID, SedeID, EsPrincipal)
                    VALUES ($1, $2, TRUE)
                `, [usuarioId, cambios.sedeId]);
            }
        }

        await client.query('COMMIT');
        return result.rows[0];

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Datos mínimos de un usuario activo (para validar una edición)
 */
async function getUsuarioBasico(usuarioId) {
    const pool = getPool();
    const result = await pool.query(`
        SELECT u.UsuarioID AS "id", u.EmpresaID AS "empresaId", u.RolID AS "rolId",
               r.Codigo AS "rolCodigo", r.RequiereSede AS "rolRequiereSede"
        FROM Usuario u
        INNER JOIN Rol r ON u.RolID = r.RolID
        WHERE u.UsuarioID = $1 AND u.Activo = TRUE
    `, [usuarioId]);
    return result.rows[0] || null;
}

/**
 * ¿Existe otro usuario (activo o no) con ese NombreUsuario?
 * Incluye inactivos porque la columna es UNIQUE en la BD.
 */
async function nombreUsuarioOcupado(nombreUsuario, excluirUsuarioId) {
    const pool = getPool();
    const result = await pool.query(`
        SELECT COUNT(*) AS total FROM Usuario
        WHERE LOWER(NombreUsuario) = LOWER($1) AND UsuarioID <> $2
    `, [nombreUsuario, excluirUsuarioId]);
    return parseInt(result.rows[0].total) > 0;
}

/**
 * Datos de un rol de la empresa (para validar el cambio de rol)
 */
async function getRolEmpresa(rolId, empresaId) {
    const pool = getPool();
    const result = await pool.query(`
        SELECT RolID AS "id", Codigo AS "codigo", RequiereSede AS "requiereSede"
        FROM Rol WHERE RolID = $1 AND (EmpresaID = $2 OR EmpresaID IS NULL) AND Activo = TRUE
    `, [rolId, empresaId]);
    return result.rows[0] || null;
}

/**
 * ¿La sede existe, está activa y es de la empresa?
 */
async function sedeValida(sedeId, empresaId) {
    const pool = getPool();
    const result = await pool.query(`
        SELECT COUNT(*) AS total FROM Sede
        WHERE SedeID = $1 AND EmpresaID = $2 AND Activa = TRUE
    `, [sedeId, empresaId]);
    return parseInt(result.rows[0].total) > 0;
}

module.exports = {
    getUsuarios,
    crearUsuario,
    actualizarUsuario,
    getUsuarioBasico,
    nombreUsuarioOcupado,
    getRolEmpresa,
    sedeValida,
    eliminarUsuario
};
