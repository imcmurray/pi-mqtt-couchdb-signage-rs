// Bulk and location commands must reach signs with the stripped ID and payload.
// tvCommandService is deliberately not mocked.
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
const {
  bulkSendCommand,
  bulkUpdateTVs,
  locationOperation
} = require('../../../src/controllers/bulkController');

const makeRes = () => {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};

let tvs;
const ids = ['tv_lobby', 'tv_hall'];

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
});

async function call(handler, body) {
  const res = makeRes();
  await handler({ body }, res);
  expect(res.json).toHaveBeenCalledTimes(1);
  // Compare what goes over the wire (undefined keys dropped)
  return { res, body: JSON.parse(JSON.stringify(res.json.mock.calls[0][0])) };
}

const bulk = (command, tv_ids = ids) => call(bulkSendCommand, { tv_ids, command });
const update = (updates, tv_ids = ids) =>
  call(bulkUpdateTVs, { tv_ids, operation: 'send_command', updates });
const location = (data, name = 'Lobby') =>
  call(locationOperation, { location: name, operation: 'send_command', data });

const paths = [
  ['bulkSendCommand', command => bulk(command)],
  ['bulkUpdateTVs', command => update({ command })],
  ['locationOperation', command => location({ command })]
];

describe('bulkSendCommand', () => {
  test('AC1: sends to stripped IDs with an empty payload and keeps the response shape', async () => {
    const { res, body } = await bulk('pause');

    expect(mqttService.sendCommand.mock.calls).toEqual([
      ['lobby', 'pause', {}],
      ['hall', 'pause', {}]
    ]);
    expect(res.status).not.toHaveBeenCalled();
    expect(body).toEqual({
      success: true,
      data: {
        success: [{ tv_id: 'tv_lobby', command: 'pause' }, { tv_id: 'tv_hall', command: 'pause' }],
        failed: []
      },
      summary: { command: 'pause', total: 2, succeeded: 2, failed: 0 }
    });
  });

  test('only a leading tv_ is removed and tv.tv_id is never used', async () => {
    tvs = [
      { _id: 'tv_a_tv_b', tv_id: 'wrong' },
      { _id: 'plain', tv_id: 'wrong' },
      { _id: 'x_tv_y', tv_id: 'wrong' }
    ];
    await bulk('play', ['tv_a_tv_b', 'plain', 'x_tv_y']);

    expect(mqttService.sendCommand.mock.calls.map(c => c[0])).toEqual(['a_tv_b', 'plain', 'x_tv_y']);
  });
});

describe('bulkUpdateTVs send_command', () => {
  test('AC2: passes updates.params as the payload', async () => {
    const params = { image_id: 'img1', hold: true };
    const { body } = await update({ command: 'show_image', params }, ['tv_lobby']);

    expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'show_image', params]]);
    expect(body).toEqual({
      success: true,
      data: { success: [{ tv_id: 'tv_lobby', message: 'Command sent' }], failed: [] },
      summary: { total: 1, succeeded: 1, failed: 0 }
    });
  });

  test.each([['missing', {}], ['null', { params: null }]])(
    'AC2: %s params become {}', async (_name, extra) => {
      await update({ command: 'play', ...extra }, ['tv_lobby']);
      expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'play', {}]]);
    });
});

describe('locationOperation send_command', () => {
  test('AC3: sends data.params to each TV in the location only', async () => {
    const params = { image_id: 'img1' };
    const { body } = await location({ command: 'show_image', params });

    expect(mqttService.sendCommand.mock.calls).toEqual([
      ['lobby', 'show_image', params],
      ['hall', 'show_image', params]
    ]);
    expect(body.success).toBe(true);
    expect(body.data.success).toEqual([{ command: 'show_image' }, { command: 'show_image' }]);
    expect(body.data.failed).toEqual([]);
    expect(body.summary).toEqual({ location: 'Lobby', total_tvs: 2, succeeded: 2, failed: 0 });
  });

  test.each([['missing', {}], ['null', { params: null }]])(
    'AC3: %s params become {}', async (_name, extra) => {
      await location({ command: 'play', ...extra }, 'Court');
      expect(mqttService.sendCommand.mock.calls).toEqual([['court', 'play', {}]]);
    });
});

describe.each(paths)('%s', (name, send) => {
  test('AC4: refresh_layers syncs layers with the full _id', async () => {
    const { body } = await send('refresh_layers');

    expect(mqttService.syncLayers.mock.calls).toEqual([['tv_lobby'], ['tv_hall']]);
    expect(mqttService.sendCommand).not.toHaveBeenCalled();
    expect(body.data.success).toHaveLength(2);
    expect(body.data.failed).toEqual([]);
    if (name === 'bulkSendCommand') {
      expect(body.summary.command).toBe('refresh_layers');
      expect(body.data.success[0].command).toBe('refresh_layers');
    }
    if (name === 'locationOperation') {
      expect(body.data.success[0].command).toBe('refresh_layers');
    }
  });

  test('AC6: a rejected send does not stop the next TV', async () => {
    mqttService.sendCommand.mockRejectedValueOnce(new Error('publish blew up'));
    const { body } = await send('play');

    expect(mqttService.sendCommand.mock.calls.map(c => c[0])).toEqual(['lobby', 'hall']);
    expect(body.data.failed).toHaveLength(1);
    expect(body.data.failed[0].error).toBe('publish blew up');
    if (name !== 'locationOperation') expect(body.data.failed[0].tv_id).toBe('tv_lobby');
    expect(body.data.success).toHaveLength(1);
    expect(body.summary).toMatchObject({ succeeded: 1, failed: 1 });
  });

  test.each(['play', 'refresh_layers'])('AC7: MQTT disconnected, %s is not sent', async command => {
    mqttService.isConnected.mockReturnValue(false);
    const { res, body } = await send(command);

    expect(mqttService.sendCommand).not.toHaveBeenCalled();
    expect(mqttService.syncLayers).not.toHaveBeenCalled();
    if (name === 'bulkSendCommand') {
      expect(res.status).toHaveBeenCalledWith(503);
      expect(body).toEqual({ success: false, error: 'MQTT service not connected' });
    } else {
      expect(res.status).not.toHaveBeenCalled();
      expect(body.success).toBe(true);
      expect(body.data.success).toEqual([]);
      expect(body.data.failed.map(f => f.error)).toEqual(['MQTT not connected', 'MQTT not connected']);
    }
  });
});

describe.each([
  ['bulkSendCommand', tvIds => bulk('play', tvIds)],
  ['bulkUpdateTVs', tvIds => update({ command: 'play' }, tvIds)]
])('%s unknown TV', (_name, send) => {
  test('AC5: is reported failed and the next TV is still sent', async () => {
    const { body } = await send(['tv_ghost', 'tv_lobby']);

    expect(body.data.failed).toEqual([{ tv_id: 'tv_ghost', error: 'TV not found' }]);
    expect(body.data.success.map(s => s.tv_id)).toEqual(['tv_lobby']);
    expect(mqttService.sendCommand.mock.calls).toEqual([['lobby', 'play', {}]]);
  });
});
