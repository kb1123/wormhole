/* Relay (TURN) settings.
 *
 * Devices on the same Wi-Fi connect directly and don't need this.
 * A phone on cellular data (or a strict office network) usually can't reach
 * a desktop directly, so traffic has to bounce through a relay.
 * Relayed traffic stays end-to-end encrypted; the relay can't read it.
 *
 * Fill in ONE of the options below. Note: anything here is public on GitHub,
 * so someone could borrow your relay quota. Free tiers make that low-stakes.
 */
window.WORMHOLE_CONFIG = {
  // Option A — Metered Open Relay (free, 20 GB/month). After signing up,
  // your app name is the part before ".metered.live" in your dashboard URL.
  meteredApp: '',      // e.g. 'kb1123'
  meteredApiKey: '',   // TURN credential API key from the dashboard

  // Option B — any TURN provider with a fixed username/password
  // (e.g. ExpressTURN, free 1 TB/month). Paste the servers it gives you:
  iceServers: [
    { urls: ['turn:free.expressturn.com:3478?transport=udp',
             'turn:free.expressturn.com:3478?transport=tcp'],
      username: '000000002113023893',
      credential: 'eqNMY+goXviica7G+XbKTZdDijk=' },
    // { urls: ['turn:relay1.expressturn.com:3478?transport=udp',
    //          'turn:relay1.expressturn.com:3478?transport=tcp',
    //          'turns:relay1.expressturn.com:443?transport=tcp'],
    //   username: '...', credential: '...' },
  ],
};
