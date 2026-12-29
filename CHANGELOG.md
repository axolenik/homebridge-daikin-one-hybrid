# Changelog

## 0.4.4 (2026-12-28)
Fixes asked for in the Homebridge review, and more of the same kind found while testing them:
- An empty or cut-off answer from the Daikin cloud is now a failed reading. Before, a thermostat that only uses the
  cloud could be taken for another Daikin product and removed from Apple Home. A thermostat that has answered once is
  never removed for this reason, also after a restart. A broken thermostat list is an error too, not "0 thermostats".
- After a change, the plugin remembers what it just sent. Before, a second change within about two seconds (heating
  on, then a new temperature) could send the old mode again.
- Homebridge restarting while the Daikin cloud is down no longer removes the Away and Schedule switches or the
  Circulate Air speed, and no longer makes a second copy of a thermostat that was added by its address.
- Separate tiles (Circulate Air, One Clean, Emergency Heat) are found again when the plugin learns more about a
  thermostat (its MAC address or its Daikin account entry), so no second copy is made.
- An empty answer from the thermostat's Local API is a failed reading: the last values stay and nothing is sent from it.
- If the network search for thermostats cannot start (the mDNS port is taken or blocked), the plugin writes one
  warning and carries on. Before, this could stop Homebridge.

History chart:
- Every line row (temperatures, humidity, particles, chemicals) runs from the highest reading of the period at the top
  to the lowest at the bottom, with both numbers at the side. Particles and chemicals start at 0. When both would read
  the same whole number, one decimal is shown.
- The line rows have the same height (the inside temperature a taller one) and the same line thickness, with a
  divider across the full width between them.
- The set range stays inside the inside temperature row, and the humidity target is written under the row's name.
- Very bad indoor air (Daikin's levels 4 and 5) is kept and shown as "Very high".

Also:
- History keeps one more value exactly as Daikin sends it, the indoor unit's heat demand. Like the other raw values
  it stays in the history file and is shown nowhere.

## 0.4.3 (2026-12-25)
- No change in how the plugin works. This is the first version published to npm automatically from the GitHub release
  (npm trusted publishing: built and tested on GitHub, no stored token).

## 0.4.2 (2026-12-25)
- History also keeps five outdoor unit values exactly as Daikin sends them: inverter current, outdoor fan current, fan
  target, fan demand and frequency. They are for checking Daikin's power figures later. They stay in the history file on
  your Homebridge server and are shown nowhere: not on the page, not in the CSV and not in the JSON readings, because
  their units are not confirmed.

## 0.4.1 (2026-12-25)
- New: **Power** in the top bar (outdoor and indoor unit, in watts) and an **Energy** tab: kWh for the last 24 hours,
  a week, a month or a year, split by outdoor and indoor unit and by what used it. Counted from the watts Daikin reports
  about every 3 minutes and marked "Not verified": not checked against a meter, and the outdoor unit may read high at
  low speed. Only on systems whose units report power.
- New: **Equipment health** in System details: compressor speed and current, fan speed, run hours, refrigerant
  temperatures and pressures, as the units report them. No normal ranges are judged.
- Week and month tables leave out the Clean air column on systems without the air sensor.
- The particles and chemicals rows have room between them, and "% clean" sits under the row's name, so the scale
  numbers no longer run into each other.
- Daikin's placeholder numbers for sensors a system does not have are never shown as readings (tested for every value
  the plugin reads).
- Systems without Daikin's air sensor, without outdoor readings or with the local connection only: the Clean air box,
  the Air filter of the event list and the Outside row are left out instead of standing empty.
- One Clean Auto: new **Run at most** setting, 60 minutes by default. A cycle Auto started now stops after that long
  even if particles are not clean yet (before, only Daikin's own 3 hours ended it). A cycle you start yourself is left alone.
- New: **Airflow**, now and in History: what the indoor unit moves against what the outdoor unit asks for, marked normal, low
  or very low by the grades of ANSI/RESNET/ACCA Standard 310, and red when Daikin reports an airflow fault.
- History also records compressor speed and the outdoor unit's status (point at the chart, or download the CSV).
- The settings page has the same layout as the local page: what is happening now, History, System details, then the
  settings. Nothing is shown twice.
- Lines between the figures at every window width.
- History's day chart is in groups (Temperature, Humidity, System, Air, Connection), and its legend says what the
  colours of the inside line mean.
- **Particles and chemicals as lines**, with the air sensor's own numbers (Daikin's scale, no unit) in the chart, when
  you point at it and in the CSV.
- New **Connection** row: both connected, local lost, cloud lost, both lost, or nothing recorded. History now keeps
  recording while the Daikin cloud is down, with what the thermostat itself reports, and lists cloud drops.
- A recent fault from Daikin's list is named at the top and on the System details line, also when no unit reports it
  any more: a minor one for 7 days, a critical one for 30 days, and a critical one that came back within 90 days for
  90 days after the last time.
- **Fresher values while you look**: with the settings page or the local page in use, Daikin's cloud is read about every
  30 seconds instead of every 3 minutes. It stops after 5 minutes without activity, and is limited to 360 extra readings a day.
- Fixed: Quiet Mode was read the wrong way round, so a system with Quiet Mode off showed it as active. Readings already in
  History keep the old value.
- Fixed: without the local connection, changing only the mode or Circulate Air also re-saved the temperatures: it paused a
  running schedule, and while Away it saved the Away temperatures as the Home ones.
- Fixed: Reset Filter now sends the same values as the Daikin app.
- Fixed: the humidity target could push the other end of Daikin's range below 25 % or above 75 % when the thermostat keeps
  a wide gap between the two.
- Fixed, when the thermostat is read through the cloud: the highest heat and lowest cool temperatures now match the
  thermostat's own, only the modes the installer allows are offered, and a running humidifier is no longer shown as heating.
- Fixed: a value of exactly 255 (outdoor air quality, filter and service days, airflow) was treated as missing.
- Fixed: after a temperature change while Away, Apple Home keeps showing the Away temperature that is in use.
- Fixed: turning the Schedule switch off also clears a hold, as the Daikin app does.
- Fixed: "no demand" is no longer shown while the system is cooling, dehumidifying or heating.
- Fixed: the outdoor unit's status could say "Stop" for minutes while the compressor ran.
- Fixed: airflow is compared with the requested airflow only once both numbers belong to the same moment, and a slowing
  blower can no longer be marked as low airflow.
- Fixed: Quiet Mode listed the time it turns off as a quiet schedule.
- Fixed: a cloud reading that was already on its way could briefly undo a change on its tile.
- Security: the Daikin login is only ever sent to Daikin's own server (api.daikinskyport.com). Earlier versions also tried
  api.skyportcloud.com, a different company's service, when Daikin rejected a login.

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
