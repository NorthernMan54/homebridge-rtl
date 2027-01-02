'use strict';

const mockStoreBME = jest.fn();
const mockLoggerCtor = jest.fn();

jest.mock('mcuiot-logger', () => ({
  logger: function (id) {
    mockLoggerCtor(id);
    this.id = id;
    this.storeBME = (...args) => mockStoreBME(id, ...args);
  }
}));

jest.mock('child_process', () => ({
  spawn: () => {
    const { EventEmitter } = require('events');
    const proc = new EventEmitter();
    proc.stdout = new (require('stream').PassThrough)();
    return proc;
  }
}));

jest.mock('fakegato-history', () => () => function () {
  this.addEntry = jest.fn();
  this.getInitialTime = () => 0;
});

function Chain() {
  const self = { setCharacteristic: () => self, getCharacteristic: () => self, setProps: () => self };
  return self;
}

function loadPlatform(config) {
  let Platform;
  const characteristic = { CurrentTemperature: 'T', CurrentRelativeHumidity: 'H', StatusLowBattery: 'B' };
  function Char() {}
  Object.assign(Char, characteristic);
  require('../src/sensor.js')({
    hap: { Service: {}, Characteristic: Char, Formats: {}, Units: {}, Perms: {} },
    registerPlatform: (a, b, p) => { Platform = p; }
  });
  const log = Object.assign(jest.fn(), { error: jest.fn() });
  const platform = new Platform(log, config, {});
  let accessories;
  platform.accessories((a) => { accessories = a; });
  return accessories;
}

const devices = [{ id: '1', name: 'Fridge', type: 'temperature' }];

beforeEach(() => {
  jest.resetModules();
  mockStoreBME.mockClear();
  mockLoggerCtor.mockClear();
  jest.spyOn(global, 'setTimeout').mockImplementation(() => 0);
});
afterEach(() => jest.restoreAllMocks());

function update(accessory) {
  accessory.loggingService = { addEntry: jest.fn() };
  accessory.sensorService = Chain();
  accessory.updateStatus({ temperature_C: 4.2 });
}

test('platform-level spreadsheetId reaches the accessory and readings are logged', () => {
  const [acc] = loadPlatform({ spreadsheetId: 'sheet-1', devices });
  expect(acc.spreadsheetId).toBe('sheet-1');
  update(acc);
  expect(mockStoreBME).toHaveBeenCalledWith('sheet-1', 'Fridge', 0, 4.2, undefined);
});

test('per-device spreadsheetId overrides the platform one', () => {
  const [acc] = loadPlatform({
    spreadsheetId: 'sheet-1',
    devices: [{ ...devices[0], spreadsheetId: 'sheet-2' }]
  });
  expect(acc.spreadsheetId).toBe('sheet-2');
  update(acc);
  expect(mockStoreBME).toHaveBeenCalledWith('sheet-2', 'Fridge', 0, 4.2, undefined);
});

test('no spreadsheetId means no logging', () => {
  const [acc] = loadPlatform({ devices });
  expect(acc.spreadsheetId).toBeUndefined();
  update(acc);
  expect(mockStoreBME).not.toHaveBeenCalled();
});

test('accessories logging to the same spreadsheet share one logger', () => {
  const accessories = loadPlatform({
    spreadsheetId: 'sheet-1',
    devices: [devices[0], { id: '2', name: 'Freezer', type: 'temperature' }, { id: '3', name: 'Shed', type: 'temperature', spreadsheetId: 'sheet-2' }]
  });
  expect(mockLoggerCtor.mock.calls).toEqual([['sheet-1'], ['sheet-2']]);
  expect(accessories[0].logger).toBe(accessories[1].logger);
  expect(accessories[2].logger).not.toBe(accessories[0].logger);
});

// Uses the real HAP library that Homebridge 2 ships with
test.each(['motion', 'contact'])('a %s sensor starts with a Last Activation characteristic', async (type) => {
  const hap = await import('@homebridge/hap-nodejs');
  let Platform;
  require('../src/sensor.js')({ hap, registerPlatform: (a, b, p) => { Platform = p; } });
  const log = Object.assign(jest.fn(), { error: jest.fn() });
  let accessories;
  new Platform(log, { devices: [{ id: '1', name: 'Door', type }] }).accessories((a) => { accessories = a; });
  accessories[0].getServices();
  const last = accessories[0].sensorService.characteristics.find((c) => c.UUID === 'E863F11A-079E-48FF-8F27-9C2605A29F52');
  expect(last.props).toMatchObject({ format: 'uint32', unit: 'seconds', perms: ['pr', 'ev'] });
  expect(last.value).toBe(0);
  expect(log.error).not.toHaveBeenCalled();
});

test.each([
  ['contact', 'ContactSensorState', { opened: 1 }, 1, { opened: 0 }, 0, 1],
  ['motion', 'MotionDetected', { motion: 1 }, true, { motion: 0 }, false, 0]
])('a %s sensor keeps its state when a message does not include it', async (type, name, active, activeValue, idle, idleValue, lowBattery) => {
  const hap = await import('@homebridge/hap-nodejs');
  let Platform;
  require('../src/sensor.js')({ hap, registerPlatform: (a, b, p) => { Platform = p; } });
  const log = Object.assign(jest.fn(), { error: jest.fn() });
  let accessories;
  new Platform(log, { devices: [{ id: '1', name: 'Door', type }] }).accessories((a) => { accessories = a; });
  const sensor = accessories[0];
  sensor.getServices();
  const value = () => sensor.sensorService.getCharacteristic(hap.Characteristic[name]).value;

  sensor.updateStatus(active);
  expect(value()).toBe(activeValue);
  sensor.updateStatus({ battery_ok: 0 });
  expect(value()).toBe(activeValue);
  // Only contact sensors report their battery
  expect(sensor.sensorService.getCharacteristic(hap.Characteristic.StatusLowBattery).value).toBe(lowBattery);
  sensor.updateStatus(idle);
  expect(value()).toBe(idleValue);
  expect(log.error).not.toHaveBeenCalled();
});
