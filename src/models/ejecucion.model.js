/**
 * EJECUCION MODEL - PostgreSQL
 */

const { getPool } = require('../config/database');
const { hoyColombia } = require('../utils/fecha');

/**
 * Iniciar una nueva ejecución
 */
async function iniciarEjecucion(plantillaId, sedeId, usuarioId) {
    // Cada query es un viaje de red a la BD: se agrupa todo en 4 queries dentro de
    // una transacción (antes eran 5 + 1 INSERT por item, ~50 viajes en una plantilla de 45 items).
    const client = await getPool().connect();
    let plantilla, items, ejecucionId;
    let yaExistia = false;

    try {
        await client.query('BEGIN');

        // 0. Evitar duplicados (doble toque, dos pestañas, reintentos de red):
        //    el lock serializa los inicios de la misma plantilla+sede, y si ya hay
        //    una ejecución hoy se devuelve esa en vez de crear otra.
        await client.query('SELECT pg_advisory_xact_lock($1, $2)', [plantillaId, sedeId]);
        const existente = await client.query(`
            SELECT 1 FROM Ejecucion
            WHERE PlantillaID = $1 AND SedeID = $2 AND FechaEjecucion = CURRENT_DATE
            LIMIT 1
        `, [plantillaId, sedeId]);
        if (existente.rows.length > 0) {
            yaExistia = true;
        }

        // 1. Datos de plantilla, sede y usuario en una sola consulta
        const datosResult = await client.query(`
            SELECT
                p.Nombre AS "Nombre", p.Version AS "Version",
                cp.Nombre AS "CategoriaNombre",
                (SELECT Nombre FROM Sede WHERE SedeID = $2) AS "NombreSede",
                (SELECT NombreCompleto FROM Usuario WHERE UsuarioID = $3) AS "NombreUsuario"
            FROM Plantilla p
            INNER JOIN CategoriaPlantilla cp ON p.CategoriaID = cp.CategoriaID
            WHERE p.PlantillaID = $1 AND p.Activa = TRUE
        `, [plantillaId, sedeId, usuarioId]);

        if (datosResult.rows.length === 0) {
            throw new Error('Plantilla no encontrada');
        }

        plantilla = datosResult.rows[0];

        if (yaExistia) {
            await client.query('COMMIT');
        } else {

            // 2. Items de la plantilla
            const itemsResult = await client.query(`
                SELECT ItemID AS "ItemID", Titulo AS "Titulo", Orden AS "Orden",
                       EsCritico AS "EsCritico", TipoRespuesta AS "TipoRespuesta", Descripcion AS "Descripcion"
                FROM PlantillaItem
                WHERE PlantillaID = $1 AND Activo = TRUE
                ORDER BY Orden
            `, [plantillaId]);

            items = itemsResult.rows;

            // 3. Crear la ejecución
            const insertResult = await client.query(`
                INSERT INTO Ejecucion (
                    PlantillaID, SedeID, UsuarioID, FechaEjecucion, HoraInicio,
                    Estado, ItemsTotal, ItemsCompletados, ItemsCumplidos, ItemsNoCumplidos,
                    NombrePlantilla, VersionPlantilla, NombreSede, NombreUsuario
                )
                VALUES (
                    $1, $2, $3, CURRENT_DATE, CURRENT_TIME,
                    'EN_PROGRESO', $4, 0, 0, 0,
                    $5, $6, $7, $8
                )
                RETURNING EjecucionID AS "EjecucionID"
            `, [plantillaId, sedeId, usuarioId, items.length, plantilla.Nombre, plantilla.Version,
                plantilla.NombreSede || 'Sin sede', plantilla.NombreUsuario || 'Sin usuario']);

            ejecucionId = insertResult.rows[0].EjecucionID;

            // 4. Crear todos los detalles (un registro por item) en un solo INSERT
            await client.query(`
                INSERT INTO EjecucionDetalle (EjecucionID, ItemID, TituloItem, OrdenItem, EsCritico)
                SELECT $1, ItemID, Titulo, Orden, EsCritico
                FROM PlantillaItem
                WHERE PlantillaID = $2 AND Activo = TRUE
            `, [ejecucionId, plantillaId]);

            await client.query('COMMIT');
        }
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }

    if (yaExistia) {
        // Se devuelve la de hoy (con sus respuestas) en lugar de duplicar
        const ejecucion = await buscarEjecucion(plantillaId, sedeId, hoyColombia());
        ejecucion.categoriaNombre = plantilla.CategoriaNombre;
        ejecucion.yaExistia = true;
        return ejecucion;
    }

    // 7. Retornar la ejecución con sus items
    return {
        id: ejecucionId,
        plantillaId: plantillaId,
        nombrePlantilla: plantilla.Nombre,
        categoriaNombre: plantilla.CategoriaNombre,
        estado: 'EN_PROGRESO',
        itemsTotal: items.length,
        items: items.map(item => ({
            id: item.ItemID,
            titulo: item.Titulo,
            descripcion: item.Descripcion,
            orden: item.Orden,
            tipoRespuesta: item.TipoRespuesta,
            esCritico: item.EsCritico,
            completado: null,
            resultado: null
        }))
    };
}

