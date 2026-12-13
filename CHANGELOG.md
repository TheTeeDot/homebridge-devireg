# Changelog

## Unreleased

- A thermostat offline for longer than `offlineAfter` minutes (default 2) shows as not responding in Home (Matter: Reachable off and readings cleared; HomeKit: No Response), and comes back on its own when it reconnects. The log gets one line when it goes offline and one when it is back; retries are in the debug log.
- Over Matter, the floor and room sensors, window sensor and switches are now separate accessories, so Apple Home shows each thermostat as its own tile; Apple Home grouped them into one tile that couldn't be split, sometimes with a sensor on it. Option `groupExtras` keeps the old layout.
- Estimated power and energy over Matter, for Apple Home's Energy view: heater power while heating, and lifetime on-time × heater power (like the DEVIsmart app). Optional per-thermostat heater power for external relays. Option `energy` to turn it off.

## 0.1.0 (unreleased)

First version, ported from [devireg-ha](https://github.com/infestdead/devireg-ha) 0.1.8.

- SecureDeviceGrid client and DEVIreg Smart protocol in TypeScript.
- Thermostats published over Matter (Homebridge 2.3+ with Matter on) or HomeKit.
- Floor and room temperature sensors, open window sensor, vacation and frost protection switches.
- Pairing with the DEVIsmart app from the plugin's settings page, or `devireg-pair` in a terminal; import of `devi_config.json`.
- Pairing with the iOS DEVIsmart app: it sends the house by calling the plugin back, which devireg-ha does not answer ("couldn't send configuration"). Found by [ha-danfoss](https://github.com/soundvibe/ha-danfoss) PR #45.
- Writes to the thermostat are limited to the settings the DEVIsmart app changes, at their exact sizes; setpoints outside 5 to 35 °C are refused.
- Pause (frost protection) shows as Off in Apple Home, and a new "Turning off" option lets Off switch to pause instead of off.
- The settings page saves the plugin's block on first open, so a child bridge can be set up before pairing.
