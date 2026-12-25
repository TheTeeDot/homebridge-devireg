# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Each release on GitHub carries the
notes of its section.

## [Unreleased]

## [0.1.5] - 2026-12-25

### Security

- A replayed message on a connection (the same encrypted message sent twice, which only someone on the path could do) now drops the connection instead of being applied again.
- The private key is masked in the settings form, with a note that it controls the heating and must be kept private.
- The release workflow runs the type check, tests and build in a job without the npm publishing token. The job that publishes installs nothing and runs no package scripts.

## [0.1.4] - 2026-12-23

### Fixed

- A command sent just as a thermostat's connection dropped now fails as "not connected", so Apple Home shows a communication error, instead of an unexpected error in the log.
- A room name in the config that is not text (for example a number typed in the JSON editor) no longer stops the plugin from starting.
- `offlineAfter` is capped at a day. A much larger value made the offline timer fire at once.

### Security

- An imported `devi_config.json` may list at most 32 thermostats, and names are cut to 64 characters, as for pairing. The name shown in the DEVIsmart app is cut to 64 characters too.

### Changed

- Matter updates compare each cluster with what was last sent, without parsing the previous state again on every reading.

## [0.1.3] - 2026-12-21

### Fixed

- A grid connection that dies without the socket noticing (a router dropping it, a host waking from sleep) is now replaced after 75 seconds without an answer to its pings. Before, the thermostats could stay offline until Homebridge restarted. TCP keepalive is on for every connection too.
- Thermostats waiting to retry reconnect as soon as the grid connection drops, instead of waiting out their back-off.
- No timer is left running after shutdown.

### Security

- The house the DEVIsmart app sends while pairing is checked: rooms without a valid peer ID are dropped, and names that are not text are ignored or cut to 64 characters, so a malformed house can't stop the plugin from starting.
- The list of calls kept for the pairing log is capped, so it can't grow without end.

### Changed

- Tested against Homebridge 2.6.0.

## [0.1.2] - 2026-12-14

First release (0.1.0 was never published, and 0.1.1 was withdrawn from npm and replaced by this version unchanged), ported from [devireg-ha](https://github.com/infestdead/devireg-ha) 0.1.8.

### Added

- SecureDeviceGrid client and DEVIreg Smart protocol in TypeScript.
- Thermostats published over Matter (Homebridge 2.3 or later with Matter on) or HomeKit.
- Floor and room temperature sensors, open window sensor, and vacation and frost protection switches. Over Matter they are separate accessories, so Apple Home shows each thermostat as its own tile; `groupExtras` makes them parts of the thermostat instead.
- Pairing with the DEVIsmart app from the plugin's settings page, or `devireg-pair` in a terminal; import of `devi_config.json`.
- Pairing with the iOS DEVIsmart app, which sends the house by calling the plugin back; devireg-ha does not answer that call ("couldn't send configuration"). Found by [ha-danfoss](https://github.com/soundvibe/ha-danfoss) PR #45.
- Pause (frost protection) shows as Off; `offMode` lets Off switch to pause instead of off.
- Estimated power and energy over Matter, for Apple Home's Energy view: heater power while heating, and lifetime on-time × heater power, like the DEVIsmart app. Optional heater power per thermostat for external relays; `energy` turns it off.
- A thermostat offline for longer than `offlineAfter` minutes (default 2) shows as not responding, and comes back on its own when it reconnects. The log gets one line when it goes offline and one when it is back.
- The settings page saves the plugin's block on first open, so a child bridge can be set up before pairing.

### Security

- Writes to the thermostat are limited to the settings the DEVIsmart app changes, at their exact sizes; setpoints outside 5 to 35 °C are refused. The thermostat does not check what it is sent, so a malformed write could corrupt its configuration.

[Unreleased]: https://github.com/TheTeeDot/homebridge-devireg/compare/v0.1.5...HEAD
[0.1.5]: https://github.com/TheTeeDot/homebridge-devireg/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/TheTeeDot/homebridge-devireg/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/TheTeeDot/homebridge-devireg/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/TheTeeDot/homebridge-devireg/releases/tag/v0.1.2
