import { asyncHandler } from '../utils/asyncHandler.js';
import { parseId } from '../utils/errors.js';
import * as payrollService from '../services/payrollService.js';
import * as payrollRepository from '../repositories/payrollRepository.js';
import {
  createPaymentSchema,
  employeePayrollSchema,
  paymentListQuerySchema,
  payrollSettingsSchema
} from '../validators/schemas.js';

export const getOverview = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await payrollService.getAdminOverview() });
});

export const getMyPayroll = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await payrollService.getMyPayroll(req.user) });
});

export const updateSettings = asyncHandler(async (req, res) => {
  const data = payrollSettingsSchema.parse(req.body);
  const settings = await payrollService.updateSettings(data, req.user);
  res.status(200).json({ success: true, message: 'Payroll schedule & settings updated', data: settings });
});

export const updateEmployeeConfig = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'employee id');
  const data = employeePayrollSchema.parse(req.body);
  const updated = await payrollService.updateEmployeeConfig(id, data);
  res.status(200).json({ success: true, message: 'Employee salary configuration saved', data: updated });
});

export const listPayments = asyncHandler(async (req, res) => {
  const filters = paymentListQuerySchema.parse(req.query);
  if (!req.user.isAdmin) filters.employeeId = req.user.employeeId ?? -1;
  res.status(200).json({ success: true, data: await payrollRepository.listPayments(filters) });
});

export const getPaymentById = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'payment id');
  res.status(200).json({ success: true, data: await payrollService.getReceiptForUser(id, req.user) });
});

export const createPayment = asyncHandler(async (req, res) => {
  const data = createPaymentSchema.parse(req.body);
  const payment = await payrollService.createManualPayment(data, req.user);
  res.status(201).json({
    success: true,
    message: `Payment ${payment.receipt_number} recorded for ${payment.employee_name}`,
    data: payment
  });
});

export const runAutoPayroll = asyncHandler(async (req, res) => {
  const result = await payrollService.processDueAutoPayments({ triggeredBy: req.user.id, ignoreGlobalToggle: false });
  if (result.skippedReason === 'GLOBAL_AUTO_PAY_DISABLED') {
    return res.status(200).json({
      success: true,
      message: 'Global auto-payroll is currently turned off. Enable it in Schedule & Settings to run automatically.',
      data: result
    });
  }
  const count = result.processed.length;
  res.status(200).json({
    success: true,
    message: count > 0 ? `Processed ${count} due salary payment(s) and queued e-mail receipts.` : 'No due auto-payments remaining for this month.',
    data: result
  });
});

export const resendReceipt = asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'payment id');
  const payment = await payrollService.resendReceiptEmail(id);
  res.status(200).json({ success: true, message: `Receipt e-mail queued for ${payment.employee_email}`, data: payment });
});
