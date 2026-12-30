# Changelog

## 0.4.5 (2026-12-30)
Asked for in the Homebridge review:
- A thermostat that only uses the cloud, when Daikin's list of thermostats cannot be read at start, now answers
  "No Response" for reading and for writing until the list is there. Before, Apple Home was given the values saved
  before the restart, and a change was reported as done although it was sent nowhere. The list is asked again after
  30 seconds, 1 minute and 2 minutes, then every 5 minutes (before, only every 5 minutes).
  When the sign-in has to be renewed first and there is still no connection, the next try comes as soon as the
  sign-in's own wait (1, 2, then 4 minutes) is over.
- Circulate Air and Emergency Heat answer "No Response" until the thermostat's first reading. Before, they showed
  their saved state and took a change that went nowhere.
- While there is no reading of a thermostat at all (at a start, or after 10 minutes without any connection), its
  Daikin-only items answer "No Response" as well: Away, Schedule, One Clean, the filter, indoor air quality, System
  Problem, the humidity target and the Circulate Air speed. Before, they showed the saved value beside a thermostat
  on "No Response".
- The same now holds for every saved accessory (thermostat, separate tiles, Outdoor) in the seconds between
  Homebridge starting and the plugin having set its thermostat up. So right after each restart the Daikin tiles can
  show "No Response" for a few seconds, longer without a network.
- A change made while there is no reading at all (mode, temperature, Circulate Air, Emergency Heat, fan speed) fails
  with "No Response". Before, a new temperature could be taken silently.
- A value that was refused with "No Response" is announced to Apple Home as soon as it can be read again, also when
  it did not change. Before, Apple Home could keep showing Off, 0 degrees or 0 % until the value next changed.

Apple Home:
- Away: a new temperature now ends Daikin's Away, on both connections, as in the Daikin app and on the thermostat
  itself. The end you did not change comes from the saved Home temperature, never from the Away one. Before, the
  Away temperature could be saved as the Home one.
- Away: a mode or Circulate Air change alone during Away is sent through Daikin and leaves Away on. Switching Away
  off always clears a hold. "Return to the schedule" only switches the schedule on if it was on before Away.
- Scenes and Siri: a mode and a temperature in one request work in either order, and "temperature + Away on" ends
  with Away on. "Set it to 72" in Auto is sent in the thermostat's own steps (whole °F or half °C).
- After a change, the tile is drawn again from what the thermostat has, so a value that was cut to the allowed range
  no longer shows as asked. A command that needs nothing sent fails with "No Response" when there is no fresh reading.
- A change is no longer undone when the connection switches right after it: what was sent on the home network is
  also remembered for the cloud side, an older cloud reading that arrives late is dropped, and no cloud reading is
  taken in the 15 seconds after a change through Daikin.
- A thermostat on the cloud alone takes a fresh reading first when its last one is older than 10 seconds, so a change
  made in the Daikin app or at the wall since then is not put back.
- Changing the display units from Apple Home is refused as read-only (the units follow the thermostat). Before it
  was reported as done and nothing was sent.
- Emergency Heat switched on while the system was Off returns to Off when switched off, not to the last mode used.
- One Clean: a tap that Daikin does not take no longer changes or saves the Auto setting, and a tap fails with
  "No Response" before Daikin's first answer or while it cannot be reached. Two values in one request (a scene) are
  applied as one end state.
- One Clean Auto waits while the air sensor is calibrating, and the page says "Calibrating".
- System Problem is raised only for a critical fault, as in the Daikin app. A minor fault stays in the log and on
  the page. The outdoor unit's code 96 and units that are not there are not counted as faults.
- A separate dehumidifier at work shows as Idle in Apple Home (it is not the air conditioner) and as "Dehumidifier
  running" on the page, drawn on History's Dehumidify row.
- Indoor or outdoor air quality shows "Unknown" with a fault mark when Daikin's reading has none, instead of the
  last level. An Outdoor temperature or humidity tile whose value is missing answers "No Response". A new Outdoor
  accessory is made only once Daikin has sent an outdoor value, never with a made-up 0.
