/**
 * MODELO: Control de tablets
 *
 * Inventario de tablets por sede y su cadena de custodia (entregas y
 * devoluciones con fotos, estado y firma del mesero).
 *
 * Fechas en TIMESTAMPTZ: se guardan como instante absoluto y el navegador
 * las muestra en hora local. "Hoy" se calcula en hora de Colombia.
 */

const { getPool } = require('../config/database');

const MODULO = 'TABLETS';
const ZONA = 'America/Bogota';

// Puntos del estado de la tablet (mismo orden y claves que el frontend)
const CHECKLIST = ['pantalla', 'carcasa', 'tactil', 'cargador', 'funda'];

class ErrorNegocio extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

// ---------------------------------------------------------------------
// Módulo por sede
// ---------------------------------------------------------------------

async function moduloHabilitado(sedeId, db = getPool()) {
    const { rows } = await db.query(
        `SELECT Habilitado AS "h" FROM SedeModulo WHERE SedeID = $1 AND Modulo = $2`,
        [sedeId, MODULO]
    );
    return rows.length > 0 && rows[0].h === true;
}

async function sedesConModulo(empresaId) {
    const { rows } = await getPool().query(`
        SELECT s.SedeID AS "sedeId", s.Nombre AS "nombre", TRIM(s.CodigoCorto) AS "codigo",
               COALESCE(sm.Habilitado, FALSE) AS "habilitado",
               (SELECT COUNT(*)::int FROM Tablet t WHERE t.SedeID = s.SedeID AND t.Activa) AS "tablets"
        FROM Sede s
        LEFT JOIN SedeModulo sm ON sm.SedeID = s.SedeID AND sm.Modulo = $2
        WHERE s.EmpresaID = $1 AND s.Activa = TRUE
        ORDER BY s.Nombre
    `, [empresaId, MODULO]);
    return rows;
}

async function setModulo(sedeId, habilitado, usuarioId) {
    await getPool().query(`
        INSERT INTO SedeModulo (SedeID, Modulo, Habilitado, ModificadoPor)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (SedeID, Modulo)
        DO UPDATE SET Habilitado = $3, ModificadoPor = $4, FechaModificacion = NOW()
    `, [sedeId, MODULO, habilitado, usuarioId || null]);
}

// ---------------------------------------------------------------------
// Inventario
// ---------------------------------------------------------------------

async function listarTablets(sedeId) {
    // Para cada tablet: la entrega vigente (si está en uso), el último
    // movimiento con fotos y la última devolución con novedad.
    const { rows } = await getPool().query(`
        SELECT
            t.TabletID AS "id", t.Codigo AS "codigo", t.Modelo AS "modelo", t.Serial AS "serial",
            t.Estado AS "estado",
            ent.MovimientoID AS "entregaId", ent.Responsable AS "responsable", ent.Turno AS "turno",
            ent.Fecha AS "entregadaEn",
            fot.Tipo AS "ultimaFotoMovimiento", fot.Fecha AS "ultimaFotoFecha", fot.fotos AS "ultimasFotos",
            nov.ResponsableNovedad AS "responsableNovedad", nov.Checklist AS "checklistNovedad"
        FROM Tablet t
        LEFT JOIN LATERAL (
            SELECT m.* FROM TabletMovimiento m
            WHERE m.TabletID = t.TabletID AND m.Tipo = 'ENTREGA'
            ORDER BY m.Fecha DESC LIMIT 1
        ) ent ON t.Estado = 'EN_USO'
        LEFT JOIN LATERAL (
            SELECT m.Tipo, m.Fecha,
                   json_agg(json_build_object('id', f.FotoID, 'tipo', f.Tipo) ORDER BY f.Tipo) AS fotos
            FROM TabletMovimiento m
            JOIN TabletFoto f ON f.MovimientoID = m.MovimientoID AND f.Tipo <> 'FIRMA'
            WHERE m.TabletID = t.TabletID
            GROUP BY m.MovimientoID, m.Tipo, m.Fecha
            ORDER BY m.Fecha DESC LIMIT 1
        ) fot ON TRUE
        LEFT JOIN LATERAL (
            SELECT m.ResponsableNovedad, m.Checklist FROM TabletMovimiento m
            WHERE m.TabletID = t.TabletID AND m.Tipo IN ('DEVOLUCION', 'ENTREGA')
            ORDER BY m.Fecha DESC LIMIT 1
        ) nov ON t.Estado = 'NOVEDAD'
        WHERE t.SedeID = $1 AND t.Activa
        ORDER BY t.Codigo
    `, [sedeId]);
    return rows;
}