/**
 * Guardar respuesta de un item
 */
async function guardarRespuestaItem(ejecucionId, itemId, completado, observacion = null) {
    const pool = getPool();

    // 1. Actualizar el detalle
    await pool.query(`
        UPDATE EjecucionDetalle
        SET Completado = $3,
            Resultado = $4,
            Observacion = $5,
            FechaRespuesta = NOW()
        WHERE EjecucionID = $1 AND ItemID = $2
    `, [ejecucionId, itemId, completado, completado ? 'CUMPLE' : 'NO_CUMPLE', observacion]);

    // 2. Actualizar contadores en la ejecución
    await pool.query(`
        UPDATE Ejecucion
        SET ItemsCompletados = (
                SELECT COUNT(*) FROM EjecucionDetalle
                WHERE EjecucionID = $1 AND Completado IS NOT NULL
            ),
            ItemsCumplidos = (
                SELECT COUNT(*) FROM EjecucionDetalle
                WHERE EjecucionID = $1 AND Completado = TRUE
            ),
            ItemsNoCumplidos = (
                SELECT COUNT(*) FROM EjecucionDetalle
                WHERE EjecucionID = $1 AND Completado = FALSE
            )
        WHERE EjecucionID = $1
    `, [ejecucionId]);

    return { success: true };
}

/**
 * Finalizar una ejecución
 */
async function finalizarEjecucion(ejecucionId) {
    const pool = getPool();

    // 1. Calcular estadísticas
    const statsResult = await pool.query(`
        SELECT
            COUNT(*) AS "total",
            SUM(CASE WHEN Completado = TRUE THEN 1 ELSE 0 END) AS "cumplidos",
            SUM(CASE WHEN Completado = FALSE THEN 1 ELSE 0 END) AS "noCumplidos"
        FROM EjecucionDetalle
        WHERE EjecucionID = $1
    `, [ejecucionId]);

    const stats = statsResult.rows[0];
    const total = parseInt(stats.total);
    const cumplidos = parseInt(stats.cumplidos) || 0;
    const noCumplidos = parseInt(stats.noCumplidos) || 0;
    const porcentaje = total > 0 ? Math.round((cumplidos / total) * 100) : 0;

    // 2. Actualizar la ejecución
    await pool.query(`
        UPDATE Ejecucion
        SET Estado = 'COMPLETADA',
            HoraFin = CURRENT_TIME,
            FechaFinalizacion = NOW(),
            ItemsCompletados = $2,
            ItemsCumplidos = $3,
            ItemsNoCumplidos = $4,
            PorcentajeCumplimiento = $5
        WHERE EjecucionID = $1
    `, [ejecucionId, cumplidos + noCumplidos, cumplidos, noCumplidos, porcentaje]);

    return {
        id: ejecucionId,
        estado: 'COMPLETADA',
        itemsCumplidos: cumplidos,
        itemsNoCumplidos: noCumplidos,
        porcentaje: porcentaje
    };
}

/**
 * Obtener estado de ejecuciones por categoría para una sede y fecha
 */
