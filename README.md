<p align="center"><img src="assets/icon.png" width="128" alt="Daikin ONE Hybrid icon"></p>

# Daikin ONE Hybrid for Homebridge (unofficial)

**For Daikin ONE touch & ONE+ thermostats.**

Fast **local** control of Daikin ONE touch / ONE+ thermostats, the **Daikin cloud** for everything the Local API can't do,
and **automatic failover** between the two. One login, automatic discovery, one clean tile in Apple Home.

> Status: first release (0.1.0). Tested on a Daikin ONE touch with a heat pump. Not made by or affiliated with Daikin.

## Why
| | Cloud-only plugins | Local-only plugins | **Daikin ONE Hybrid** |
|---|---|---|---|
| Instant response | – | ✓ | ✓ |
| Works when the internet is down | – | ✓ | ✓ |
| Outdoor temp/humidity, air quality, One Clean | ✓ | – | ✓ |
| Native humidity slider and air filter status on One Clean (optional Reset Filter switch) | – | – | ✓ |
| Automatic local ⇄ cloud failover | – | – | ✓ |
| Finds thermostats automatically, survives IP changes | – | – | ✓ |
| Works with Daikin's new cloud server (api.skyportcloud.com, read-only for now) | – | – | ✓ |
| One accessory with grouped services | – | ✓ | ✓ |

## Setup
1. On the thermostat: **Settings → Wi-Fi → Local API → ON** (recommended).
2. Install the plugin and open its settings. Thermostats on your network are found automatically.
3. Optional: sign in with your Daikin app login for the cloud extras.
4. Add it to Apple Home: scan the bridge's code. Running the plugin on its own child bridge is recommended.