async function crearTablet({ empresaId, sedeId, codigo, modelo, serial, usuarioId }) {
    try {
        const { rows } = await getPool().query(`
            INSERT INTO Tablet (EmpresaID, SedeID, Codigo, Modelo, Serial, CreadoPor)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING TabletID AS "id", Codigo AS "codigo"
        `, [empresaId, sedeId, codigo, modelo || null, serial || null, usuarioId || null]);
        return rows[0];
    } catch (error) {
        if (error.code === '23505') throw new ErrorNegocio(`Ya existe una tablet con el código ${codigo} en esta sede`);
        throw error;
    }
}

async function darDeBaja(tabletId) {
    const { rows } = await getPool().query(
        `UPDATE Tablet SET Activa = FALSE WHERE TabletID = $1 AND Estado <> 'EN_USO' RETURNING TabletID`,
        [tabletId]
    );
    if (!rows.length) throw new ErrorNegocio('No se puede dar de baja una tablet que está en uso. Recíbela primero.');
}

// ---------------------------------------------------------------------
// Cadena de custodia
// ---------------------------------------------------------------------

const SELECT_MOVIMIENTO = `
    SELECT
        m.MovimientoID AS "id", m.TabletID AS "tabletId", t.Codigo AS "tabletCodigo",
        m.Tipo AS "tipo", m.Responsable AS "responsable", m.Turno AS "turno",
        m.Checklist AS "checklist", m.Bateria AS "bateria", m.Nota AS "nota",
        m.ResponsableNovedad AS "responsableNovedad", m.RequiereRevision AS "requiereRevision",
        m.EntregaID AS "entregaId", ent.Fecha AS "entregaFecha",
        m.Fecha AS "fecha", u.NombreCompleto AS "registradoPor",
        COALESCE((SELECT json_agg(json_build_object('id', f.FotoID, 'tipo', f.Tipo) ORDER BY f.Tipo)
                  FROM TabletFoto f WHERE f.MovimientoID = m.MovimientoID), '[]') AS "fotos",
        COALESCE((SELECT json_agg(json_build_object('id', f.FotoID, 'tipo', f.Tipo) ORDER BY f.Tipo)
                  FROM TabletFoto f WHERE f.MovimientoID = m.EntregaID AND f.Tipo <> 'FIRMA'), '[]') AS "fotosEntrega"
    FROM TabletMovimiento m
    JOIN Tablet t ON t.TabletID = m.TabletID
    JOIN Usuario u ON u.UsuarioID = m.UsuarioID
    LEFT JOIN TabletMovimiento ent ON ent.MovimientoID = m.EntregaID
`;

async function movimientosTablet(tabletId, limite = 40) {
    const { rows } = await getPool().query(
        `${SELECT_MOVIMIENTO} WHERE m.TabletID = $1 ORDER BY m.Fecha DESC LIMIT $2`,
        [tabletId, limite]
    );
    return rows;
}

async function bitacora(sedeId, fecha) {
    const { rows } = await getPool().query(
        `${SELECT_MOVIMIENTO}
         WHERE m.SedeID = $1 AND (m.Fecha AT TIME ZONE '${ZONA}')::date = $2::date
         ORDER BY m.Fecha DESC`,
        [sedeId, fecha]
    );
    return rows;
}

async function novedades(sedeId, dias = 30) {
    const { rows } = await getPool().query(
        `${SELECT_MOVIMIENTO}
         WHERE m.SedeID = $1
           AND (m.ResponsableNovedad IS NOT NULL OR m.RequiereRevision)
           AND m.Fecha >= NOW() - ($2::int * INTERVAL '1 day')
         ORDER BY m.Fecha DESC`,
        [sedeId, dias]
    );
    return rows;
}

/** Nombres escritos en entregas recientes, para sugerirlos y evitar variantes del mismo mesero */
async function responsablesRecientes(sedeId) {
    const { rows } = await getPool().query(`
        SELECT Responsable AS "nombre", MAX(Fecha) AS "ultima"
        FROM TabletMovimiento
        WHERE SedeID = $1 AND Tipo = 'ENTREGA' AND Fecha >= NOW() - INTERVAL '90 days'
        GROUP BY Responsable
        ORDER BY MAX(Fecha) DESC
        LIMIT 60
    `, [sedeId]);
    return rows.map(r => r.nombre);
}

