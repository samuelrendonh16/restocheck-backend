/**
 * RUTAS DE AUTENTICACIÓN
 * Prefijo: /api/auth
 */

const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { autenticar } = require('../middlewares/auth.middleware');

/**
 * GET /api/auth/users
 * Listar todos los usuarios activos
 */
router.get('/users', autenticar, authController.listUsers);

/**
 * GET /api/auth/users/:id
 * Obtener un usuario por ID
 */
router.get('/users/:id', autenticar, authController.getUserById);

/**
 * POST /api/auth/login-real
 * Login real con validación de contraseña
 * Body: { "nombreUsuario": "superadmin", "password": "Admin123!" }
 */
router.post('/login-real', authController.loginReal);

module.exports = router;