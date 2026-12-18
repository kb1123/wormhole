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

## Limits

- Some strict corporate or carrier networks block WebRTC. PeerJS's TURN relay covers most of those cases, but not all.
- Received files are held in memory until saved, so very large files (several GB) can exhaust a phone's memory.