async function obtenerFoto(fotoId) {
    const { rows } = await getPool().query(
        `SELECT MimeType AS "mime", Datos AS "datos" FROM TabletFoto WHERE FotoID = $1`,
        [fotoId]
    );
    return rows[0] || null;
}

// ---------------------------------------------------------------------
// Entrega y devolución (en transacción, con la tablet bloqueada)
// ---------------------------------------------------------------------

/** Convierte "data:image/jpeg;base64,..." en { mime, buffer } validando tipo y tamaño */
function decodificarImagen(dataUrl, nombre) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (!m) throw new ErrorNegocio(`Falta la ${nombre} o no es una imagen válida`);
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 3 * 1024 * 1024) throw new ErrorNegocio(`La ${nombre} pesa más de 3 MB`);
    return { mime: m[1], buffer };
}

function validarChecklist(checklist) {
    if (!checklist || typeof checklist !== 'object') throw new ErrorNegocio('Falta el estado de la tablet');
    const limpio = {};
    for (const k of CHECKLIST) {
        if (typeof checklist[k] !== 'boolean') throw new ErrorNegocio('Responde todos los puntos del estado de la tablet');
        limpio[k] = checklist[k];
    }
    return limpio;
}

const fallas = ck => CHECKLIST.filter(k => ck && ck[k] === false);

async function bloquearTablet(client, tabletId) {
    const { rows } = await client.query(
        `SELECT TabletID AS "id", SedeID AS "sedeId", Codigo AS "codigo", Estado AS "estado"
         FROM Tablet WHERE TabletID = $1 AND Activa FOR UPDATE`,
        [tabletId]
    );
    if (!rows.length) throw new ErrorNegocio('La tablet no existe o fue dada de baja', 404);
    if (!(await moduloHabilitado(rows[0].sedeId, client))) {
        throw new ErrorNegocio('El control de tablets no está habilitado en esta sede', 403);
    }
    return rows[0];
}

async function guardarFotos(client, movimientoId, fotos) {
    for (const [tipo, img] of fotos) {
        await client.query(
            `INSERT INTO TabletFoto (MovimientoID, Tipo, MimeType, Datos) VALUES ($1, $2, $3, $4)`,
            [movimientoId, tipo, img.mime, img.buffer]
        );
    }
}

