import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeMissingReceivingVehicle, parseReceivingVehicle } from '../utils/poReceivingVehicle.js';

test('receiving staff may submit a normalized missing vehicle registration and optional driver details', () => {
  assert.deepEqual(parseReceivingVehicle({ vehicleNumber: ' ap26 ab 1234 ', driverName: ' Kiran ', driverPhone: ' 9876543210 ', ownership: 'hired', vehicleType: 'lorry' }),
    { vehicleNumber: 'AP26 AB 1234', driverName: 'Kiran', driverPhone: '9876543210', ownership: 'hired', vehicleType: 'lorry' });
  assert.deepEqual(parseReceivingVehicle({ vehicleNumber: 'AP26AB1234' }), { vehicleNumber: 'AP26AB1234' });
});

test('receiving-only payload rejects missing, invalid and overlong vehicle numbers or categories', () => {
  for (const payload of [null, [], {}, { vehicleNumber: ' ' }, { vehicleNumber: '<script>' }, { vehicleNumber: 'A'.repeat(41) }, { vehicleNumber: 'AP26AB1234', vehicleType: 'invalid' }, { vehicleNumber: 'AP26AB1234', ownership: 'invalid' }]) {
    assert.throws(() => parseReceivingVehicle(payload), { statusCode: 400 });
  }
});

test('receiving-only payload rejects cost, stage, shipment and financial updates', () => {
  for (const key of ['reportedCostsPaise', 'staffCostAmounts', 'logisticsStatus', 'shipmentId', 'tenantId', 'actedBy', 'paymentStatus', 'unloadedAt']) {
    assert.throws(() => parseReceivingVehicle({ vehicleNumber: 'AP26AB1234', [key]: 'not permitted' }), { statusCode: 400 });
  }
});

test('existing vehicle cannot be overwritten even with the same registration', () => {
  const incoming = parseReceivingVehicle({ vehicleNumber: 'AP26AB1234' });
  for (const number of ['AP26AB1234', 'AP39AB1111']) {
    assert.throws(() => mergeMissingReceivingVehicle({ vehicleNumber: number }, incoming), { statusCode: 409, code: 'VEHICLE_ALREADY_RECORDED' });
  }
});

test('adding a missing registration preserves prior driver and ownership details', () => {
  const incoming = parseReceivingVehicle({ vehicleNumber: 'AP26AB1234', ownership: 'hired', driverName: 'New', driverPhone: '9876543210', vehicleType: 'lorry' });
  assert.deepEqual(mergeMissingReceivingVehicle({ vehicleNumber: ' ', ownership: 'own', driverName: 'Original', vehicleType: 'truck' }, incoming), {
    vehicleNumber: 'AP26AB1234', ownership: 'own', vehicleType: 'truck', driverName: 'Original', driverPhone: '9876543210',
  });
  assert.deepEqual(mergeMissingReceivingVehicle(undefined, incoming), incoming);
});
