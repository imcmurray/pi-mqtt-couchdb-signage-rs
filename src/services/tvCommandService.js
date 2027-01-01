const mqttService = require('./multilayer.mqttService');

/**
 * Send a control command to one TV. Signs listen on their ID without the
 * "tv_" prefix. They don't know refresh_layers, so it runs the layer sync.
 * @param {{ _id: string }} tv      TV model instance
 * @param {string} command
 * @param {Object} [params]         sent as the message payload
 * @returns {Promise<void>}         rejects if the MQTT service throws
 */
async function sendTvCommand(tv, command, params) {
  if (command === 'refresh_layers') {
    mqttService.syncLayers(tv._id);
    return;
  }

  await mqttService.sendCommand(tv._id.replace(/^tv_/, ''), command, params || {});
}

module.exports = { sendTvCommand };