async function enTransaccion(fn) {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        const r = await fn(client);
        await client.query('COMMIT');
        return r;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Registrar entrega a un mesero.
 * Si al entregar se encuentra un daño, se anota como "para revisar": no se le
 * carga a quien la recibe, y se compara con la última devolución.
 */
async function registrarEntrega(tabletId, datos) {
    const responsable = (datos.responsable || '').trim().replace(/\s+/g, ' ');
    if (responsable.length < 3) throw new ErrorNegocio('Escribe el nombre completo del mesero que recibe');
    const checklist = validarChecklist(datos.checklist);
    const frente = decodificarImagen(datos.fotoFrente, 'foto de la pantalla');
    const respaldo = decodificarImagen(datos.fotoRespaldo, 'foto del respaldo');
    const firma = decodificarImagen(datos.firma, 'firma');
    const nota = (datos.nota || '').trim() || null;
    if (fallas(checklist).length && (!nota || nota.length < 5)) throw new ErrorNegocio('Describe la novedad encontrada');

    return enTransaccion(async client => {
        const tablet = await bloquearTablet(client, tabletId);
        if (tablet.estado !== 'DISPONIBLE') {
            throw new ErrorNegocio(`La ${tablet.codigo} no está disponible (estado: ${tablet.estado.replace('_', ' ').toLowerCase()})`, 409);
        }
        const requiereRevision = fallas(checklist).length > 0;

        const { rows } = await client.query(`
            INSERT INTO TabletMovimiento (TabletID, SedeID, Tipo, Responsable, Turno, Checklist, Bateria, Nota,
                                          RequiereRevision, UsuarioID)
            VALUES ($1, $2, 'ENTREGA', $3, $4, $5, $6, $7, $8, $9)
            RETURNING MovimientoID AS "id"
        `, [tablet.id, tablet.sedeId, responsable, datos.turno || null, checklist,
            Number.isInteger(datos.bateria) ? datos.bateria : null, nota, requiereRevision, datos.usuarioId]);
        const movId = rows[0].id;
        await guardarFotos(client, movId, [['FRENTE', frente], ['RESPALDO', respaldo], ['FIRMA', firma]]);
        await client.query(`UPDATE Tablet SET Estado = 'EN_USO' WHERE TabletID = $1`, [tablet.id]);
        return { id: movId, requiereRevision };
    });
}

/**
 * Registrar devolución.
 * Un punto que estaba bien al entregar y ahora está mal es un daño nuevo:
 * queda a nombre de quien la recibió en esa entrega.
 */
async function registrarDevolucion(tabletId, datos) {
    const checklist = validarChecklist(datos.checklist);
    const frente = decodificarImagen(datos.fotoFrente, 'foto de la pantalla');
    const respaldo = decodificarImagen(datos.fotoRespaldo, 'foto del respaldo');
    const firma = decodificarImagen(datos.firma, 'firma');
    const nota = (datos.nota || '').trim() || null;
    if (fallas(checklist).length && (!nota || nota.length < 5)) throw new ErrorNegocio('Describe la novedad encontrada');

    return enTransaccion(async client => {
        const tablet = await bloquearTablet(client, tabletId);
        if (tablet.estado !== 'EN_USO') throw new ErrorNegocio(`La ${tablet.codigo} no está entregada a nadie`, 409);

        const { rows: ent } = await client.query(`
            SELECT MovimientoID AS "id", Responsable AS "responsable", Checklist AS "checklist"
            FROM TabletMovimiento WHERE TabletID = $1 AND Tipo = 'ENTREGA'
            ORDER BY Fecha DESC LIMIT 1
        `, [tablet.id]);
        const entrega = ent[0];
        if (!entrega) throw new ErrorNegocio('No se encontró la entrega de esta tablet', 409);

        // Daño nuevo = estaba bien al entregar y ahora no
        const nuevas = fallas(checklist).filter(k => entrega.checklist?.[k] !== false);
        const responsableNovedad = nuevas.length ? entrega.responsable : null;

        const { rows } = await client.query(`
            INSERT INTO TabletMovimiento (TabletID, SedeID, Tipo, Responsable, Checklist, Bateria, Nota,
                                          ResponsableNovedad, EntregaID, UsuarioID)
            VALUES ($1, $2, 'DEVOLUCION', $3, $4, $5, $6, $7, $8, $9)
            RETURNING MovimientoID AS "id"
        `, [tablet.id, tablet.sedeId, entrega.responsable, checklist,
            Number.isInteger(datos.bateria) ? datos.bateria : null, nota, responsableNovedad, entrega.id, datos.usuarioId]);
        const movId = rows[0].id;
        await guardarFotos(client, movId, [['FRENTE', frente], ['RESPALDO', respaldo], ['FIRMA', firma]]);
        const estado = nuevas.length ? 'NOVEDAD' : 'DISPONIBLE';
        await client.query(`UPDATE Tablet SET Estado = $2 WHERE TabletID = $1`, [tablet.id, estado]);
        return { id: movId, estado, responsableNovedad, nuevas };
    });
}

/** Enviar a reparación o volver a dejarla disponible */
async function cambiarEstado(tabletId, estado, nota, usuarioId) {
    const permitidos = {
        REPARACION: ['NOVEDAD', 'DISPONIBLE'],
        DISPONIBLE: ['NOVEDAD', 'REPARACION'],
    };
    if (!permitidos[estado]) throw new ErrorNegocio('Estado no válido');
    return enTransaccion(async client => {
        const tablet = await bloquearTablet(client, tabletId);
        if (!permitidos[estado].includes(tablet.estado)) {
            throw new ErrorNegocio(`No se puede pasar de ${tablet.estado.toLowerCase()} a ${estado.toLowerCase()}`, 409);
        }
        await client.query(`
            INSERT INTO TabletMovimiento (TabletID, SedeID, Tipo, Nota, UsuarioID)
            VALUES ($1, $2, $3, $4, $5)
        `, [tablet.id, tablet.sedeId, estado, (nota || '').trim() || null, usuarioId]);
        await client.query(`UPDATE Tablet SET Estado = $2 WHERE TabletID = $1`, [tablet.id, estado]);
    });
}

async function sedeDeTablet(tabletId) {
    const { rows } = await getPool().query(`SELECT SedeID AS "sedeId" FROM Tablet WHERE TabletID = $1`, [tabletId]);
    return rows[0]?.sedeId || null;
}

module.exports = {
    ErrorNegocio,
    moduloHabilitado, sedesConModulo, setModulo,
    listarTablets, crearTablet, darDeBaja,
    movimientosTablet, bitacora, novedades, obtenerFoto, responsablesRecientes,
    registrarEntrega, registrarDevolucion, cambiarEstado, sedeDeTablet,
};
