const express = require('express');
const router = express.Router();
const c = require('../controllers/tablet.controller');
const { requierePermiso } = require('../middlewares/permisos.middleware');

// Módulo por sede (rutas fijas antes de las que llevan :params)
router.get('/modulo/sedes/:empresaId', c.getSedesModulo);
router.get('/modulo/:sedeId', c.getModulo);
router.put('/modulo/:sedeId', requierePermiso('GESTIONAR_SEDES'), c.putModulo);

// Consultas
router.get('/fotos/:fotoId', c.getFoto);
router.get('/sede/:sedeId', c.getTablets);
router.get('/bitacora/:sedeId', c.getBitacora);
router.get('/novedades/:sedeId', c.getNovedades);
router.get('/responsables/:sedeId', c.getResponsables);

// Inventario
router.post('/', c.postTablet);
router.delete('/:tabletId', c.deleteTablet);

// Cadena de custodia
router.get('/:tabletId/movimientos', c.getMovimientos);
router.post('/:tabletId/entrega', c.postEntrega);
router.post('/:tabletId/devolucion', c.postDevolucion);
router.post('/:tabletId/estado', c.postEstado);

module.exports = router;
