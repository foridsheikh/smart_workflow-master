import express from 'express';
import * as payrollController from '../controllers/payrollController.js';
import { authenticate, requireAdmin } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/my', payrollController.getMyPayroll);
router.get('/payments', payrollController.listPayments);
router.get('/payments/:id', payrollController.getPaymentById);

router.get('/overview', requireAdmin, payrollController.getOverview);
router.put('/settings', requireAdmin, payrollController.updateSettings);
router.patch('/employees/:id', requireAdmin, payrollController.updateEmployeeConfig);
router.post('/payments', requireAdmin, payrollController.createPayment);
router.post('/run-auto', requireAdmin, payrollController.runAutoPayroll);
router.post('/payments/:id/resend-receipt', requireAdmin, payrollController.resendReceipt);

export default router;