- Indoor air quality, One Clean, the filter and System Problem are taken away when the Daikin login is removed.
  As separate tiles they answer "No Response" whenever Daikin has not answered.
- A Circulate Air tile you named "Fan" keeps that name. No more HomeKit warnings in the log when a thermostat is
  first added.

Start-up and pairing:
- A thermostat known from before is set up with its remembered address at once, without waiting for the network
  search.
- A thermostat on the network is paired with a Daikin account entry by name only when that name is unique on both
  sides, and as "the only one on each side" only when the account has exactly one. Otherwise they stay separate and
  the log says how to pair them. A manual address with its name in the Daikin app joins the two.
- No second copy of a thermostat when the Daikin login is added later, when the Local API is switched on later, or
  when a thermostat set by host name is then found by the search.
- A saved thermostat is never removed because of what an answer looks like. A new entry of the Daikin account is
  added to Apple Home only after its first good reading, so another Daikin product (a mini-split) no longer appears
  and disappears at each start.
- "Thermostats to ignore" by IP or MAC address also leaves out the same thermostat's Daikin account entry.
- A manual address that does not answer is not made into an accessory; it is tried again every minute.
- The network search takes only announcements with an address of a home network.
- Wrong kinds of values in a hand-edited config.json (a number for the e-mail, text for a list) are left out with one
  warning instead of stopping the start. Separate tiles and Outdoor accessories whose thermostat is gone are removed.

Settings:
- Circulate Air (`features.fan`) is off for new installs. A Circulate Air tile made by an earlier version stays
  until you switch it off, and the settings screen shows it as on.
- New: Humidity gap (`humidityGap`), 5 or 10 %: the distance kept between the humidify and dehumidify targets. Not
  set, the smallest distance the thermostat reports is used (10 when it reports none), and never less than that.
- Minimum Auto gap is unchanged: not set, the thermostat's own setting is kept. The settings text says where other
  values (2 to 9 °F) are set in the Daikin app.
- `features.cloudNoResponse` (off by default) is now in the settings description and the README. With it on,
  cloud-only items also answer "No Response" before Daikin's first answer after a start.
- `localOnly`, saved by the settings screen for "Use without an account", is now in the settings description, and
  that choice is saved at once.
- Local refresh: the README and settings say that a long setting can put back a change made at the wall; 10 seconds
  is recommended.

Local page and settings screen:
- Cloud values are read about every 10 seconds while a page is in use (before, 30). Still at most 360 extra
  readings a day, back to 3 minutes after 5 minutes without activity.
- The top of the page is two groups, Local and Cloud, each with a countdown to its next update, or "lost" when that
  connection is down.
- A long status in the top bar shrinks to fit its box. Dark mode, keyboard focus and press feedback were tidied.

Daikin sign-in and request rates:
- A saved sign-in that is still good is used as it is. One that Daikin refuses is renewed first; the password is
  sent only when that is not possible.
- Every kind of sign-in failure now has a wait: no connection, 1 minute doubling to 5; a server error, to 1 hour;
  "too many requests" or a locked account, 15 minutes doubling to 2 hours; a refused password, 15 minutes doubling
  to 6 hours as before. Before, only a refused password paused sign-in.
- The waits are kept in the token file, so a restart or opening the settings screen does not send a refused
  password again. A successful "Sign in" on the settings screen clears them.
- When Daikin answers a reading with "too many requests", routine readings wait 3 minutes, doubling up to 1 hour.
- A thermostat that Daikin refuses (no longer on the account) is left alone for an hour instead of causing a new
  sign-in at every reading, and does not hold back the others.
- An e-mail address in an error text from Daikin's server is left out of the log.
- Redirects from Daikin's server are not followed. Token files of an account that is no longer set are removed.
- Odd answers are failed readings, not values: an answer without mode, room temperature and set points, and limits
  that make no sense (the usual range is used instead).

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
