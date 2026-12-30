<p align="center"><img src="assets/icon.png" width="128" alt="Daikin ONE Hybrid icon"></p>

# Daikin ONE Hybrid for Homebridge

[![npm](https://img.shields.io/npm/v/homebridge-daikin-one-hybrid)](https://www.npmjs.com/package/homebridge-daikin-one-hybrid)
[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-daikin-one-hybrid.json&style=flat&logo=homebridge&logoColor=white&label=)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![Tests](https://github.com/axolenik/homebridge-daikin-one-hybrid/actions/workflows/test.yml/badge.svg)](https://github.com/axolenik/homebridge-daikin-one-hybrid/actions/workflows/test.yml)
[![License](https://img.shields.io/npm/l/homebridge-daikin-one-hybrid)](LICENSE)

Control a **Daikin ONE touch or ONE+** smart thermostat in **Apple Home (HomeKit)** with the Home app, Siri and automations.
Fast **local** control through the thermostat's Local API, the **Daikin cloud** for everything the Local API can't do, and
**automatic failover** between the two.
Daikin ONE thermostats have no official Apple HomeKit support; this plugin adds it through Homebridge.

**Website:** [axolenik.github.io/homebridge-daikin-one-hybrid](https://axolenik.github.io/homebridge-daikin-one-hybrid/), with screenshots, setup and answers.

> **Unofficial.** Not made by, affiliated with, or endorsed by Daikin. Changes you make go to your real heating and
> cooling equipment; use at your own risk. Tested on a Daikin ONE touch with a heat pump.

## Contents
[Features](#features) · [Compared with homebridge-daikin-oneplus](#compared-with-homebridge-daikin-oneplus) · [Requirements](#requirements) · [Setup](#setup) · [In Apple Home](#in-apple-home) ·
[Configuration](#configuration) · [When the cloud or internet is down](#when-the-daikin-cloud-or-the-internet-is-down) ·
[Limitations](#limitations) · [Questions](#questions) · [Troubleshooting](#troubleshooting) · [Compatibility](#compatibility) ·
[Privacy and security](#privacy-and-security) · [Updating and removing](#updating-and-removing) · [Support](#support)

## Features
- **Local control**: mode, temperatures, Circulate Air and Emergency Heat answer fast and keep working without internet.
- **Daikin cloud extras** (optional login): outdoor weather and air quality, indoor air quality, humidity target,
  One Clean, Circulate Air speed, filter reminder, fault reporting.
- **Automatic failover**: if the thermostat stops answering locally, control continues through the cloud (with the Daikin login).
- **Automatic discovery**: thermostats are found on your network and followed if their IP address changes.
- **One Clean Auto**: runs Daikin's One Clean when indoor particles stay high, within limits you set.
- **System Problem alerts**: a sensor that turns on for faults, with Daikin's own descriptions on the settings page.
- **Airflow**: what the indoor unit moves against what the outdoor unit asks for, marked normal, low or very low.
- **Power and energy**: watts now for the outdoor and indoor unit, and kWh by hour, day, month and year, counted from
  what Daikin reports. Marked "Not verified": not checked against a meter.
- **Equipment health**: compressor, fan, refrigerant temperatures and pressures as the units report them.
- **History**: heating, cooling, indoor air, temperature and humidity on one page, from the last hour to a year, with CSV
  download. Kept on your Homebridge server for 90 days, 6 months or a year.
- **Local page** (optional, off by default): your system and its history in any browser at home. Information only.
- **Your data for other programs** (optional, off by default): read it as JSON at home, or have each reading sent to your own server.
- **Away and Schedule switches** (optional, off by default).
- **Filter life and Change Soon** in Apple Home, with an optional Reset Filter switch.
- **Sensors for automations** (optional): Heating, Cooling and Fan Running.
- **Guided settings screen**; feature switches apply without a restart.

## Which Daikin ONE plugin should I choose?
There are three Homebridge plugins for Daikin ONE thermostats. As of December 2026:

- Choose **Daikin ONE Hybrid** (this plugin) if you want control that keeps working when the internet is down, and also
  want the things only the Daikin cloud has: air quality, One Clean, filter life, fault alerts and history. It is the only
  one of the three that uses the local connection and the Daikin cloud at the same time, and it switches to the cloud by
  itself if the thermostat stops answering locally. Certified by Homebridge since December 2026.
- Choose [homebridge-daikin-oneplus](https://github.com/jeffschubert/homebridge-daikin-oneplus) if you want the
  longest-established plugin. It is verified by Homebridge too. It runs in cloud mode or local mode, one at a time. It has
  idle and dehumidify switches and more formats for sending readings to a server.
- Choose [homebridge-daikin-one-local](https://github.com/weijianw/homebridge-daikin-one-local) (0.1.8) if you want the
  smallest setup: a basic thermostat on your home network with no Daikin account. It handles one thermostat, you type its
  address by hand, and it has no air quality, fan, Away or schedule.

## Compared with homebridge-daikin-oneplus
[homebridge-daikin-oneplus](https://github.com/jeffschubert/homebridge-daikin-oneplus) is the longer-established plugin for
these thermostats and is Verified by Homebridge. This compares its version 4.3.0 with this plugin's 0.4.5, from its README and
published code (December 2026).

| | Daikin ONE Hybrid | homebridge-daikin-oneplus |
|---|---|---|
| Local and cloud | Both together, local first | One at a time: cloud or local mode |
| If the thermostat stops answering locally | Control moves to the cloud by itself, with the Daikin login | You change the mode |
| Outdoor data, air quality, One Clean, humidity target with local control | Yes, with the Daikin login | Not in local mode |
| One Clean | On, Off and Auto (starts on indoor particles) | On and Off |
| Filter life, Change Soon, filter reset | Yes | No |
| Alert when the system reports a fault | Yes, with descriptions | No |
| History charts and CSV download | Yes | Records daily files, no charts |
| Local web page and JSON for other programs | Yes (optional) | No |
| Send readings to your own server | Yes (optional) | Yes, with more format options |
| Away and Schedule switches | Yes (optional, new) | Yes |
| Emergency Heat, Circulate Air speed | Yes | Yes |
| Read-only state accessories | Heating, Cooling, Fan Running | Those plus idle and dehumidify |
| Certified by Homebridge | Yes (December 2026) | Yes |

Something out of date? Please [open an issue](https://github.com/axolenik/homebridge-daikin-one-hybrid/issues/new/choose).

## Requirements
- A Daikin ONE touch or ONE+ thermostat on your home Wi‑Fi.
- [Homebridge](https://homebridge.io) 1.8 or 2.x with the Homebridge UI, on Node.js 22, 24 or 26, on the same network.
- Optional: the login of the Daikin One Home app (formerly Skyport Home) for the cloud extras.

## Setup
1. **Turn on the Local API** on the thermostat (recommended, for instant control that works without internet):
   1. Update the thermostat to its latest software.
   2. On the thermostat: **Settings → Wi‑Fi → Local API → On**.
2. **Install the plugin**: in the Homebridge UI open **Plugins**, search for **Daikin ONE Hybrid**, and install it.
3. **Open its settings.** Thermostats on your network are found automatically. Optional: sign in with your Daikin
   One Home app email and password for the cloud extras, then press **Save**.
4. **Run it on its own child bridge** (recommended): on the plugin card choose **⋮ → Child Bridge Config**, turn on
   **Use Child Bridge**, and save. Restart Homebridge if asked.
5. **Add it to Apple Home**: in the Home app tap **+ → Add Accessory** and scan the QR code shown in
   **⋮ → Child Bridge Config**. Then put the bridge in the thermostat's room (any Daikin accessory → Settings → Bridge).

No Local API? The plugin can run through the Daikin cloud alone: slower, and only while the internet is up.

## In Apple Home
| Daikin app | Apple Home |
|---|---|
| Mode (auto / cool / heat / off), temperatures | Thermostat tile |
| Emergency heat | **Emergency Heat** switch (heat pumps with backup heat strips). On selects Emergency Heat; off returns to the mode used before |
| Humidity: dehumidify above … % | Humidity slider on the thermostat |
| Air quality → Circulate Air | Circulate Air fan (On = always on, Off = auto; low / medium / high speed) |
| Air quality → One Clean | One Clean air purifier: Off, On (Daikin's 3-hour cycle), **Auto** (see below) |
| Indoor air quality | Air quality sensor on the thermostat |
| Outdoor weather and air quality | **Outdoor** tile (temperature, humidity, AQI), to put in any room |
| Faults reported by the system | **System Problem** sensor (turn on its notifications in the Home app) |
| What the system is doing | Optional read-only **Heating**, **Cooling**, **Fan Running** sensors for automations |
| Away, schedule | Optional **Away** and **Schedule** switches (off by default; turn them on in the plugin settings) |
| Reminders → media filter | Filter life and **Change Soon** on One Clean (the ⓘ)¹ |

¹ Apple Home has no button to reset a filter. After replacing it, use the optional **Reset Filter** switch, the Daikin app, the thermostat, or an app such as Eve.

Circulate Air, One Clean and Emergency Heat are grouped in the thermostat's tile; in the Home app use **Show as Separate Tiles** to split them. Or turn on **Separate tiles** in the plugin settings (before or after adding the bridge) to make each its own accessory from the start. New accessories go in the bridge's room, so put the bridge in the thermostat's room first (any Daikin accessory → Settings → Bridge).

### Tested in Apple Home

Apple does not publish which HomeKit values the Home app shows, so this table lists only what was checked by hand in
the Home app (iPhone and Mac, iOS 26, December 2026, ONE touch thermostat). "Untested" means it was not checked, not that it fails.

| Feature | In Apple Home | Notes |
|---|---|---|
| Temperature, mode, Auto range | Shown | Thermostat tile and page ("Keep between …") |
| Desired Humidity (upper end, dehumidify) | Shown | Thermostat settings; saves the exact value in steps of 5 |
| Lower humidity end, overcool to dehumidify | Not shown | Apple has one humidity target; set these in the Daikin app |
| Grouped tile ("2 On • 2 Off") and Show as Separate Tiles | Shown | Apple's own grouping; the choice is kept |
| Separate tiles option | Shown | New accessories go in the bridge's room |
| Circulate Air on/off | Shown | Fan tile |
| Circulate Air speed | Untested | |
| One Clean Off / On / Auto | Shown | "Idle" while Auto is waiting |
| Emergency Heat switch | Shown | Switch tile; heating itself untested |
| Air filter life and "Change Soon" | Shown on One Clean | The ⓘ on One Clean; not shown when attached to the thermostat |
| Filter reset | Not shown | No reset button in Apple Home; use the Reset Filter switch option, Eve or the Daikin app |
| Reset Filter switch option | Untested | |
| Away and Schedule switches (optional) | Untested | |
| System Problem, Heating, Cooling, Fan Running sensors | Shown | Under Occupancy, with a person icon (Apple's icon for this sensor type) |
| Indoor air quality | Shown | Climate status bar |
| Model and firmware | Shown | Accessory settings |

### One Clean Auto
Set One Clean to **Auto** in Apple Home and the plugin starts it when indoor **particles** stay moderate or worse for
20 minutes, stops it early once they have been clean for 20 minutes (after at least 30) and after 60 minutes in any case, rests
3 hours between cycles and runs at most 3 a day. Chemicals (VOCs) don't trigger it, since the filter does little for them. All of these can be
changed in the settings. Needs the Daikin cloud.

### System
The settings screen shows what Daikin reports: what the system is doing, heat pump demand, airflow, the outdoor unit's own
temperature sensor, Quiet Mode, active faults and Daikin's stored fault list. Faults are described with Daikin's own published fault-code table
(the system stores codes as decimal numbers, Daikin lists them in hex: 180 = B4), with Daikin's possible causes and checks.

**System Problem** turns on while any unit reports a fault, and for an hour when a new entry appears in Daikin's fault list,
so a short fault still reaches your phone. Faults already listed when you install the plugin never alert.

### History and settings screen
The plugin records indoor air (particles, chemicals), temperatures, humidity and One Clean runs about every 3 minutes,
kept on your Homebridge server for 90 days (or 6 months or a year, under Advanced). It also records the humidity target,
reported faults, Away, the schedule, local connection drops, airflow, compressor speed and the outdoor unit's status. The settings screen shows charts, what the system was doing, and figures for the last hour, the last 24 hours, a single day, a week, a month, 3 months or longer, and can download the readings as CSV.
The settings screen has the same layout as the local page: what is happening now, History, then **System details**, with the
plugin's settings below. System details has the filter and service reminders, the outdoor and indoor unit models,
the connection in use, and Daikin's fault history.

**Power and Energy** (on systems whose units report power): the top bar shows the watts Daikin reports for the outdoor and
indoor unit, and the Energy tab adds them up into kWh for the last 24 hours, a week, a month or a year, with what used it
(cooling, heating, dehumidifying, fan). Both are marked "Not verified": the plugin counts what Daikin reports and has not
checked it against a meter. **Equipment health** in System details lists the units' own readings (compressor speed and
current, fan speed, run hours, refrigerant temperatures and pressures). Daikin gives no normal ranges for them, so none
are judged.

**Airflow** compares what the indoor unit reports with what the outdoor unit asks for, once both hold steady: normal (less
than 15% below), low (15 to 25% below) or very low (25% or more below). These are the airflow grades of
ANSI/RESNET/ACCA Standard 310, which is made for checking installations; Daikin publishes no percentage of its own. Red
appears only when Daikin itself reports an airflow fault. Normal airflow doesn't prove the filter is clean: the blower can
work harder to keep the air moving. Shown only on systems that report it.

## Configuration
Almost everything is set on the plugin's settings screen; `discovery` and `features.cloudNoResponse` are set in `config.json` only. For reference, the options in `config.json`:

| Option | Default | What it does |
|---|---|---|
| `email`, `password` | – | Daikin One Home app login. Optional; without it the plugin runs local-only. |
| `discovery` | `true` | Find thermostats on the network automatically. |
| `devices` | – | Thermostats to add by address: `host` (IP or hostname), `port` (default 80), `cloudName` (its name in the Daikin app, if different). |
| `ignore` | – | Thermostats to leave out of Apple Home (for example another home on the same Daikin account): name, IP address or MAC address. |
| `localPollSeconds` | `10` | How often the thermostat is read locally (5–300 seconds). A change from Apple Home is built on the last reading, so with a long setting a change made at the wall within that time can be put back by it; 10 is recommended. |
| `autoGapF` | thermostat's | Minimum gap between heat and cool in Auto: 3, 4 or 5 °F. Not set: the thermostat's own setting is kept. |
| `humidityGap` | thermostat's | Distance kept between the humidify and dehumidify targets: 5 or 10 %. Not set: the smallest distance the thermostat reports. Never less than that. The Daikin app always keeps 10 % and has no setting for it. |
| `features.fan` | off | Circulate Air fan. A tile made by a version before 0.4.5 stays until you set this to `false`. |
| `features.emergencyHeatSwitch` | `true` | Emergency Heat switch (heat pumps with backup heat). |
| `features.outdoorSensors` | `true` | Outdoor temperature and humidity (cloud). |
| `features.airQuality` | `true` | Indoor and outdoor air quality (cloud). |
| `features.humidity` | `true` | Humidity target on the thermostat (cloud). |
| `features.oneClean` | `true` | One Clean air purifier with Auto (cloud, needs Daikin's air quality sensor). |
| `features.filter` | `true` | Filter life and Change Soon, shown on One Clean (cloud). |
| `features.filterResetSwitch` | `false` | A Reset Filter switch next to One Clean. |
| `features.problemAlert` | `true` | System Problem sensor (cloud). |
| `features.awaySwitch` | `false` | Away switch (cloud). |
| `features.scheduleSwitch` | `false` | Schedule switch (cloud). Off while a hold or Away is active; on returns to the schedule. |
| `features.resumeAfterAway` | `false` | Turning Away off also returns to the schedule. |
| `features.stateSensors` | `false` | Read-only Heating, Cooling and Fan Running sensors. |
| `features.cloudNoResponse` | `false` | Off: cloud-only items (Away, Schedule, One Clean, filter, indoor air quality) keep their last value while Daikin's server cannot be reached (indoor air quality with a fault mark). On: they answer No Response, and Apple Home then shows the whole thermostat tile as No Response for that time. Commands to these items always fail with No Response when they cannot be sent. |
| `features.separateTiles` | `false` | Circulate Air, One Clean and Emergency Heat as separate accessories. |
| `oneCleanAuto.*` | see above | Start level, start/stop minutes (5–240), minimum run (10–180 min), maximum run (30–180 min, default 60), rest (0–24 h), cycles a day (1–8). |
| `historyDays` | `90` | How long history is kept: 90, 180 or 365 days. A shorter time deletes older readings. |
| `historyPush` | off | Send each reading to your own server: `enabled`, `url`, `key` (see below). |
| `localPage` | off | Information-only page on your home network: `enabled`, `port` (default 8590), see below. |
| `debug` | `false` | Extra detail in the Homebridge log. |

Feature switches apply right away. Everything else (login, discovery, thermostat addresses, the ignore list, the local refresh and debug) applies after the plugin restarts.

### Local page
Optional and off by default. Turn it on in the settings and open `http://<your Homebridge address>:8590` in any browser at
home. It shows what the system is doing now, the full History and the system details.

- **Information only.** The page has no controls, accepts no input, and has no connection to the thermostat.
- It answers only devices on your home network (private addresses), over plain http. Don't forward its port to the internet.
- There is no login: everyone on your home network can open it.
- The page doesn't use the Homebridge login, so it stays open when that login times out.
- The address follows your Homebridge server. Reserve the server's IP address in your router, or use its name if your network supports it, for example `http://homebridge.local:8590`.
- In Docker with bridge networking, also publish the port.

Other programs in your home can read the same data as JSON (temperatures in °C, times in UTC):

| Address | What it gives |
|---|---|
| `/api/now` | Each thermostat's current values. |
| `/api/readings?days=1` | Every saved reading, about one every 3 minutes. Also `from` and `to` in milliseconds, and `thermostat` (its name). At most 31 days at a time. |

### Sending history to your own server
Optional and off by default, for people who run their own database or dashboard. Turn it on under **Advanced**. About every
3 minutes the plugin sends a `POST` with JSON to your address, and `Authorization: Bearer <key>` if you set a key:

```json
{ "source": "homebridge-daikin-one-hybrid", "thermostat": "Main Room",
  "readings": [{ "time": "2026-12-22T17:00:00.000Z", "indoorTemperature": 24.5, "mode": "auto", "systemState": "idle" }] }
```

Temperatures are in °C; values the system doesn't report are left out. If your server is down, up to 500 readings wait in
memory and are sent later (they are lost if Homebridge restarts). A batch may arrive twice, so ignore times you already have.
The test button sends `"test": true` with no readings.

## When the Daikin cloud or the internet is down
| Keeps working (local) | Paused until it's back |
|---|---|
| Mode, temperatures, Circulate Air on/off, Emergency Heat, indoor temperature and humidity | One Clean (Auto waits), fan speed, humidity target, Away and Schedule, filter and air quality updates, History |

The **Outdoor** tile shows *No Response* while the cloud is down: that's the sign. Paused controls flip back if pressed.
The thermostat itself is never marked *No Response* for a cloud problem, unless you turned `features.cloudNoResponse` on. Without the Local API everything runs through the cloud.

## Limitations
- Apple Home has one humidity target: the plugin uses it for dehumidifying. The lower humidity limit and overcool
  are set in the Daikin app.
- Apple Home has no filter reset button (see the optional Reset Filter switch).
- Cloud values (outdoor, air quality, airflow, filter, faults) refresh about every 3 minutes, and about every 10 seconds
  while you are looking at the settings page or the local page. After 5 minutes without touching the page it goes back to
  3 minutes. The top of the page shows the two groups, Local (the thermostat on your network) and Cloud (Daikin's
  server), each with a countdown to its next update.
  There are at most 360 of these extra readings a day (one hour of watching), and none for an hour after Daikin fails to answer one.
  Daikin itself updates most values only every minute or two.
- The settings screen shows temperatures in °F.

## Questions
**Does the Daikin ONE touch work with Apple HomeKit?**
Through Homebridge, yes. This plugin adds it to the Home app as a standard thermostat, with sensors and switches next to it.

**Can I control a Daikin ONE thermostat without the cloud or internet?**
Yes. Turn on the thermostat's Local API and leave the Daikin login empty. Mode, temperatures, Circulate Air on/off, Emergency
Heat, and indoor temperature and humidity work on your home network. Outdoor data, air quality, One Clean and history need the cloud login.

**Do I need a Daikin integration token?**
It wasn't needed in testing. The plugin uses the thermostat's Local API and, if you want the extras, your normal Daikin One Home app login.

**Does it show indoor air quality and outdoor weather in Apple Home?**
Yes, with the cloud login: indoor particles and chemicals (on systems with Daikin's air quality sensor), and outdoor temperature, humidity and air quality.

**Does it show energy use or cost?**
Energy use, yes, since 0.4.1: watts now and kWh over time, on systems whose units report power to Daikin. The plugin
adds up the watts Daikin reports about every 3 minutes; the figures are marked "Not verified" because they have not been
checked against a meter, and the outdoor unit may read high at low speed. Cost is not shown.

**Does it work with Daikin mini-splits or window units?**
No, only the thermostats listed under [Compatibility](#compatibility).

**Can I use it next to homebridge-daikin-oneplus?**
Use one at a time, so the same thermostat doesn't appear twice in Apple Home.

## Troubleshooting
| Problem | What to check |
|---|---|
| No thermostat found | Local API on (Setup step 1); thermostat and Homebridge on the same network. Across VLANs or in Docker without host networking, discovery can't see it: add it by IP in the settings. Or sign in to use the cloud. |
| "Not on your Daikin account" | The thermostat is not on the login entered. Check the account in the Daikin app. If the thermostat has a different name there, set it as `cloudName`. |
| Sign-in fails | Use the Daikin One Home app login. After repeated failures the plugin pauses sign-in for a while, so the account isn't locked. |
| Outdoor shows No Response | The Daikin cloud or the internet is down. It comes back on its own. |
| A control flips back | It needs the cloud (see the table above) and the cloud is unreachable, or your account is read-only. |
| Need more detail | Turn on **Debug logging** in the settings and check the Homebridge log, then [open an issue](https://github.com/axolenik/homebridge-daikin-one-hybrid/issues/new/choose). |

### Docker
Automatic discovery uses mDNS: run the Homebridge container with host networking, or add the thermostat by IP.

### Firewalls
Apple Home connects to Homebridge on a port that Homebridge picks at start. To keep it fixed, set a range in
**Homebridge → Settings → Network → Port range** (e.g. 52100–52150) and allow it in your firewall.

## Compatibility
| Thermostat | Status |
|---|---|
| Daikin ONE touch (DTST-TOU-A) | Tested (local + cloud) |
| Daikin ONE+ | Expected to work: same Daikin cloud, and Daikin lists it for the Local API |
| Amana smart thermostats | Expected to work: Daikin lists them for the Local API |
| Daikin ONE lite, Goodman smart thermostat | Cloud only at best: Daikin says no Local API v1.0 support. Untested |

The plugin reads what your system has and only shows that, so no settings need changing for a different setup:
- **Emergency Heat** appears only on heat pumps with backup heat strips.
- **Indoor Air Quality** and **One Clean Auto** need Daikin's air quality sensor. Without it the air quality sensor doesn't appear and Auto never starts a cycle. **One Clean** On and Off appear whenever the thermostat reports One Clean.
- **Humidity**: dehumidify through the AC, or humidify only when a humidifier is installed.
- **Auto mode gap** (minimum heat/cool spacing) is left as the thermostat has it unless you set one.

Running a different model or system? Please [open an issue](https://github.com/axolenik/homebridge-daikin-one-hybrid/issues/new/choose) with what works and what doesn't.

## Privacy and security
- No analytics or tracking. The plugin talks only to your thermostat and Daikin's own server (api.daikinskyport.com).
  If you turn on *Send history to my server*, readings also go to the address you enter; never your login.
- Your password stays in Homebridge's config; the plugin stores only a login token, and never logs either.
- Login token, device list and history are kept in Homebridge's storage folder, readable only by Homebridge.
- Daikin's Local API has no password: once it's on, any device on your home network can control the thermostat.
  That is Daikin's design. Keep the thermostat on a network you trust (or a separate IoT network, adding it by IP).

## How it works
- Mode, temperatures, fan and indoor readings: **local first**, the cloud if the thermostat stops answering.
- Outdoor sensors, air quality, filter, humidity target, One Clean and Circulate Air speed: **cloud**.
- The thermostat gets one request at a time, with pauses after changes; rapid taps are merged into one change.

## Updating and removing
- **Update**: Homebridge UI → **Plugins** → **Update** on the plugin card. See the [changelog](CHANGELOG.md).
- **Remove**: uninstall it from the plugin card, then remove the bridge in the Home app (any Daikin accessory →
  Settings → Bridge → Remove Bridge From Home). The plugin's files in the Homebridge storage folder start with
  `daikin-one-hybrid` and can be deleted.

## Support
Questions and problems: [GitHub issues](https://github.com/axolenik/homebridge-daikin-one-hybrid/issues/new/choose). Please include your thermostat model, plugin version
and the relevant lines of the Homebridge log (with debug logging on). Never post your password.

## Development
```
npm install
npm test     # unit tests + thermostat simulator
npm run build
```

Credits are in [NOTICE](NOTICE). Licensed under [Apache-2.0](LICENSE).
