# Shorts blocker for the YouTube iPhone app

Removes Shorts from the official app and leaves normal videos alone. It runs on the
phone inside [Shadowrocket](https://apps.apple.com/app/shadowrocket/id932747118)
(paid app), which filters YouTube's responses before the app sees them.

- Removes the Shorts tab, Shorts in feeds, search and under videos, and the Shorts tab on channels
- Removes sponsored posts from the feed, search and suggestions
- Removes ads that play before and during videos. YouTube works against this, so it is the part most likely to break
- Removes the instruction that makes the app reopen straight into Shorts
- Blocks ads and trackers in other apps through [AdGuard DNS](https://adguard-dns.io), much like Pi-hole (not ads inside Instagram)
- Refuses calls to the Shorts player, so a Short from a link or notification should fail to load

## Set up

1. In Shadowrocket: **Config** > **+** > paste this address > **Download**. Tap the new config > **Use Config**.

       https://raw.githubusercontent.com/spiffy325/home-pc-privacy/claude/practical-heisenberg-8hyb8x/shorts-blocker/shorts-blocker.conf

2. Tap the **i** next to the config > **HTTPS Decryption** > **Certificate** > generate a new CA certificate > install it.
   If iOS asks for a certificate password, try `Shadowrocket`.
3. iOS **Settings** > **General** > **VPN & Device Management** > install the downloaded profile.
4. iOS **Settings** > **General** > **About** > **Certificate Trust Settings** > turn on the Shadowrocket certificate.
5. On Shadowrocket's home screen set **Global Routing** to **Config** and turn the connection on.
6. Shadowrocket **Settings** > **On Demand** > turn on **Always On**.
7. Force-quit YouTube and open it again.

Generate the certificate on your own phone and never share or import one: whoever holds it could read your traffic.

## Use it together with NordVPN

iOS runs one VPN at a time, so Shadowrocket connects to Nord itself.

1. In Nord Account (nordaccount.com), open **NordVPN** > manual setup and get a WireGuard config. It holds your private key: never share it.
2. In the config text, set the `DNS` line to `DNS = 94.140.14.14, 94.140.15.15`. Lookups then go through Nord to AdGuard, so ads stay blocked.
3. Copy the text and open Shadowrocket, which offers to add it. Select it on the Home tab.
4. In `shorts-blocker.conf`, change `FINAL,DIRECT` to `FINAL,PROXY`.
5. Turn off Auto-connect in the NordVPN app, then reconnect Shadowrocket.

## If something gets through

Open `https://m.youtube.com/shorts/status` in Safari. It shows the script version and what it last did to each kind of YouTube response. It holds counts and field numbers only, no titles or account details.

## Limits

- It only works while Shadowrocket is connected, and iOS runs one VPN at a time.
- It covers this phone only, not a TV you cast to.
- When YouTube changes its app, Shorts may reappear. `node live-check.js` shows what is getting through.
