import { ErpError } from '../services/erpErrors.js';

const ownerships = ['own', 'hired'] as const;
const vehicleTypes = ['auto', 'mini_lorry', 'lorry', 'truck', 'pickup', 'other'] as const;

export type ReceivingVehicle = {
  vehicleNumber?: string;
  driverName?: string;
  driverPhone?: string;
  ownership?: typeof ownerships[number];
  vehicleType?: typeof vehicleTypes[number];
};

const stringValue = (value: unknown, max: number) => {
  if (typeof value !== 'string' || value.trim().length > max) {
    throw new ErpError(400, 'INVALID_VEHICLE_DETAILS', 'Invalid vehicle details.');
  }
  return value.trim();
};

/** Allow only physical vehicle details, never costs, status or financial fields. */
export function parseReceivingVehicle(raw: unknown): ReceivingVehicle {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ErpError(400, 'INVALID_VEHICLE_DETAILS', 'Provide vehicle details.');
  }
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some(key => !['vehicleNumber', 'driverName', 'driverPhone', 'ownership', 'vehicleType'].includes(key))) {
    throw new ErpError(400, 'INVALID_VEHICLE_DETAILS', 'Only vehicle details may be added here.');
  }
  const vehicleNumber = stringValue(body.vehicleNumber, 40).toUpperCase();
  if (!vehicleNumber || !/^[A-Z0-9][A-Z0-9 -]*$/.test(vehicleNumber)) {
    throw new ErpError(400, 'VEHICLE_NUMBER_REQUIRED', 'Enter a valid vehicle registration number.');
  }
  const result: ReceivingVehicle = { vehicleNumber };
  if (body.driverName !== undefined) result.driverName = stringValue(body.driverName, 160);
  if (body.driverPhone !== undefined) result.driverPhone = stringValue(body.driverPhone, 30);
  if (body.ownership !== undefined) {
    if (!ownerships.includes(body.ownership as any)) throw new ErpError(400, 'INVALID_VEHICLE_DETAILS', 'Invalid vehicle ownership.');
    result.ownership = body.ownership as ReceivingVehicle['ownership'];
  }
  if (body.vehicleType !== undefined) {
    if (!vehicleTypes.includes(body.vehicleType as any)) throw new ErpError(400, 'INVALID_VEHICLE_DETAILS', 'Invalid vehicle type.');
    result.vehicleType = body.vehicleType as ReceivingVehicle['vehicleType'];
  }
  return result;
}

/** Re-evaluate inside the shipment transaction so a receiver cannot overwrite an
 * existing vehicle, including one supplied concurrently by another user. */
export function mergeMissingReceivingVehicle(current: ReceivingVehicle | undefined, incoming: ReceivingVehicle): ReceivingVehicle {
  if (current?.vehicleNumber?.trim()) {
    throw new ErpError(409, 'VEHICLE_ALREADY_RECORDED', 'Vehicle already recorded. Refresh; contact a logistics-authorized user to edit it.');
  }
  return {
    vehicleNumber: incoming.vehicleNumber,
    ownership: current?.ownership || incoming.ownership,
    vehicleType: current?.vehicleType || incoming.vehicleType,
    driverName: current?.driverName?.trim() || incoming.driverName,
    driverPhone: current?.driverPhone?.trim() || incoming.driverPhone,
  };
}
