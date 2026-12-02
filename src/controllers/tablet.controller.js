/**
 * CONTROLADOR: Control de tablets
 */

const tabletModel = require('../models/tablet.model');
const { hoyColombia } = require('../utils/fecha-tablets');

/** Envuelve un handler: errores de negocio -> 4xx con mensaje; el resto al errorHandler */
const h = fn => async (req, res, next) => {
    try {
        await fn(req, res);
    } catch (error) {
        if (error instanceof tabletModel.ErrorNegocio) {
            return res.status(error.status).json({ success: false, error: { message: error.message } });
        }
        console.log('❌ Tablets:', error.message);
        next(error);
    }
};

const ok = (res, data) => res.json({ success: true, data });
const entero = v => Number.parseInt(v, 10);

function exigirUsuario(req) {
    const usuarioId = entero(req.body.usuarioId);
    if (!usuarioId) throw new tabletModel.ErrorNegocio('Falta el usuario que registra (inicia sesión de nuevo)');
    return usuarioId;
}

async function exigirModulo(sedeId) {
    if (!(await tabletModel.moduloHabilitado(sedeId))) {
        throw new tabletModel.ErrorNegocio('El control de tablets no está habilitado en esta sede', 403);
    }
}

// ---------- Módulo por sede ----------

const getModulo = h(async (req, res) => {
    ok(res, { habilitado: await tabletModel.moduloHabilitado(entero(req.params.sedeId)) });
});

const getSedesModulo = h(async (req, res) => {
    ok(res, await tabletModel.sedesConModulo(entero(req.params.empresaId)));
});

const putModulo = h(async (req, res) => {
    const usuarioId = exigirUsuario(req);
    const habilitado = req.body.habilitado === true;
    await tabletModel.setModulo(entero(req.params.sedeId), habilitado, usuarioId);
    console.log(`✅ Tablets ${habilitado ? 'habilitado' : 'deshabilitado'} en sede ${req.params.sedeId}`);
    ok(res, { habilitado });
});

// ---------- Inventario ----------

const getTablets = h(async (req, res) => {
    const sedeId = entero(req.params.sedeId);
    await exigirModulo(sedeId);
    ok(res, await tabletModel.listarTablets(sedeId));
});

const postTablet = h(async (req, res) => {
    const usuarioId = exigirUsuario(req);
    const sedeId = entero(req.body.sedeId);
    const empresaId = entero(req.body.empresaId);
    const codigo = (req.body.codigo || '').trim().toUpperCase();
    if (!sedeId || !empresaId || !codigo) {
        return res.status(400).json({ success: false, error: { message: 'Sede y código de la tablet son obligatorios' } });
    }
    await exigirModulo(sedeId);
    const tablet = await tabletModel.crearTablet({
        empresaId, sedeId, codigo,
        modelo: (req.body.modelo || '').trim(), serial: (req.body.serial || '').trim(), usuarioId
    });
    console.log('✅ Tablet creada:', tablet.codigo);
    ok(res, tablet);
});

const deleteTablet = h(async (req, res) => {
    await tabletModel.darDeBaja(entero(req.params.tabletId));
    ok(res, { baja: true });
});

// ---------- Movimientos ----------

const getMovimientos = h(async (req, res) => {
    ok(res, await tabletModel.movimientosTablet(entero(req.params.tabletId), Math.min(entero(req.query.limite) || 40, 200)));
});

const postEntrega = h(async (req, res) => {
    const usuarioId = exigirUsuario(req);
    const r = await tabletModel.registrarEntrega(entero(req.params.tabletId), { ...req.body, usuarioId });
    console.log(`✅ Tablet ${req.params.tabletId} entregada a ${req.body.responsable}`);
    ok(res, r);
});

const postDevolucion = h(async (req, res) => {
    const usuarioId = exigirUsuario(req);
    const r = await tabletModel.registrarDevolucion(entero(req.params.tabletId), { ...req.body, usuarioId });
    console.log(`✅ Tablet ${req.params.tabletId} devuelta (${r.estado})`);
    ok(res, r);
});

const postEstado = h(async (req, res) => {
    const usuarioId = exigirUsuario(req);
    await tabletModel.cambiarEstado(entero(req.params.tabletId), req.body.estado, req.body.nota, usuarioId);
    ok(res, { estado: req.body.estado });
});

// ---------- Consultas ----------

const getBitacora = h(async (req, res) => {
    const sedeId = entero(req.params.sedeId);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(req.query.fecha || '') ? req.query.fecha : hoyColombia();
    ok(res, await tabletModel.bitacora(sedeId, fecha));
});

const getNovedades = h(async (req, res) => {
    const dias = Math.min(Math.max(entero(req.query.dias) || 30, 1), 365);
    ok(res, await tabletModel.novedades(entero(req.params.sedeId), dias));
});

const getResponsables = h(async (req, res) => {
    ok(res, await tabletModel.responsablesRecientes(entero(req.params.sedeId)));
});

const getFoto = h(async (req, res) => {
    const foto = await tabletModel.obtenerFoto(entero(req.params.fotoId));
    if (!foto) return res.status(404).json({ success: false, error: { message: 'Foto no encontrada' } });
    res.set('Content-Type', foto.mime);
    res.set('Cache-Control', 'private, max-age=31536000, immutable'); // una foto nunca cambia
    res.send(foto.datos);
});

module.exports = {
    getModulo, getSedesModulo, putModulo,
    getTablets, postTablet, deleteTablet,
    getMovimientos, postEntrega, postDevolucion, postEstado,
    getBitacora, getNovedades, getResponsables, getFoto,
};
