# Wormhole

Open the site on your desktop, scan the QR code with your phone, and the two devices are linked. Either side can send links, text, and files to the other. Close the wormhole (or either tab) and it's gone.

**Live:** https://kb1123.github.io/wormhole/

## How it works

- **Pairing.** The desktop generates a random 128-bit ID and shows it in a QR code (`…/wormhole/#wh…`). The phone opens that link and connects.
- **Transfer is peer to peer.** Content goes over a WebRTC data channel straight between the two browsers, encrypted with DTLS. Nothing is uploaded anywhere.
- **Signaling.** The two browsers find each other through the free [PeerJS](https://peerjs.com) broker. It only sees the connection setup, never what you send. Once the devices connect, both drop off the broker, so the link can't be reused.
- **Nothing is kept.** Messages and files live only in page memory. Closing the wormhole revokes every file URL and clears the feed. No cookies, no storage, no server.

## Using it

- **Links** get an *Open* button on the other side, so one tap launches them.
- **Text** gets a *Copy* button.
- **Files:** use the *File* button, or on desktop drag files onto the page or paste them. Images show a preview, and every file gets *Save*.
- Keep both screens open while sending. Phones drop the connection when the browser goes to the background. (The page asks the phone to keep its screen awake.)

## Hosting

It's a plain static site: `index.html`, `style.css`, `app.js`. GitHub Pages serves it from the `main` branch root. The two libraries ([PeerJS](https://github.com/peers/peerjs) and [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)) load from jsDelivr.

To re-theme it, edit the variables at the top of `style.css`.

## Relay setup (for phones on cellular data)

On the same Wi-Fi, devices connect directly. When the phone is on 5G/LTE, the carrier's network usually blocks a direct connection, so traffic has to go through a relay (TURN server). The relay only forwards encrypted bytes and can't read them.

Pick one free option and fill it into `config.js`:

- **Metered Open Relay** (20 GB/month free): sign up at https://www.metered.ca/tools/openrelay/, then put your app name and TURN API key in `meteredApp` / `meteredApiKey`.
- **ExpressTURN** (1 TB/month free): sign up at https://www.expressturn.com, then paste the server, username and password into `iceServers`.

`config.js` is public, so in theory someone could use up your free relay quota. For a personal tool that's low risk.

## Limits

- Without a relay configured, a phone on cellular data usually can't connect.
- Received files are held in memory until saved, so very large files (several GB) can exhaust a phone's memory.
