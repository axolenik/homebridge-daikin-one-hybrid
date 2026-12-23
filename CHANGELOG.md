# Changelog

## 0.4.0 (2026-12-23)
- New, off by default: **Local page**. Your system and its history on a page of its own, in any browser on your home
  network. Information only: it has no controls and cannot reach the thermostat. On a computer screen everything
  important fits one window; System details open when you want them.
- The same page answers two read-only addresses for other programs in your home: `/api/now` and `/api/readings`.
- History opens with the **last 24 hours** instead of the calendar day, compared with the 24 hours before. The arrows
  still go to single days, midnight to midnight.
- History has a **1 hour** view, compared with the hour before. The arrows go hour by hour.
- Fixed: Refresh in History now also loads the newest readings.

## 0.3.0 (released as part of 0.4.0)
- New, off by default: **Away switch** and **Schedule switch** (Daikin cloud), and an option to return to the
  schedule when Away is turned off.
- History also records the humidity target, reported faults, Away, the schedule, and whether the local connection dropped.
- Keep history for 90 days (default), 6 months or 1 year. Longer history adds a month-by-month view.
- New, off by default: send a copy of each reading to your own server, with a test button.
- History redesigned:
  - Four tiles at the top (inside, cooling, heating, clean air), then one chart for the whole day: temperature and humidity,
    inside and outside, each with its average, then a row each for cooling, heating, dehumidifying, fan, particles, chemicals and
    One Clean, with the total time. Everything is in one panel.
    The inside temperature line shows when the system was running.
  - How many times cooling and heating started, and each day compared with the day before (today up to the same
    time; only when both days were recorded for about the same length of time).
  - The day view runs from midnight to midnight, with arrows to go to earlier days.
  - Week, month and longer: one line per day, week or month, with cooling and heating in separate columns.
  - "What happened" lists the newest first, can be filtered, and gives the reason in plain words.
- The settings page has a cleaner look, in light and dark.

## 0.2.3 (2026-12-22)
- Settings form: required fields are now declared the standard JSON Schema way, as Homebridge's plugin checks expect.
  Your settings and how the plugin works stay the same.

## 0.2.2 (2026-12-22)
- History page redesigned:
  - A one-sentence summary of the period at the top, then four cards: time in your set range (within 1°),
    clean air, heating and cooling time, and the inside and outside temperature range.
  - Day view: inside and outside temperatures each on their own scale (your set range shown as a band),
    then labelled System, One Clean and Air lanes. Point at the chart to see any moment.
  - "What happened": heating, cooling, One Clean runs, air alerts and setting changes in plain words.
    Click one to mark it on the chart.
  - Week and Month: one row per day; 3 months: one row per week. Click a row to open it.
  - Follows the Homebridge light or dark theme.
- History now also records the thermostat's mode and set points (also in the CSV).
- All times come from readings about every 3 minutes; nothing is estimated.

## 0.2.1 (2026-12-22)
- Faster switch to the cloud: after one missed answer the Local API is checked again within 1 s, so an outage
  is confirmed in about 15–25 s instead of 30–35 s (still 3 missed answers, so short Wi-Fi delays don't switch).
- When the Local API is unreachable and Daikin reports the thermostat offline (no power or no Wi-Fi), Apple Home
  shows No Response at once instead of the last values for up to 10 minutes.
- When the thermostat answers again after an outage, the Daikin cloud is asked at once, so Outdoor and other
  cloud tiles recover with it instead of up to 3 minutes later.

## 0.2.0 (2026-12-22)
- Fixed: switching Emergency Heat off changed any mode to Heat (scenes include the switch as "off"). Off now only
  leaves emergency heat, and returns to the mode used before it (Heat if unknown).
- Fixed: Apple Home scenes and Siri could be refused in Auto, because the allowed ranges were narrowed to keep the
  gap. Both set points from one request are now applied together; a single slider still stops at the gap.
- Fixed: a thermostat added by IP address was registered a second time after a restart.
- Fixed: the Outdoor accessory now appears and disappears with its settings and the Daikin login, without a restart,
  and shows No Response instead of 0° until the Daikin cloud has given a reading.
- Fixed: Daikin's heat/cool capability flags sent as 0 were read as "capable".
- One Clean Auto no longer retries on Daikin's new (read-only) server.
- Hardening: errors from discovery and cloud retries are logged instead of stopping Homebridge.
- Several thermostats: names are matched loosely (case, spaces and punctuation ignored); a clear log line says how
  to pair any that still don't match; each gets its own named Outdoor accessory. New "Thermostats to ignore"
  setting (name, IP or MAC), e.g. for another home on the same account; the settings screen now also has the
  "Name in the Daikin app" field for manual addresses.
- Devices on the Daikin account that are not ONE thermostats (mini-splits) are skipped instead of showing a
  broken tile.
- Siri "set it to 72" in Auto now moves the range around 72, keeping its width (scenes still set both ends).
- Fixed: on Daikin's new server, temperatures below -15 °C (5 °F) were shown wrong; fault values are ignored.
- Fixed: °C Auto ranges could round past the gap; heat now rounds down and cool up.
- Fixed: the heat set point was capped at 86 °F; it now follows the equipment's limit (90 °F on a ONE touch).
- The Emergency Heat tile no longer disappears briefly when the connection switches between local and cloud.
- A change no longer snaps back on the tile while it is being sent.
- Rapid taps (Off, On, Off, On…) send only your last choice once the thermostat is ready, instead of every tap.
- When the thermostat answers "Too many requests", the change waits 2 s and is retried locally, instead of going
  through the cloud and pausing the Local API for 10 s.
- After a Local API outage, local control is back within about 10 s (was up to 40 s).
- On Daikin's new (read-only) server without the Local API, switches that could never act are not shown.
- A clear log line when Daikin's geofencing Away keeps a temperature change from applying.
- Indoor humidity appears with its first reading instead of showing 0 %.
- Untested on real hardware: several thermostats, mini-splits on the account, Daikin's new server, °C display,
  geofencing Away.
- Development: ESLint, Prettier and npm audit run on every change and before every publish; built against Homebridge 2.6.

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
