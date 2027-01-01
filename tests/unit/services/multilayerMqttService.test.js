// A broker restart surfaces as an 'error' (e.g. ECONNRESET) on the mqtt client.
// The service must survive it: the client reconnects on its own.
const EventEmitter = require('events');

jest.mock('mqtt', () => ({ connect: jest.fn() }));

describe('MultilayerMqttService client errors', () => {
  let mqtt, service, fakeClient;

  beforeEach(() => {
    jest.resetModules();
    mqtt = require('mqtt');
    fakeClient = new EventEmitter();
    fakeClient.subscribe = jest.fn();
    fakeClient.publish = jest.fn();
    mqtt.connect.mockReturnValue(fakeClient);
    service = require('../../../src/services/multilayer.mqttService');
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  test('a client error with no service listener does not throw', async () => {
    await service.connect();
    const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(service.listenerCount('error')).toBe(0);
    expect(() => fakeClient.emit('error', err)).not.toThrow();
    expect(console.error).toHaveBeenCalledWith('MQTT error:', err);
  });

  test('a client error is still forwarded when someone listens', async () => {
    await service.connect();
    const onError = jest.fn();
    service.on('error', onError);
    const err = new Error('boom');
    fakeClient.emit('error', err);
    expect(onError).toHaveBeenCalledWith(err);
  });
});

describe('MultilayerMqttService TV commands', () => {
  let service, fakeClient, sendTvCommand, Layer;

  beforeEach(async () => {
    jest.resetModules();
    const mqtt = require('mqtt');
    fakeClient = new EventEmitter();
    fakeClient.subscribe = jest.fn();
    fakeClient.publish = jest.fn();
    mqtt.connect.mockReturnValue(fakeClient);
    service = require('../../../src/services/multilayer.mqttService');
    ({ sendTvCommand } = require('../../../src/services/tvCommandService'));
    Layer = require('../../../src/models/Layer');
    await service.connect();
    fakeClient.emit('connect');
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('publishes the command format the signs parse', async () => {
    await sendTvCommand({ _id: 'tv_lobby' }, 'show_image', { image_id: 'img1' });

    expect(fakeClient.publish).toHaveBeenCalledTimes(1);
    const [topic, message, options] = fakeClient.publish.mock.calls[0];
    expect(topic).toBe('signage/tv/lobby/command');
    expect(options).toEqual({ qos: 1 });
    const parsed = JSON.parse(message);
    expect(Object.keys(parsed).sort()).toEqual(['command', 'payload', 'timestamp']);
    expect(parsed.command).toBe('show_image');
    expect(parsed.payload).toEqual({ image_id: 'img1' });
    expect(new Date(parsed.timestamp).toISOString()).toBe(parsed.timestamp);
  });

  test('refresh_layers publishes sync_layers after the sync delay', async () => {
    jest.useFakeTimers();
    const findByTv = jest.spyOn(Layer, 'findByTv').mockResolvedValue([]);

    await sendTvCommand({ _id: 'tv_lobby' }, 'refresh_layers');
    await jest.advanceTimersByTimeAsync(1000);

    expect(findByTv).toHaveBeenCalledWith('tv_lobby');
    expect(fakeClient.publish).toHaveBeenCalledTimes(1);
    const [topic, message] = fakeClient.publish.mock.calls[0];
    expect(topic).toBe('signage/tv/lobby/command');
    const parsed = JSON.parse(message);
    expect(parsed.command).toBe('sync_layers');
    expect(Array.isArray(parsed.payload.layers)).toBe(true);
  });

  test('publishCommand is gone from the service and from src/', () => {
    const fs = require('fs');
    const path = require('path');
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
    const offenders = walk(path.join(__dirname, '../../../src'))
      .filter(file => fs.readFileSync(file, 'utf8').includes('publishCommand'));

    expect(service.publishCommand).toBeUndefined();
    expect(offenders).toEqual([]);
  });
});