async function getEstadoPorCategoria(sedeId, fecha, tipoCodigo) {
    const pool = getPool();

    const result = await pool.query(`
        SELECT
            cp.CategoriaID AS "categoriaId",
            COUNT(DISTINCT p.PlantillaID) AS "totalPlantillas",
            COUNT(DISTINCT CASE WHEN e.Estado = 'COMPLETADA' THEN e.PlantillaID END) AS "completadas"
        FROM CategoriaPlantilla cp
        INNER JOIN TipoPlantilla tp ON cp.TipoPlantillaID = tp.TipoPlantillaID
        LEFT JOIN Plantilla p ON cp.CategoriaID = p.CategoriaID AND p.Activa = TRUE
        LEFT JOIN Ejecucion e ON p.PlantillaID = e.PlantillaID
            AND e.SedeID = $1
            AND e.FechaEjecucion = $2
        WHERE tp.Codigo = $3 AND cp.Activo = TRUE
        GROUP BY cp.CategoriaID
    `, [sedeId, fecha, tipoCodigo]);

    return result.rows;
}

/**
 * Buscar ejecución existente para una fecha específica
 */
async function buscarEjecucion(plantillaId, sedeId, fecha = null) {
    const pool = getPool();

    // Si no se pasa fecha, usar hoy
    const fechaBusqueda = fecha || hoyColombia();

    const result = await pool.query(`
        SELECT
            e.EjecucionID AS "id",
            e.PlantillaID AS "plantillaId",
            e.NombrePlantilla AS "nombrePlantilla",
            e.Estado AS "estado",
            e.ItemsTotal AS "itemsTotal",
            e.ItemsCompletados AS "itemsCompletados",
            e.ItemsCumplidos AS "itemsCumplidos",
            e.ItemsNoCumplidos AS "itemsNoCumplidos",
            e.PorcentajeCumplimiento AS "porcentaje",
            TO_CHAR(e.HoraInicio, 'HH24:MI') AS "horaInicio",
            TO_CHAR(e.HoraFin, 'HH24:MI') AS "horaFin",
            TO_CHAR(e.FechaEjecucion, 'YYYY-MM-DD') AS "fecha"
        FROM Ejecucion e
        WHERE e.PlantillaID = $1
            AND e.SedeID = $2
            AND e.FechaEjecucion = $3
        ORDER BY e.EjecucionID DESC
    `, [plantillaId, sedeId, fechaBusqueda]);

    if (result.rows.length === 0) {
        return null;
    }

    const ejecucion = result.rows[0];

    // Cargar los items
    const itemsResult = await pool.query(`
        SELECT
            ed.ItemID AS "id",
            ed.TituloItem AS "titulo",
            pi.Descripcion AS "descripcion",
            ed.OrdenItem AS "orden",
            pi.TipoRespuesta AS "tipoRespuesta",
            ed.EsCritico AS "esCritico",
            ed.Completado AS "completado",
            ed.Resultado AS "resultado",
            ed.Observacion AS "observacion"
        FROM EjecucionDetalle ed
        INNER JOIN PlantillaItem pi ON ed.ItemID = pi.ItemID
        WHERE ed.EjecucionID = $1
        ORDER BY ed.OrdenItem
    `, [ejecucion.id]);

    ejecucion.items = itemsResult.rows;

    return ejecucion;
}

/**
 * Obtener estado de plantillas de una categoría para sede y fecha
 */
async function getEstadoPlantillas(categoriaId, sedeId, fecha) {
    const pool = getPool();

    const result = await pool.query(`
        SELECT
            p.PlantillaID AS "plantillaId",
            e.Estado AS "estado",
            e.PorcentajeCumplimiento AS "porcentaje"
        FROM Plantilla p
        LEFT JOIN Ejecucion e ON p.PlantillaID = e.PlantillaID
            AND e.SedeID = $2
            AND e.FechaEjecucion = $3
        WHERE p.CategoriaID = $1 AND p.Activa = TRUE
    `, [categoriaId, sedeId, fecha]);

    return result.rows;
}

module.exports = {
    iniciarEjecucion,
    guardarRespuestaItem,
    finalizarEjecucion,
    getEstadoPorCategoria,
    buscarEjecucion,
    getEstadoPlantillas
};
