const panelModel = require('../models/panel.model');
const { hoyColombia } = require('../utils/fecha');

/**
 * GET /api/panel/resumen/:sedeId?fecha=YYYY-MM-DD
 */
async function getResumen(req, res, next) {
    try {
        const { sedeId } = req.params;
        const { fecha } = req.query;

        const fechaConsulta = fecha || hoyColombia();

        console.log('📥 Panel resumen - sede:', sedeId, 'fecha:', fechaConsulta);

        const resumen = await panelModel.getResumenPanel(
            parseInt(sedeId),
            fechaConsulta
        );

        console.log('✅ Resumen obtenido');

        res.json({
            success: true,
            data: resumen
        });

    } catch (error) {
        console.log('❌ Error:', error.message);
        next(error);
    }
}

module.exports = {
    getResumen
};
