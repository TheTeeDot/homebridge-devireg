# homebridge-devireg

Homebridge plugin for **Danfoss DEVIreg Smart** Wi-Fi floor heating thermostats.

> **Status:** early. The protocol code is a port of
> [devireg-ha](https://github.com/infestdead/devireg-ha), which runs daily
> against real thermostats. This plugin is tested against a simulated Danfoss
> server and in a real Homebridge 2.5, but not yet against real thermostats.
> Danfoss Icon is not supported.

## How it works

DEVIreg Smart has no local API. The thermostats and the DEVIsmart app talk
through Danfoss's SecureDeviceGrid cloud relay. The plugin joins your house the
same way another phone would: you generate a one-time code in the app, the
plugin pairs with the app, receives the list of thermostats, and then keeps a
connection to each one. Updates are pushed by the thermostats, with no polling
and no Danfoss account password.

Things to know:

- A thermostat accepts only about two connections at once. If the app is open
  on two phones and Homebridge connects too, one of them may be refused.
- Pairing creates a key that lives only in your Homebridge config. Keep it
  secret. If you lose it, pair again with a new code.

## Installation

1. Install **homebridge-devireg** from the Homebridge UI (or
   `npm install -g homebridge-devireg`). Until it is on npm, install it from
   GitHub with
   `npm install -g https://codeload.github.com/TheTeeDot/homebridge-devireg/tar.gz/refs/heads/main`
   (a `github:` install of a global package can leave a broken link in some
   npm versions).
2. Open the plugin's settings and close them again with **Save**. This adds
   the plugin's block to `config.json`, so the plugin's menu now offers
   **Bridge Settings**: turn on a child bridge there (with Matter, if you
   want Apple Home's Matter features) and restart Homebridge.
3. Open the plugin's settings again. In the DEVIsmart app open **Settings > Share
   house > Generate OTP**, enter the code and select **Pair**. Keep the app
   open on that screen until pairing finishes. Both the iOS and the Android
   app work.
4. Restart the plugin's child bridge.

Without the Homebridge UI, run `npx devireg-pair` and paste the printed block
into the `platforms` list of `config.json`.

If you already use ha-devi-mqtt or devismart-mqtt, you can import its
`devi_config.json` instead (on the settings page, or
`npx devireg-pair --import devi_config.json`). The plugin then uses the same
key as that tool, so stop the other tool first.

## Matter or HomeKit

By default the plugin publishes over **Matter** when the bridge it runs on has
Matter turned on (Homebridge 2.3 or later, ideally as a child bridge with
Matter enabled), and over HomeKit (HAP) otherwise. Set **Publish as** to force
one. Pair the child bridge in the Home app with its Matter code from the
Homebridge log or UI.

| | Matter | HomeKit (HAP) |
| --- | --- | --- |
| Thermostat | Off and Heat, target 5–35 °C in 0.5 °C steps | Off, Heat (manual) and Auto (weekly schedule) |
| Turning on | Goes to the schedule, or manual (setting *Turning on*) | Heat = manual, Auto = schedule |
| Extras | Separate accessories (or parts of the thermostat with `groupExtras`) | Extra services on the accessory |
| Energy in Apple Home | Planned (see below) | Not possible |

In both, the current temperature is the sensor the thermostat regulates on
(floor or room, from its installer setup). While the schedule runs, changing
the target temperature holds it until the next schedule period, like the
DEVIsmart app's "at home" override, instead of editing the weekly setpoints.
Pause (frost protection), which the DEVIsmart app offers instead of an off
button, shows as Off, like off itself; Heat (or Auto) ends it. While the
thermostat is off or paused, a new target temperature sets the manual
setpoint, used when it is switched on in manual mode. Vacation and the "at
home" override show as Heat (Matter) or Auto (HomeKit); turning Off and back
on cancels them.

Serial number, firmware and hardware revision come from the thermostat.

### When a thermostat is offline

The thermostats drop their cloud connection now and then and are back within
seconds, so a short drop changes nothing in Home: the plugin reconnects in the
background and Home keeps the last values. If a thermostat stays offline for
longer than `offlineAfter` (2 minutes by default), the plugin logs one warning
and the thermostat and its extras show as not responding. Over Matter that is
the bridged device's Reachable flag, and the readings are cleared too, so Home
shows no value rather than an old one. When it reconnects, the plugin logs
that it is back and sends fresh readings. Changes made in Home while a
thermostat is offline fail with an error instead of being lost silently.

### Options

| Option | Default | |
| --- | --- | --- |
| `publishAs` | `auto` | `auto`, `matter` or `hap` |
| `heatMode` | `schedule` | Matter: what Heat switches to from Off (`schedule` or `manual`) |
| `offMode` | `off` | What Off switches to: `off`, or `pause` (frost protection, which still heats if the floor nears freezing) |
| `groupExtras` | `false` | Matter: publish the extras below as parts of the thermostat (one tile in Apple Home that can't be split) instead of separate accessories |
| `offlineAfter` | `2` | Minutes a thermostat may be offline before it shows as not responding |
| `energy` | `true` | Matter: estimated power and energy for Apple Home's Energy view |
| `floorSensor` | `true` | Floor temperature sensor, with a fault when the sensor is disconnected, shorted or overheated |
| `roomSensor` | `false` | Room (air) temperature sensor |
| `windowSensor` | `false` | Contact sensor, open while the thermostat detects an open window |
| `vacationSwitch` | `false` | Switch for vacation mode |
| `frostProtectionSwitch` | `false` | Switch for pause (frost protection) mode |

`privateKey`, `houseName` and `rooms` (`peerId` and `name` for each thermostat,
plus an optional `heaterPower` in W)
are filled in by pairing. You can rename thermostats there.

## What the plugin changes on the thermostat

The thermostat stores its settings in fixed-size slots and does not check
what it is sent, so a malformed write can corrupt its configuration or crash
it. The plugin only ever writes the values the DEVIsmart app writes, each at
its exact size, and refuses anything else before it leaves Homebridge:

- the control mode (schedule, manual, off, frost protection, vacation,
  temporary override);
- the setpoint of the current mode, from 5 to 35 °C (while the schedule runs,
  the temporary override setpoint, so the schedule itself is not changed);
- clearing the vacation period, when vacation mode is turned on or off.

It never writes installer settings (heater power, sensor type, floor
temperature limits), the schedule, or the thermostat's name. Everything else
is read only.

## Energy

The thermostat has no power meter. It reports how long the heater has been on
(last 7 days, last 30 days and in total) and the heater power set during
installation. The DEVIsmart app shows on-time × heater power as energy, and so
does this plugin, over Matter (Apple Home's Energy view only takes Matter
data; Homebridge 2.2 or later):

- **Power**: the heater power while the heater is on, otherwise 0 W.
- **Energy**: the thermostat's lifetime on-time × heater power, as a running
  total. The plugin asks for the on-time once a minute and sends a new total
  at most once a minute.

Both are declared to controllers as estimates, not measurements, and are only
as right as the heater power the installer entered. A thermostat wired to an
external relay reports no heater power: set **Heater power (W)** for it under
Thermostats to get figures, or to correct the installer's value. Turn
`energy` off to leave power and energy out.

Reportedly, Apple Home counts a bridged accessory's energy in the home's
total, but lists it per accessory only from iOS 27.3.

## Development

```bash
npm install
npm test          # protocol, HomeKit and Matter tests against a simulated grid
npm run build
```

`src/sdg/` is the SecureDeviceGrid client, `src/dominion.ts` the thermostat
message format, `src/api.ts` the house and thermostat model, `src/accessory.ts`
the HomeKit side and `src/matter.ts` the Matter side.

To try the plugin in a real Homebridge without thermostats, compile and run
`test/runFakeGrid.ts`, then start Homebridge with
`DEVIREG_GRID_SERVERS=127.0.0.1:<port>` and the printed key and peer ID.

`dist/` is committed so the plugin installs straight from GitHub; run
`npm run build` and commit it with your change (CI checks it). Changes go in
`CHANGELOG.md` under Unreleased; [RELEASING.md](RELEASING.md) covers versions
and publishing.

## License

GNU General Public License v3.0 (see `LICENSE`).

This plugin is a TypeScript port of
[devireg-ha](https://github.com/infestdead/devireg-ha) by infestdead
(GPL-3.0). Its SecureDeviceGrid client is in turn a port of
[OpenSDG](https://github.com/Sonic-Amiga/opensdg) by Pavel Fedin (GPL-3.0),
and the thermostat codes come from the
[openHAB DEVIreg binding](https://github.com/Sonic-Amiga/org.openhab.binding.devireg).

SecureDeviceGrid is proprietary technology of Trifork. This project is not
affiliated with or endorsed by Danfoss or Trifork.