## In Apple Home
| Daikin app | Apple Home |
|---|---|
| Mode (auto / cool / heat / off), temperatures | Thermostat tile |
| Emergency heat (heat strips only) | Emergency Heat switch (heat pumps) |
| Humidity: dehumidify above … % | Humidity slider on the thermostat |
| Air quality → circulate air | Circulate Air fan (On = always on, Off = auto; low / medium / high speed) |
| Air quality → one clean | One Clean air purifier: Off, On (Daikin's 3-hour cycle), **Auto** (see below) |
| Indoor air quality | Air quality sensor on the thermostat |
| Outdoor weather and air quality | **Outdoor** tile (temperature, humidity, AQI), to put in any room |
| Faults reported by the system | **System Problem** sensor (turn on its notifications in the Home app) |
| What the system is doing | Optional read-only **Heating**, **Cooling**, **Fan Running** sensors for automations |
| Reminders → media filter, restart timer | Filter life and **Change Soon** on One Clean (the ⓘ). Apple Home has no reset button: turn on the optional **Reset Filter** switch, or reset in the Daikin app, on the thermostat, or in an app like Eve |

Circulate Air, One Clean and Emergency Heat are grouped in the thermostat's tile; in the Home app use **Show as Separate Tiles** to split them. Or turn on **Separate tiles** in the plugin settings (before or after adding the bridge) to make each its own accessory from the start. New accessories go in the bridge's room, so put the bridge in the thermostat's room first (any Daikin accessory → Settings → Bridge).

### Tested in Apple Home

Apple does not publish which HomeKit values the Home app shows, so this table lists only what was checked by hand in
the Home app (iPhone and Mac, December 2026, ONE touch thermostat). "Untested" means it was not checked, not that it fails.

| Feature | In Apple Home | Notes |
|---|---|---|
| Temperature, mode, Auto range | Shown | Thermostat tile and page ("Keep between 77–80") |
| Desired Humidity (upper end, dehumidify) | Shown | Thermostat settings; saves the exact value in steps of 5 |
| Lower humidity end, overcool to dehumidify | Not shown | Apple has one humidity target; set these in the Daikin app |
| Grouped tile ("2 On • 2 Off") and Show as Separate Tiles | Shown | Apple's own grouping; the choice is kept |
| Separate tiles option | Shown | New accessories go in the bridge's room |
| Circulate Air on/off | Shown | Fan tile |
| Circulate Air speed | Untested | |
| One Clean Off / On (Auto) | Shown | "Idle" while Auto is waiting |
| Emergency Heat switch | Shown | Switch tile; heating itself untested |
| Air filter life and "Change Soon" | Shown on One Clean | The ⓘ on One Clean; not shown when attached to the thermostat |
| Filter reset | Not shown | No reset button in Apple Home; use the Reset Filter switch option, Eve or the Daikin app |
| Reset Filter switch option | Untested | |
| System Problem, Heating, Cooling, Fan Running sensors | Shown | Under Occupancy, with a person icon (Apple's icon for this sensor type) |
| Indoor air quality | Shown | Climate status bar |
| Model and firmware | Shown | Accessory settings |

### One Clean Auto
Set One Clean to **Auto** in Apple Home and the plugin starts it when indoor **particles** stay moderate or worse for
20 minutes, stops it early once they have been clean for 20 minutes (after at least 30), rests 3 hours between cycles
and runs at most 3 a day. Chemicals (VOCs) don't trigger it, since the filter does little for them. All of these can be
changed in the settings. Needs the Daikin cloud.

### System
The settings screen shows what Daikin reports, and only values whose meaning is verified: what the system is doing,
heat pump demand, the outdoor unit's own temperature sensor, Quiet Mode, active faults and Daikin's stored fault list.
Nothing is estimated: no energy totals or costs. Faults are described with Daikin's own published fault-code table
(the system stores codes as decimal numbers, Daikin lists them in hex: 180 = B4), with Daikin's possible causes and checks.

**System Problem** turns on while any unit reports a fault, and for an hour when a new entry appears in Daikin's fault list,
so a short fault still reaches your phone. Faults already listed when you install the plugin never alert.

### History
The plugin records indoor air (particles, chemicals), temperatures, humidity and One Clean runs about every 3 minutes,
kept 90 days on your Homebridge server only. The settings screen shows charts, what the system was doing, and figures for a day, week, month or 3 months, and can download the readings as CSV.
Feature switches in the settings apply right away, with no restart.

The settings screen also shows **Your system**: filter and service reminders, the outdoor and indoor unit models,
the connection in use, and the network port Apple Home connects on.

### Docker
Automatic discovery uses mDNS: run the Homebridge container with host networking, or add the thermostat by IP.

### Firewalls
Apple Home connects to Homebridge on a port that Homebridge picks at start. To keep it fixed, set a range in
**Homebridge → Settings → Network → Port range** (e.g. 52100–52150) and allow it in your firewall.

## Compatibility
| Thermostat | Status |
|---|---|
| Daikin ONE touch (DTST-TOU-A) | Tested daily (local + cloud) |
| Daikin ONE+ | Expected to work: same Daikin cloud, and Daikin lists it for the Local API |
| Amana smart thermostats | Expected to work: Daikin lists them for the Local API |
| Daikin ONE lite, Goodman smart thermostat | Cloud only at best: Daikin says no Local API v1.0 support. Untested |

The plugin reads what your system has and only shows that, so no settings need changing for a different setup:
- **Emergency Heat** appears only on heat pumps with backup heat strips.
- **Indoor Air Quality**, **One Clean** and **One Clean Auto** need Daikin's air quality sensor. Without it they don't appear and Auto never runs.
- **Humidity**: dehumidify through the AC, or humidify only when a humidifier is installed.
- **Auto mode gap** (minimum heat/cool spacing) is left as the thermostat has it unless you set one.

Running a different model or system? Please open an issue with what works and what doesn't. That's how support grows.

## When the Daikin cloud or the internet is down
| Keeps working (local) | Paused until it's back |
|---|---|
| Mode, temperatures, Circulate Air on/off, Emergency Heat, indoor temperature and humidity | One Clean (Auto waits), fan speed, humidity target, filter and air quality updates, History |

The **Outdoor** tile shows *No Response* while the cloud is down: that's the sign. Paused controls flip back if pressed.
The thermostat itself is never marked *No Response* for a cloud problem. Without the Local API everything runs through the cloud.

## Security
Daikin's Local API has no password: once it's on, any device on your home network can control the thermostat.
That's Daikin's design. Keep the thermostat on a network you trust (or a separate IoT network, adding it by IP here).

## How routing works
- Thermostat mode, setpoints, fan, temperature, humidity: **local first**, cloud if the thermostat stops answering.
- Outdoor sensors, air quality, filter, humidity target, One Clean, Circulate Air speed: **cloud**.
- The thermostat is never hammered: one request at a time, pauses after changes, rapid taps merged into one change.
- Your password stays in Homebridge's config; the plugin stores only a login token, and never logs either.

## Development
```
npm install
npm test     # unit tests + thermostat simulator
npm run build
```

See NOTICE for credits. Licensed under Apache-2.0.
