# Changelog

## 0.1.1 (2026-12-22)
- README rewritten: requirements, full setup with child bridge pairing, configuration reference, limitations,
  troubleshooting, privacy, updating and removing, support.
- Settings screen: clearer wording; "use without an account" is remembered; read-only state of Daikin's new server
  is shown; backup heat named the same everywhere.
- New installs no longer log a one-time humidity refresh meant only for test builds.
- Log messages use the same names as the settings screen.
- Feature request template; credit for Daikin's fault-code table in NOTICE.

## 0.1.0 (2026-12-22)
First public release.

- Local control through the thermostat's Local API, with the Daikin cloud for extras and automatic failover between them.
- Automatic discovery of thermostats on the network; follows IP address changes.
- Thermostat with Auto range, humidity slider (dehumidify target), Emergency Heat switch.
- Circulate Air fan with speed, One Clean air purifier with an optional Auto mode driven by indoor particles.
- Air filter life and "Change Soon" shown on One Clean, with an optional Reset Filter switch.
- Indoor air quality; an Outdoor accessory with temperature, humidity and air quality.
- System Problem sensor with Daikin fault descriptions; optional Heating / Cooling / Fan Running sensors.
- Optional separate tiles for Circulate Air, One Clean and Emergency Heat.
- 90-day history of readings on the settings page; settings apply without a restart.
- Guided setup screen in the Homebridge UI.
