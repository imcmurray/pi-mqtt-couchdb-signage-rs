// Scheduled send_command: ID/payload, per-TV failure isolation and the sent count.
jest.mock('node-cron', () => ({ validate: jest.fn(), schedule: jest.fn() }));
jest.mock('../../../src/models/tv.multilayer', () => ({ findById: jest.fn(), findAll: jest.fn() }));
jest.mock('../../../src/models/Layer', () => jest.fn());
jest.mock('../../../src/models/Preset', () => ({ findByPresetId: jest.fn() }));
jest.mock('../../../src/services/multilayer.mqttService', () => ({
  isConnected: jest.fn(),
  sendCommand: jest.fn(),
  syncLayers: jest.fn()
}));

const TV = require('../../../src/models/tv.multilayer');
const mqttService = require('../../../src/services/multilayer.mqttService');
const scheduler = require('../../../src/services/batchScheduler');

let tvs;

beforeEach(() => {
  tvs = [
    { _id: 'tv_lobby', location: 'Lobby' },
    { _id: 'tv_hall', location: 'Lobby' },
    { _id: 'tv_court', location: 'Court' }
  ];
  TV.findById.mockImplementation(async id => tvs.find(tv => tv._id === id) || null);
  TV.findAll.mockImplementation(async () => tvs);
  mqttService.isConnected.mockReturnValue(true);
  mqttService.sendCommand.mockResolvedValue();
  console.log.mockClear();
  console.error.mockClear();
});

const sentLines = () =>
  console.log.mock.calls.map(c => c[0]).filter(m => String(m).startsWith('Sent command'));

const allIds = ['tv_lobby', 'tv_hall', 'tv_court'];

test('AC8: sends the params as payload to the stripped ID', async () => {
  await scheduler.sendCommandToTVs(['tv_lobby'], 'show_image', { image_id: 'img1' });
  expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'show_image', { image_id: 'img1' }]]);
  expect(sentLines()).toEqual(['Sent command "show_image" to 1 TVs']);
});

test.each([['omitted', undefined], ['null', null]])('AC8: %s params become {}', async (_n, params) => {
  await scheduler.sendCommandToTVs(['tv_lobby'], 'play', params);
  expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'play', {}]]);
});

test('AC9: a location target reaches only that location', async () => {
  await scheduler.sendCommandToTVs('Lobby', 'play');
  expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'play', {}], ['hall', 'play', {}]]);
  expect(sentLines()).toEqual(['Sent command "play" to 2 TVs']);
});

test('AC10: executeScheduledAction passes params.params through', async () => {
  await scheduler.executeScheduledAction('send_command', {
    tv_ids: ['tv_lobby'], command: 'show_image', params: { image_id: 'img1' }
  });
  expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'show_image', { image_id: 'img1' }]]);
});

test('executeScheduledAction with a location and no params sends {}', async () => {
  await scheduler.executeScheduledAction('send_command', { location: 'Court', command: 'pause' });
  expect(mqttService.sendCommand.mock.calls).toEqual([['court', 'pause', {}]]);
});

test('AC11: refresh_layers syncs layers and counts as sent', async () => {
  await scheduler.sendCommandToTVs(['tv_lobby'], 'refresh_layers');
  expect(mqttService.syncLayers.mock.calls).toEqual([['tv_lobby']]);
  expect(mqttService.sendCommand).not.toHaveBeenCalled();
  expect(sentLines()).toEqual(['Sent command "refresh_layers" to 1 TVs']);
});

test('AC12: one rejected send does not stop the others', async () => {
  mqttService.sendCommand.mockRejectedValueOnce(new Error('boom'));
  await expect(scheduler.sendCommandToTVs(allIds, 'play')).resolves.toBeUndefined();

  expect(mqttService.sendCommand.mock.calls.map(c => c[0])).toEqual(['lobby', 'hall', 'court']);
  expect(console.error).toHaveBeenCalled();
  expect(console.error.mock.calls[0].map(String).join(' ')).toContain('tv_lobby');
  expect(sentLines()).toEqual(['Sent command "play" to 2 TVs']);
});

test('AC13: failed and empty lookups are logged and left out of the count', async () => {
  TV.findById.mockImplementation(async id => {
    if (id === 'tv_broken') throw new Error('db down');
    return tvs.find(tv => tv._id === id) || null;
  });
  await scheduler.sendCommandToTVs(['tv_broken', 'tv_ghost', 'tv_hall'], 'play');

  expect(mqttService.sendCommand.mock.calls).toEqual([['hall', 'play', {}]]);
  const errors = console.error.mock.calls.map(c => c.map(String).join(' '));
  expect(errors.some(e => e.includes('tv_broken'))).toBe(true);
  expect(errors.some(e => e.includes('tv_ghost'))).toBe(true);
  expect(sentLines()).toEqual(['Sent command "play" to 1 TVs']);
});

test.each(['play', 'refresh_layers'])('AC14: MQTT disconnected, %s is not sent', async command => {
  mqttService.isConnected.mockReturnValue(false);
  await expect(scheduler.sendCommandToTVs(['tv_lobby'], command)).resolves.toBeUndefined();

  expect(mqttService.sendCommand).not.toHaveBeenCalled();
  expect(mqttService.syncLayers).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalledWith('MQTT not connected, cannot send command');
  expect(sentLines()).toEqual([]);
});

test('no matching TVs logs 0 TVs', async () => {
  await scheduler.sendCommandToTVs('Nowhere', 'play');
  expect(mqttService.sendCommand).not.toHaveBeenCalled();
  expect(sentLines()).toEqual(['Sent command "play" to 0 TVs']);
});

test('a findAll failure is logged and the call resolves', async () => {
  TV.findAll.mockRejectedValue(new Error('db down'));
  await expect(scheduler.sendCommandToTVs('Lobby', 'play')).resolves.toBeUndefined();
  expect(console.error).toHaveBeenCalled();
  expect(mqttService.sendCommand).not.toHaveBeenCalled();
});
