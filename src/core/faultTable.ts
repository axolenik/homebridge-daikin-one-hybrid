// Daikin ONE fault codes for unitary systems ("ClimateTalk" codes), from Daikin's published table:
// https://airintelligence.com/daikinone/ErrorCodes-Unitary.htm (sheets Thermostat, EEV Coil, AHU, Furnace,
// 2-Stage AC, AC_HP). Generated; text kept as Daikin wrote it. Entry: [dealer message, homeowner message,
// alarm status, possible causes, corrective actions]. Codes are hex; the cloud stores them as decimal numbers.
export type FaultEntry = [string, string, string, string[], string[]];
export const DAIKIN_FAULTS: Record<string, Record<string, FaultEntry[]>> = {
  Thermostat: {
    '02': [
      [
        'Thermostat internal communication error',
        'Internal hardware error',
        'critical',
        ['ClimateTalk coprocessor was not anle to start.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '03': [
      [
        'Thermostat internal communication error',
        'Communication error',
        'critical',
        ['ClimateTalk coprocessor did not respond to commands.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '04': [
      [
        'Thermostat software upgrade error',
        'Communication error',
        'critical',
        ['ClimateTalk firmware was not able to upgrade.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '05': [
      [
        'Thermostat internal communication error',
        'Communication error',
        'minor',
        ['ClimateTalk communication errors.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '06': [
      [
        'Piezo speaker hardware error',
        'Internal hardware error',
        'minor',
        ['Piezo driver could not start due to hardware error.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '07': [
      [
        'LED hardware error',
        'Internal hardware error',
        'minor',
        ['LED driver could not start due to hardware issue.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '08': [
      [
        'Thermostat software upgrade error',
        'Communication error',
        'minor',
        ['OTA download signature is wrong, reverting back to previous firmware.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '09': [
      [
        'Thermostat software upgrade error',
        'Communication error',
        'minor',
        ['OTA upgrade failed.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '0A': [
      [
        'Proximity sensor hardware error',
        'Internal hardware error',
        'minor',
        ['Proximity sensor driver could not start due to hardware issue.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '0B': [
      [
        'Temperature/Humidity sensor hardware error',
        'Internal hardware error',
        'critical',
        ['Temp/Hum sensor driver could not start due to hardware issue.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '0C': [
      [
        'Temperature/Humidity sensor hardware error',
        'Internal hardware error',
        'critical',
        ['Temperature sensor failed during operation.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '0D': [
      [
        'Temperature/Humidity sensor hardware error',
        'Internal hardware error',
        'critical',
        ['Humidity sensor failed during operation.'],
        [
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
          'Replace thermostat if needed',
        ],
      ],
    ],
    '0E': [
      [
        'Wi-Fi hardware error',
        'Internal hardware error',
        'minor',
        ['WIFI driver could not start due to hardware issue.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option1)',
        ],
      ],
    ],
    '0F': [
      [
        'Wi-Fi hardware error',
        'Communication error',
        'minor',
        ['WIFI driver communication issue.'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option1)',
        ],
      ],
    ],
    '10': [
      [
        'Thermostat reboot',
        'Communication error',
        'minor',
        ['Loss of power to system.', 'Thermostat software update(OTA).', 'Manual reboot of thermostat.'],
        ['No action needed.'],
      ],
    ],
    '12': [
      [
        'One Net hardware error',
        'Sensor error',
        'minor',
        ['One Net radio failure during operation'],
        [
          'Check for proper 24 VAC powering thermostat.',
          'Conduct a warm start of the thermostat.',
          'Call Daikin support at 1-855-DAIKIN1(option1)',
        ],
      ],
    ],
    '13': [
      [
        'Wireless temp/hum sensor [name] battery critically low',
        'Sensor error',
        'critical',
        ['Low battery level in RHT sensor'],
        ['Replace RHT sensor battery'],
      ],
    ],
    '14': [
      [
        'Wireless temp/hum sensor [name] offline for 15 minutes',
        'Sensor error',
        'minor',
        [
          'Low battery level in RHT sensor',
          'RHT sensor is too far from the thermostat or has interference in between.',
        ],
        [
          'Replace RHT sensor battery',
          'Move RHT sensor to a new location closer to the thermostat or with less interference in between.',
        ],
      ],
    ],
    '15': [
      [
        'Wireless temp/hum sensor [name] offline for 1 hour',
        'Sensor error',
        'critical',
        [
          'Low battery level in RHT sensor',
          'RHT sensor is too far from the thermostat or has interference in between.',
        ],
        [
          'Replace RHT sensor battery',
          'Move RHT sensor to a new location closer to the thermostat or with less interference in between.',
        ],
      ],
    ],
    '1E': [
      [
        'Heat Pump communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '1F': [
      [
        'Air Conditioner communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, shorted, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '20': [
      [
        'EEV Coil communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '21': [
      [
        'Air Handler communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '22': [
      [
        'Furnace communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '25': [
      [
        'Zone board communication loss',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the zone board.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '31': [
      [
        'Additional zone thermostat 1 disconnected--[ZoneInt1deviceName, ZoneInt1deviceNameCustom]',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the thermostat.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '32': [
      [
        'Additional zone thermostat 2 disconnected--[ZoneInt2deviceName, ZoneInt2deviceNameCustom]',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the thermostat.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '33': [
      [
        'Additional zone thermostat 3 disconnected--[ZoneInt3deviceName, ZoneInt3deviceNameCustom]',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the thermostat.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '34': [
      [
        'Additional zone thermostat 4 disconnected--[ZoneInt4deviceName, ZoneInt4deviceNameCustom]',
        'Communication error',
        'minor or critical',
        ['data1 and data2 could be reversed', 'loss of power to the thermostat.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '35': [
      [
        'Additional zone thermostat 5 disconnected--[ZoneInt5deviceName, ZoneInt5deviceNameCustom]',
        'Communication error',
        'minor or critical',
        ['data1 and data2 could be reversed', 'loss of power to the thermostat.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '36': [
      [
        'No primary thermostat detected',
        'Communication error',
        'minor or critical',
        [
          'No Primary Zone thermostat has been selected',
          'loss of power to the Primary Zone thermostat.',
          'Loose, cut, or broken wire to Primary Zone thermostat.',
        ],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '51': [
      [
        'No ClimateTalk equipment discovered on network',
        'Communication error',
        'critical',
        ['data1 and data2 could be reversed', 'loss of power to the unit.', 'Loose, cut, or broken wire.'],
        [
          'Check polarity of Data1 and Data2.',
          'Check for any blown fuses or tripped breakers.',
          'Check for loose terminations, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN1(option 1)',
        ],
      ],
    ],
    '77': [
      [
        'Thermostat communication loss during startup & operation',
        'Communication error',
        'critical',
        [
          'Incorrect wiring between indoor unit and thermostat.',
          'Thermostat failure.',
          'Power interruption (low voltage).',
        ],
        [
          'Check polarity of Data1 and Data2.',
          'Check for loose, shorted or broken wires.',
          'Call Daikin support at 1-855-DAIKIN',
        ],
      ],
    ],
    '88': [
      [
        'primary thermostat address assignment error',
        'Communication error',
        'critical',
        [
          'Primary zone thermostat did not get priority address 0x01 due to: - thermostats swapped - thermostat roles changed',
        ],
        ['Restart system.', 'Call Daikin support at 1-855-DAIKIN'],
      ],
    ],
    '89': [
      [
        'additional thermostat address assignment error',
        'Communication error',
        'critical',
        [
          'Additional Zone Thermostat got priority address 0x01 due to: - thermostats swapped - thermostat roles changed',
        ],
        ['Restart system.', 'Call Daikin support at 1-855-DAIKIN'],
      ],
    ],
  },
  AHU: {
    A0: [['A2L refrigerant leakage alarm', 'System error', 'critical', [], []]],
    A1: [['A2L sensor internal alarm', 'System error', 'critical', [], []]],
    A2: [['A2L relay alarm', 'System error', 'critical', [], []]],
    AF: [['A2L sensor communication alarm', 'System error', 'critical', [], []]],
    B0: [
      [
        'Blower motor not running',
        'Fan Failure error',
        'critical',
        [
          'Loose wiring connection at circulator motor power leads or circulator motor power leads disconnected.',
          'Failed circulator blower motor.',
        ],
        ['Tighten or correct wiring connection.', 'Check circulator blower motor. Replace if necessary.'],
      ],
    ],
    B1: [
      [
        'Blower motor communication error',
        'Fan Failure error',
        'critical',
        [
          'Loose wiring connection at circulator motor control leads.',
          'Failed circulator blower motor.',
          'Failed integrated control module.',
        ],
        [
          'Tighten or correct wiring connection.',
          'Check circulator blower motor. Replace if necessary.',
          'Check integrated control module. Replace if necessary.',
        ],
      ],
    ],
    B2: [
      [
        'Blower motor horse power mismatch',
        'Fan Failure error',
        'critical',
        [
          'Incorrect circulator blower motor in air handler blower.',
          'Incorrect shared data set in integrated control module.',
        ],
        [
          'Verify circulator blower motor horsepower is the same specified for the specific air handler blower model. Replace if necessary.',
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card if required.',
        ],
      ],
    ],
    B3: [
      [
        'Blower motor is operating in a power, temperature, or speed limiting condition',
        'Fan Failure error',
        'minor',
        [
          'Fan/motor obstruction or blocked filters.',
          'Power interruption (low voltage).',
          'Incorrect Wiring.',
          'Blockage in the airflow (ductwork) or ductwork undersized.',
        ],
        [
          'Check for obstruction on the fan/motor/ductwork, clean filters.',
          'Verify the input voltage at the motor.',
          'Check wiring.',
          'Replace motor.',
        ],
      ],
    ],
    B4: [
      [
        'Blower motor current trip or lost rotor position',
        'Fan Failure error',
        'critical',
        [
          'Abnormal motor loading, sudden change in speed or torque, sudden blockage of air handler blower/coil air inlet or outlet.',
          'High loading conditions, blocked filters, very restrictive ductwork, blockage of air handler blower/coil air inlet or outlet.',
        ],
        [
          'Check filters, filter grills/registers, duct system, and air handler blower/coil air inlet/outlet for blockages.',
        ],
      ],
    ],
    B5: [
      [
        'Blower motor locked rotor',
        'Fan Failure error',
        'critical',
        [
          'Obstruction in circulator blower housing.',
          'Seized circulator blower motor bearings.',
          'Failed circulator blower motor.',
        ],
        [
          'Check circulator blower for obstructions. Remove and repair/replace wheel/motor if necessary.',
          'Check circulator blower motor shaft rotation and motor. Replace if necessary.',
        ],
      ],
    ],
    B6: [
      [
        'Blower motor voltage or temperature trip',
        'Fan Failure error',
        'critical',
        [
          'High AC line voltage to air handler blower.',
          'Low AC line voltage to air handler blower.',
          'High ambient temperatures.',
        ],
        [
          'Check power to air handler blower. Verify line voltage to blower is within the range specified on the air handler blower rating plate.',
          'See "Installation Instructions" for installation requirements.',
        ],
      ],
    ],
    B7: [
      [
        'ID blower motor does not have the required parameters to function',
        'Fan Failure error',
        'critical',
        ['Error with integrated control module.', 'Motor has locked rotor condition.'],
        [
          'Check integrated control module. Verify control is populated with correct shared data set. See data errors above for details.',
          'Check for locked rotor condition (see error code above for details).',
        ],
      ],
    ],
    B9: [
      [
        'Low indoor airflow (without electric heat mode)',
        'Fan Failure error',
        'minor',
        ['Blocked filters.', 'Restrictive ductwork.', 'Undersized ductwork.'],
        [
          'Check filters for blockage. Clean filters or remove obstruction.',
          'Check ductwork for blockage. Remove obstruction. Verify all registers are fully open.',
          'Verify ductwork is appropriately sized for system. Resize/replace ductwork if necessary.',
        ],
      ],
    ],
    D0: [
      [
        'No shared data on network',
        'System error',
        'critical',
        ['Air handler blower does not contain any shared data.'],
        ['Populate shared data set using memory card.'],
      ],
    ],
    D1: [
      [
        'Incorrect shared data on network',
        'System error',
        'critical',
        ['Air handler blower does not contain an appropriate shared data set.'],
        ['Populate correct shared data set using memory card.'],
      ],
    ],
    D4: [
      [
        'Invalid memory card data',
        'System error',
        'critical',
        ['Shared data set on memory card has been rejected by integrated control module.'],
        [
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card if required.',
        ],
      ],
    ],
    EB: [
      [
        'Heater kit called when no heater kit (fan may blow cold air)',
        'System error',
        'minor',
        ['No heater kit selected.'],
        [
          'Select the valid heater kit on thermostat.',
          'Valid dip switch selection (heater kit selection out of range of the unit configuration).',
        ],
      ],
    ],
    EC: [
      [
        'Heater kit is too small or mismatched',
        'System error',
        'minor',
        [
          'Heater kit selected via dipswitches is too small for heater kits in shared data set.',
          "Heater kit selected via dipswitches doesn't match heater kits in shared data set.",
        ],
        [
          'Verify electric heat dipswitch settings.',
          'Verify the installed electric heater is valid for the air handler blower. Check nameplate or Specification Sheet applicable to your model* for allowable heater kit(s).',
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card if required.',
        ],
      ],
      [
        'Heater kit selected is too large',
        'System error',
        'critical',
        ['Heater kit selected via dipswitches is too large for heater kits in shared data set.'],
        [
          'Verify electric heat dipswitch settings.',
          'Verify the installed electric heater is valid for the air handler blower. Check nameplate or Specification Sheet applicable to your model* for allowable heater kit(s).',
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card if required.',
        ],
      ],
    ],
    ED: [
      [
        'Heater kit dip switches not set correctly',
        'System error',
        'critical',
        ['Invalid heater kit selected.'],
        ['Set correct dip switches.'],
      ],
    ],
    EE: [
      [
        'Internal fault (incorrect PCB operation)',
        'System error',
        'critical',
        [
          'Manual disconnect switch OFF or 24 volt wire improperly connected or loose.',
          'Blown fuse or circuit breaker.',
          'Integrated control module has an internal fault.',
        ],
        [
          'Assure 208/230 volt and 24 volt power to air handler blower and integrated control module.',
          'Check integrated control module fuse (3A). Replace if necessary.',
          'Check for possible shorts in 208/230 volt and 24 volt circuits. Repair as necessary.',
          'Replace bad integrated control module.',
        ],
      ],
    ],
    EF: [
      [
        'Auxiliary contacts open',
        'System error',
        'critical',
        ['High water level in the evaporation coil.'],
        ['Check overflow pan and service.'],
      ],
    ],
    E5: [
      [
        'Blown fuse on PCB',
        'System error',
        'critical',
        ['Fuse (F1U) is blown.', 'Connector TB10 is open.'],
        ['Replace fuse.', 'Check wiring to AUX alarm, heater kit, communication connection.'],
      ],
    ],
    '70': [
      [
        'EEV open circuit( incorrect wiring or not connected)',
        'System error',
        'critical',
        ['Indoor EEV coil not connected.', 'Incorrect wiring to EEV.'],
        [
          'Check indoor EEV coil connection (PCB and junction connector).',
          'Replace EEV coil.',
          'Check the resistance value of EEV coil (refer to service manual).',
          'Replace the control board.',
        ],
      ],
    ],
    '73': [
      [
        'Liquid side temperature fault',
        'Sensor error',
        'critical',
        [
          'Open (or) short circuit of the liquid thermistor (X5A).',
          'Liquid thermistor reading incorrect or values outside normal range.',
        ],
        [
          'Check the connection to the liquid thermistor (PCB and junction connector).',
          'Check the resistance value of the thermistor (refer to service manual).',
          'Replace thermistor.',
          'Replace the control board.',
        ],
      ],
    ],
    '74': [
      [
        'Gas side temperature fault',
        'Sensor error',
        'critical',
        [
          'Open (or) short circuit of the gas thermistor (X5A).',
          'Gas thermistor reading incorrect or values outside normal range.',
        ],
        [
          'Check the connection to the gas thermistor (PCB and junction connector).',
          'Check the resistance value of the thermistor (refer to service manual).',
          'Replace thermistor.',
          'Replace the control board.',
        ],
      ],
    ],
    '75': [
      [
        'Pressure sensor fault',
        'Pressure error',
        'critical',
        [
          'Open (or) short circuit of the pressure sensor (X15A).',
          'Pressure sensor reading incorrect or values outside normal range.',
        ],
        [
          'Check the connection to pressure sensor (PCB and junction connector).',
          'Check the output voltage of the pressure sensor (refer to service manual).',
          'Replace pressure sensor.',
          'Replace the control board.',
        ],
      ],
    ],
    '77': [
      [
        'Thermostat communication loss during startup & operation',
        'Communication error',
        'critical',
        [
          'Incorrect wiring between ID unit and thermostat.',
          'Thermostat failure.',
          'Power interruption (low voltage).',
        ],
        [
          'Check for thermostat and indoor unit wiring.',
          'Verify the input voltage of the pressure sensor (refer to service manual).',
          'Replace pressure sensor. Replace the control board.',
        ],
      ],
    ],
    '9B': [
      [
        'Low indoor airflow (with electric heat mode)',
        'Fan Failure error',
        'critical',
        [
          'Fan/motor obstruction or blocked filters.',
          'Restrictive ductwork or ductwork undersized.',
          'ID motor failure.',
          'Combination mistake outdoor unit and indoor unit.',
        ],
        [
          'Check for obstruction on the fan/motor.',
          'Check ductwork/filter for blockage, clean filters.',
          'Remove obstruction. Verify all registers are fully open.',
          'Check the connections and the rotation of the motor.',
          'Verify the input voltage at the motor.',
          'Verify ductwork is appropriately sized for system. Resize/replace ductwork if needed.',
          'Replace motor',
        ],
      ],
    ],
  },
  EEV: {
    D0: [
      [
        'EEV Data not on network',
        'system error',
        'critical',
        ['No shared data on the network.'],
        ['Populate shared data set using memory card.'],
      ],
    ],
    D4: [
      [
        'EEV Invalid memory card data',
        'system error',
        'critical',
        ['Wrong memory card data.'],
        ['Replace circuit board.', 'Rewrite data using the correct memory card.'],
      ],
    ],
    '70': [
      [
        'EEV open circuit( incorrect wiring or not connected)',
        'system error',
        'critical',
        ['Indoor EEV coil not connected.', 'Incorrect wiring to EEV.'],
        [
          'Check indoor EEV coil connection (PCB and junction connector).',
          'Replace EEV coil.',
          'Check the resistance value of EEV coil (refer to service manual).',
          'Replace the control board.',
        ],
      ],
    ],
    '73': [
      [
        'Liquid side temperature fault',
        'Sensor error',
        'critical',
        [
          'Open or short circuit of the liquid thermistor (X5A).',
          'Liquid thermistor reading incorrect values or values outside the normal range.',
        ],
        [
          'Check the connection to liquid thermistor (PCB and junction connector).',
          'Check the resistance value of the thermistor (refer to service manual).',
          'Replace thermistor',
          'Replace the control board.',
        ],
      ],
    ],
    '74': [
      [
        'Gas side temperature fault',
        'Sensor error',
        'critical',
        [
          'Open or short circuit of the gas thermistor (X5A).',
          'Gas thermistor reading incorrect values or values outside the normal range.',
        ],
        [
          'Check the connection to gas thermistor (PCB and junction connector).',
          'Check the resistance value of the thermistor (refer to service manual).',
          'Replace thermistor.',
          'Replace the control board.',
        ],
      ],
    ],
    '75': [
      [
        'Pressure sensor fault',
        'Pressure error',
        'critical',
        [
          'Open or short circuit of the pressure sensor (X15A).',
          'Pressure sensor reading incorrect values or values outside the normal range.',
        ],
        [
          'Check the connection to pressure sensor (PCB and junction connector).',
          'Check the output voltage of the pressure sensor (refer to service manual).',
          'Replace pressure sensor.',
          'Replace the control board.',
        ],
      ],
    ],
    '76': [
      [
        'Equipment communication loss during operation',
        'Communication error',
        'critical',
        [
          'Open communication circuit.',
          'Incorrect wiring between outdoor unit, gas furnace, or modular blower.',
          'No power supply to outdoor unit, gas furnace, or modular blower.',
        ],
        [
          'Check for cased coil and other unit wiring.',
          'Replace the control board.',
          'Check the power supply to outdoor unit, gas furnace, or modular blower.',
        ],
      ],
    ],
    '77': [
      [
        'Thermostat communication loss during startup & operation',
        'Communication error',
        'critical',
        [
          'Incorrect wiring between indoor unit and thermostat. The system may have the communication error without error code 77 on the indoor PCB. Follow system troubleshooting in installation manual.',
          'Thermostat failure.',
          'Power interruption (low voltage).',
        ],
        [
          'Check for thermostat and indoor unit wiring.',
          'Verify the input voltage at the indoor unit and thermostat. After recovering the system with power supply, TSTAT ID NO COM will continue to be displayed on the thermostat for 2 minutes. The error code will be cleared automatically.',
          'Replace control board or thermostat.',
          'Press "LEARN" button on PCB for more than 5 seconds to reestablish network.',
        ],
      ],
    ],
    '78': [
      [
        'Equipment communication loss during startup',
        'Communication error',
        'critical',
        [
          'Open communication circuit.',
          'Incorrect wiring between outdoor unit, gas furnace, or modular blower.',
          'No power supply to outdoor unit, gas furnace, or modular blower.',
        ],
        [
          'Check for cased coil and other unit wiring.',
          'Replace the control board.',
          'Check the power supply to outdoor unit, gas furnace, or modular blower.',
        ],
      ],
    ],
  },
  furnace: {
    B0: [
      [
        'Blower motor not running',
        'Fan Failure',
        'critical',
        [
          'Loose wiring connection at circulator motor power leads or circulator power leads disconnected.',
          'Open circuit in inductor or loose wiring connection at inductor(3/4 Hp & 1 Hp models only).',
          'Failed circulator blower motor.',
        ],
        [
          'Tighten or correct wiring connection',
          'Verify continuous circuit through inductor. Replace if open or short circuit.',
          'Check circulator blower motor. Replace if necessary.',
        ],
      ],
    ],
    B1: [
      [
        'Blower communication error',
        'Communication Error',
        'critical',
        [
          'Loose wiring connection at circulator motor control leads.',
          'Failed circulator blower motor.',
          'Failed integrated control module.',
        ],
        [
          'Tighten or correct wiring connection.',
          'Check circulator blower motor. Replace if necessary.',
          'Check circulator integrated control module. Replace if necessary',
        ],
      ],
    ],
    B2: [
      [
        'Blower motor HP mismatch',
        'Fan Failure',
        'critical',
        ['Incorrect circulator blower motor in furnace.', 'Incorrect shared data set in integrated control module.'],
        [
          'Verify circulator blower if motor horse power is the same specified for the specific furnace model. Replace if necessary.',
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card if required.',
        ],
      ],
    ],
    B3: [
      [
        'Blower motor is operating in a power, temperature, or speed limiting condition',
        'Fan Failure',
        'critical',
        ['Blocked filters.', 'Restrictive ductwork.', 'Undersized ductwork.', 'High ambient temperatures.'],
        [
          'Check filters for blockage. Clean filters or remove obstructions.',
          'Check ductwork for blockage. Remove obstruction. Verify all registers are fully open.',
          'Verify ductwork is appropriately sized for system. Resize/replace ductwork if necessary.',
          'See "III. Product Description" and "IV. Location Requirements & Considerations" furnace installation requirements.',
        ],
      ],
    ],
    B4: [
      [
        'Blower motor current trip or lost rotor position',
        'Fan Failure',
        'critical',
        ['Abnormal motor loading, sudden change in speed or torque, sudden blockage of furnace air inlet or outlet.'],
        ['Check filters, filter grills/registers, duct system, and furnace air inlet/outlet for blockages.'],
      ],
    ],
    B5: [
      [
        'Blower motor locked rotor',
        'Fan Failure',
        'critical',
        [
          'Obstruction in circulator blowing housing',
          'Seized circular blower motor bearings',
          'Failed circular blower motor',
        ],
        [
          'Check circulator blower for obstructions. Remove and repair/replace wheel/motor if necessary.',
          'Check circular blower motor shaft rotation and motor. Replace motor if necessary.',
        ],
      ],
    ],
    B6: [
      [
        'Voltage or temperature trip',
        'System error',
        'critical',
        ['High AC line voltage to furnace', 'Low AC line voltage to furnace', 'High ambient temperatures'],
        [
          'Check power to furnace. Verify line voltage to furnace is within the range specified on the furnace rating plate.',
          'See"III. Product Description" and "IV. Location Requirements & Considerations" furnace installation requirements.',
        ],
      ],
    ],
    B7: [
      [
        'Incomplete parameters sent to motor',
        'System error',
        'critical',
        ['Error with integrated control module', 'Motor has a locked rotor condition'],
        [
          'Check integrated control module. Verify control is populated with correct shared data set. See data errors above for details.',
          'Check for locked rotor condition (see error code above for details).',
        ],
      ],
    ],
    B9: [
      [
        'Low indoor airflow',
        'Fan Failure error',
        'minor',
        ['Blocked filters', 'Restrictive ductwork', 'Undersized ductwork'],
        [
          'Check filter for blockage. Clean filters or remove obstructions.',
          'Check ductwork for blockage. Remove obstructions. Verify all registers are fully open.',
          'Verity ductwork is appropriately sized for system. Resize/replace ductwork if necessary',
        ],
      ],
    ],
    BF: [['Inducer Communication Alarm', 'System error', 'critical', [], []]],
    C0: [['Unit Missing', 'System error', 'critical', [], []]],
    C1: [['ClimateTalk Network Communication Alarm', 'System error', 'critical', [], []]],
    C2: [['Unrecognized Command', 'System error', 'critical', [], []]],
    C3: [['Unrecognized Data ID', 'System error', 'critical', [], []]],
    C4: [['Invalid DataAC Downloaded Shared Data', 'System error', 'critical', [], []]],
    C5: [['Invalid Downloaded Firmware', 'System error', 'critical', [], []]],
    D0: [
      [
        'Data not yet on network',
        'System error',
        'critical',
        ['Furnace does not contain any shared data'],
        ['Populate shared data set using memory card'],
      ],
    ],
    D1: [
      [
        'invalid data on network',
        'System error',
        'critical',
        [
          'Air conditioner is wired as part of a communicating system and integrated control module does contain any shared data',
        ],
        ['Replace control board if necessary'],
      ],
    ],
    D2: [['Invalid system combination', 'System error', 'critical', [], []]],
    D4: [
      [
        'Invalid memory card data',
        'System error',
        'critical',
        ['Shared data set on memory card has been rejected by integrated control module'],
        [
          'Verify shared data set is correct for the specific model. Re-populate data using correct memory card is required.',
        ],
      ],
    ],
    D5: [['No Cooling Unit Installed', 'System error', 'minor', [], []]],
    D6: [['No De-Humidifier Installed', 'System error', 'minor', [], []]],
    D7: [['Wrong Legacy T-Stat Setup Alarm', 'System error', 'minor', [], []]],
    E0: [
      [
        'Lockout due to excessive ignition attempts',
        'System error',
        'critical',
        [
          'Failure to establish flame. Cause may be no gas to burners, front cover pressure switch stuck open, bad igniter or igniter alignment, improper orifices, or coated/oxidized or improperly connected flame sensor.',
          'Loss of flame after establishment. Cause may be interrupted gas supply, lazy burner flames (improper gas pressure or restriction in fuel and/or combustion air piping), front cover pressure switch opening, or improper induced draft blower performance.',
        ],
        [
          'Locate and correct gas interruption.',
          'Check front cover pressure switch operation (hose, wiring, contact operation). Correct if necessary.',
          'Replace or realign igniter.',
          'Check flame sensor signal. Clean sensor if coated and/or oxidized.',
          'Check fuel piping for blockage, proper length, elbows, and termination.',
          'Verify proper induced draft blower performance.',
        ],
      ],
    ],
    E1: [
      [
        'Low stage pressure switch closed at start of heating',
        'Pressure error',
        'critical',
        ['Low stage pressure switch contacts sticking.', 'Shorts in pressure switch circuit wiring.'],
        ['Preplace low stage pressure switch.', 'Repair short in wiring.'],
      ],
    ],
    E2: [
      [
        'Low stage pressure switch open during heating',
        'Pressure error',
        'critical',
        [
          'Pressure switch hose blocked, pinched, or connected improperly.',
          'Blocked flue and/or inlet air pipe, blocked drain system or weak induced draft blower.',
          'Incorrect pressure switch set point or malfunctioning switch contacts.',
          'Loose or improperly connected wiring.',
        ],
        [
          'Inspect pressure switch hose. Repair/replace if necessary.',
          'Inspect flue and/or inlet air piping for blockage, proper length, elbows, and termination. Check drain system. Correct as necessary.',
          'Correct pressure switch set point or contact motion.',
          'Tighten or correct wiring connection.',
        ],
      ],
    ],
    E3: [
      [
        'Open high limit switch',
        'System error',
        'critical',
        [
          'Insufficient conditioned air over the heat exchanger. Blocked filters, restrictive ductwork, improper circulator blower speed, or failed circulator blower motor.',
          'Flame rollout.',
          'Misaligned burners, blocked fuel and/or air inlet pipe, or failed induced draft blower.',
          'Loose or improperly connected wiring.',
        ],
        [
          'Check filters and ductwork for blockage. Clean filters or remove obstruction.',
          'Check circulator blower speed and performance. Correct speed or replace blower motor if necessary.',
          'Check burners for proper alignment.',
          'Check fuel and air inlet piping for blockage, proper length, elbows, and termination. Correct if necessary.',
          'Check induced draft blower for proper performance. Replace if necessary.',
          'Tighten or correct wiring connection.',
        ],
      ],
    ],
    E4: [
      [
        'Flame detected when no flame should be present',
        'System error',
        'critical',
        ['Short to ground in flame sensor circuit.', 'Lingering burner flame.', 'Slow closing gas valve.'],
        [
          'Correct short at flame sensor or in flame sensor wiring.',
          'Check for lingering flame.',
          'Verify proper operation of gas valve.',
        ],
      ],
    ],
    E5: [
      [
        'Blown fuse on PCB',
        'System error',
        'critical',
        ['Short in low voltage wiring.'],
        ['Locate and correct short in low voltage wiring.'],
      ],
    ],
    E6: [
      [
        'Low flame signal',
        'System error',
        'critical',
        [
          'Flame sensor is coated/oxidized.',
          'Flame sensor incorrectly positioned in burner flame.',
          'Lazy burner flame due to improper gas pressure or combustion sir.',
        ],
        [
          'Clean flame sensor if coated/oxidized.',
          'Check inlet air piping for blockage, proper length, elbows. And termination.',
          'Compare current gas pressure to rating plate. Adjust if needed.',
          'Inspect for proper sensor alignment.',
        ],
      ],
    ],
    E7: [
      [
        'Igniter fault or improper grounding',
        'System error',
        'critical',
        [
          'Improperly connected igniter.',
          'Shorted igniter.',
          'Poor unit ground.',
          'Igniter relay fault on integrated control module.',
        ],
        [
          'Check and connect wiring from integrated control module to igniter.',
          'Replace shorted igniter.',
          'Check & correct unit ground wiring.',
          'Check igniter output from control. Replace if necessary.',
        ],
      ],
    ],
    E8: [
      [
        'High stage pressure switch stuck closed',
        'Pressure error',
        'critical',
        ['High stage pressure switch contacts sticking.', 'Shorts in pressure switch circuit wiring.'],
        ['Replace high stage pressure switch.', 'Repair short in wiring.'],
      ],
    ],
    E9: [
      [
        'High stage pressure switch stuck open',
        'Pressure error',
        'critical',
        [
          'Pressure switch hose blocked, pinched, or connected improperly.',
          'Blocked flue and/or inlet air pipe, blocked drain system or weak induced draft blower.',
          'Incorrect pressure switch set point or malfunctioning switch contacts.',
          'Loose or improperly connected wiring.',
        ],
        [
          'Inspect pressure switch hose. Repair/replace if necessary.',
          'Inspect flue and/or inlet air piping for blockage, proper length, elbows, and termination. Check drain system. Correct as necessary.',
          'Correct pressure switch set point or contact motion.',
          'Tighten or correct wiring connection.',
        ],
      ],
    ],
    EA: [
      [
        'Reversed 115VAC polarity',
        'System error',
        'critical',
        ['Polarity of 115 volt AC power to furnace or integrated module is reversed.', 'Poor unit ground.'],
        [
          'Review wiring diagram to correct polarity.',
          'Verify proper ground. Correct if necessary.',
          'Check and correct wiring.',
        ],
      ],
    ],
    EB: [['Internal Gas Valve Error', 'System error', 'critical', [], []]],
    EC: [
      ['External Gas Valve Error', 'System error', 'critical', [], []],
      [
        'Inducer motor current fault',
        'System error',
        'critical',
        ['Lingering Inducer motor overcurrent detected.'],
        [
          'Reset system power and verify inducer is running properly.',
          'Replace inducer or integrated control module, if necessary.',
        ],
      ],
    ],
    ED: [
      [
        'Flame rollout switch is open',
        'System error',
        'critical',
        [
          'Orifice plate out of position.',
          'Blocked heat exchanger.',
          'Burners out of alignment.',
          'Defective heat exchanger.',
        ],
        [
          'Line up orifice plate.',
          'Remove blockage from heat exchanger.',
          'Line up burners.',
          'Check for flame disturbance on roll out when burner comes on.',
        ],
      ],
    ],
    EE: [['Internal Control Fault', 'System error', 'critical', [], []]],
    EF: [
      [
        'Auxiliary input open',
        'System error',
        'critical',
        ['High water level in the evaporation coil.'],
        ['Check overflow pan and service.'],
      ],
    ],
    '10': [['Grounding Error', 'System error', 'critical', [], []]],
    '11': [['Rollout Switch Open', 'System error', 'critical', [], []]],
    '12': [['Redundant Relay Open Alarm', 'System error', 'critical', [], []]],
    '13': [['Redundant Relay Stuck Close Alarm', 'System error', 'critical', [], []]],
    '14': [['Read or Write to External Flash Fails', 'System error', 'critical', [], []]],
    '15': [['RAT Sensor Open', 'Sensor error', 'minor', [], []]],
    '16': [['RAT Sensor Short', 'Sensor error', 'minor', [], []]],
    '17': [['SAT Sensor Open', 'Sensor error', 'minor', [], []]],
    '18': [['SAT Sensor Short', 'Sensor error', 'minor', [], []]],
    '19': [['Board Temperature Sensor Open', 'System error', 'minor', [], []]],
    '1A': [['Board Temperature Sensor Short', 'System error', 'minor', [], []]],
    '1B': [['APS Refence Error', 'System error', 'critical', [], []]],
    '1C': [['APS Null Error', 'System error', 'critical', [], []]],
    '1D': [['APS Span Error', 'System error', 'critical', [], []]],
    '1E': [['APS Pressure Error', 'System error', 'critical', [], []]],
    '1F': [['APS Input Error', 'System error', 'critical', [], []]],
    '76': [['Equipment communication loss', 'Communication Error', 'critical', [], []]],
    '77': [['Thermostat communication loss', 'Communication Error', 'critical', [], []]],
    '78': [['Need to connect outdoor unit', 'System Error', 'critical', [], []]],
  },
  '2-Stage AC': {
    '01': [
      [
        'Low side fault',
        'Pressure error',
        'minor',
        [
          'Low refrigerant charge.',
          'Restriction in liquid line.',
          'Indoor blower motor failure.',
          'Indoor thermostat set extremely low.',
        ],
        [
          'Verify refrigerant charge; adjust as needed.',
          'Check for restricted liquid line; repair/replace as needed.',
          'Check indoor blower motor; repair/replace as needed.',
          'Check indoor thermostat setting.',
        ],
      ],
      [
        'Low pressure cut out trip/lockout(3 trips)',
        'Pressure error',
        'critical',
        [
          'Low refrigerant charge.',
          'Restriction in liquid line.',
          'Indoor blower motor failure.',
          'Indoor thermostat set extremely low.',
        ],
        [
          'Verify refrigerant charge; adjust as needed.',
          'Check for restricted liquid line; repair/replace as needed.',
          'Check indoor blower motor; repair/replace as needed.',
          'Check low pressure switch; repair/replace as needed.',
          'Check indoor thermostat setting.',
        ],
      ],
    ],
    '02': [
      [
        'High side fault',
        'Pressure error',
        'minor',
        ['Blocked condenser coil.', 'Outdoor fan not running.'],
        [
          'Check and clean condenser coil.',
          'Check outdoor fan motor; repair/replace as needed.',
          'Check outdoor fan motor wiring; repair/replace as needed.',
          'Check outdoor fan motor capacitor; repair/replace as needed.',
        ],
      ],
      [
        'High pressure cut out/lockout(3 trips)',
        'Pressure error',
        'critical',
        ['Blocked condenser coil.', 'Outdoor fan not running.'],
        [
          'Check and clean condenser coil.',
          'Check outdoor fan motor; repair/replace as needed.',
          'Check outdoor fan motor wiring; repair/replace as needed.',
          'Check outdoor fan motor capacitor; repair/replace as needed.',
        ],
      ],
    ],
    '03': [
      [
        'Compressor short cycling',
        'System error',
        'minor',
        ['Intermittent thermostat demand.', 'Faulty compressor relay.'],
        [
          'Check thermostat and thermostat wiring; repair/replace as needed.',
          'Check compressor relay operation; replace as needed.',
        ],
      ],
    ],
    '04': [
      [
        'Locked rotor',
        'System error',
        'critical',
        [
          'Compressor bearings are seized.',
          'Failed compressor run capacitor.',
          'Faulty run capacitor wiring.',
          'Low line voltage.',
        ],
        [
          'Check compressor operation; repair/replace as needed.',
          'Check run capacitor; replace as needed.',
          'Check wiring; repair/replace as needed.',
          'Verify line voltage is within range on rating plate; contact local utility if out of range.',
        ],
      ],
    ],
    '05': [
      [
        'Open circuit',
        'System error',
        'critical',
        ['Power is disconnected.', 'Failed compressor protector.', 'Compressor not properly wired to control.'],
        [
          'Check circuit breaker and fuses.',
          'Check wiring to unit; repair/replace as needed.',
          'Check compressor; repair/replace as needed.',
          'Check compressor wiring; repair/replace as needed.',
        ],
      ],
    ],
    '06': [
      [
        'Open start circuit',
        'System error',
        'minor',
        [
          'Compressor start winding is open.',
          'Failed compressor run capacitor.',
          'Faulty run capacitor wiring.',
          'Compressor not properly wired to control.',
          'Faulty compressor wiring.',
        ],
        [
          'Check compressor; repair/replace as needed.',
          'Check run capacitor; replace as needed.',
          'Check wiring; repair/replace as needed.',
        ],
      ],
      [
        'Open start circuit lockout',
        'System error',
        'critical',
        [
          'Compressor start winding is open.',
          'Failed compressor run capacitor.',
          'Faulty run capacitor wiring.',
          'Compressor not properly wired to control.',
          'Faulty compressor wiring.',
        ],
        [
          'Check compressor; repair/replace as needed.',
          'Check run capacitor; replace as needed.',
          'Check wiring; repair/replace as needed.',
        ],
      ],
    ],
    '07': [
      [
        'Open run circuit',
        'System error',
        'minor',
        ['Compressor run winding is open.', 'Compressor not properly wired to control.', 'Faulty compressor wiring.'],
        ['Check compressor; repair/replace as needed.', 'Check wiring; repair/replace as needed.'],
      ],
      [
        'Open run circuit lockout',
        '',
        'critical',
        ['Compressor run winding is open.', 'Compressor not properly wired to control.', 'Faulty compressor wiring.'],
        ['Check compressor; repair/replace as needed.', 'Check wiring; repair/replace as needed.'],
      ],
    ],
    '08': [
      [
        'Low line voltage',
        'System error',
        'minor',
        ['Low line voltage.'],
        [
          'Check circuit breakers and fuses; Replace if needed.',
          'Verify unit is connected to power supply as specified on rating plate.',
          'Correct low line voltage condition; contact local utility if needed.',
        ],
      ],
      [
        'High/No power supply voltage condition',
        'System error',
        'critical',
        ['High line voltage.'],
        [
          'Correct high line voltage condition; contact local utility if needed.',
          'Verify unit is connected to power supply as specified on rating place.',
        ],
      ],
    ],
    '09': [
      [
        'Low polit voltage',
        'System error',
        'minor',
        ['Control detects secondary voltage less than 18 VAC.', 'Transformer overloaded.', 'Low line voltage.'],
        ['Check fuse.', 'Correct low secondary voltage condition.', 'Check transformer; replace if needed.'],
      ],
    ],
    A2: [
      [
        'Outdoor air temperature sensor fault',
        'Sensor error',
        'critical',
        ['Shorted sensor.', 'Open sensor.', 'Sensor disconnected.', 'Sensor out of range.'],
        ['Check sensor connection.', 'Replace open/shorted sensor.'],
      ],
    ],
    A3: [
      [
        'Outdoor coil temperature sensor fault',
        'Sensor error',
        'critical',
        ['Shorted sensor.', 'Open sensor.', 'Sensor disconnected.', 'Sensor out of range.'],
        ['Check sensor connection.', 'Replace open/shorted sensor.'],
      ],
    ],
    B0: [
      [
        'Blower motor not running',
        'Fan Failure error',
        'critical',
        ['Indoor blower motor problem.', 'Communications error between indoor and outdoor unit.'],
        [
          'Check indoor fan motor wiring and connectors; Repair/replace if needed.',
          'Check indoor fan motor; Replace if needed.',
        ],
      ],
    ],
    B9: [
      [
        'Low indoor airflow',
        'Fan Failure error',
        'minor',
        [
          'Failed indoor blower motor.',
          'Indoor /outdoor unit mis-match.',
          'Blocked filters.',
          'Restrictive/undersized ductwork.',
        ],
        [
          'Check indoor fan motor wiring and connectors; Repair/replace if needed.',
          'Check indoor fan motor; Replace if needed.',
          'Check ductwork;resize if needed.',
          'Check filters.',
        ],
      ],
    ],
    D0: [
      [
        'Data not yet on network',
        'System error',
        'critical',
        [
          'Air conditioner/heat pump is wired as part of a communicating system and integrated control module does not contain any shared data.',
        ],
        [
          'Verify system type (communication or legacy).',
          'Replace control board if necessary.',
          'Rewrite shared data using memory card.',
          'Wire system as a legacy system.',
        ],
      ],
    ],
    D1: [
      [
        'Invalid data on network',
        'System error',
        'critical',
        [
          'Air conditioner is wired as part of a communicating system and integrated control module contains invalid shared data or network data is invalid for the integrated control module',
        ],
        [
          'Verify system type (communication or legacy).',
          'Replace control board if necessary.',
          'Rewrite shared data using memory card.',
          'Wire system as a legacy system.',
        ],
      ],
    ],
    D2: [
      [
        'System Mis-match',
        'System error',
        'critical',
        [
          "Air conditioner/heat pump is wired as part of a communicating system and outdoor unit requires airflow greater than indoor unit's airflow capability",
          'Shared data is incompatible with the system or missing parameters',
        ],
        [
          'Verify system type (communicating or legacy)',
          'Verify shared data is correct for your specific model; repopulate data if required',
          'Wire system as legacy',
        ],
      ],
    ],
    D3: [
      [
        'Configuration Mis-match',
        'Communication error',
        'critical',
        ['Shared data sent to integrated control module does not match hardware configuration'],
        [
          'Verify shared data is correct for your specific model; Repopulate data if required.',
          'Verify system type (communicating or legacy).',
          'Wire system as a legacy system.',
        ],
      ],
    ],
    D4: [
      [
        'Invalid memory card data',
        'Communication error',
        'critical',
        ['Shared data on memory card has been rejected'],
        [
          'Verify system type (communicating or legacy).',
          'Verify shared data is correct for your specific model; Repopulate data if required.',
          'Verify system type (communicating or legacy).',
          'Wire system as a legacy system.',
        ],
      ],
    ],
    E5: [
      [
        'Blown fuse',
        'System error',
        'critical',
        ['Short in low voltage wiring'],
        ['Locate and correct short in low voltage wiring.'],
      ],
    ],
    EE: [
      [
        'Compressor relay contacts are welded shut',
        'System error',
        'critical',
        ['Compressor relay contacts welded'],
        ['Replace control'],
      ],
    ],
  },
  'AC & HP': {
    '11': [
      [
        'System Test required for start up',
        'System error',
        'critical',
        ['Incomplete SYSTEM TEST.', 'SYSTEM TEST is running.'],
        ['MESSAGE ONLY.'],
      ],
    ],
    '12': [
      [
        'General memory error',
        'System error',
        'critical',
        ['High electrical noise.', 'Faulty control board.'],
        ['Replace control board if necessary.'],
      ],
    ],
    '13': [
      [
        'Experiencing frequent high pressure faults',
        'Pressure error',
        'critical',
        [
          'Blocked/restricted condenser coil and /or lines.',
          'Stop valve not completely open.',
          'Overcharged.',
          'Outdoor fan not running.',
          'High pressure switch (HPS) inoperable.',
          'Faulty indoor EEV or TXV.',
          'Faulty indoor EEV coil.',
          'Faulty control board.',
          'DV**PEC air handler is connected with DX20VC0**1AA or AB.',
        ],
        [
          'Check and clean condenser coil and/or lines.',
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check outdoor fan motor & wiring; Repair/replace if needed.',
          'Check indoor EEV or TXV; Replace if needed.',
          'Check indoor EEV coil; Replace if needed.',
          'Replace control board if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '14': [
      [
        'Experiencing frequent high pressure faults but acceptable to run',
        'Pressure error',
        'minor',
        [
          'Blocked/restricted condenser coil and/or lines.',
          'Stop valve not completely open.',
          'Overcharged.',
          'Outdoor fan not running.',
          'High pressure switch (HPS) inoperable.',
          'Faulty indoor EEV or TXV.',
          'Faulty indoor EEV coil.',
          'Faulty control board.',
          'DV**PEC air handler is connected with an incompatible model.',
        ],
        [
          'Check and clean condenser coil and/or lines.',
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check outdoor fan motor & wiring; Repair/replace if needed.',
          'Check indoor EEV or TXV; Replace if needed.',
          'Check indoor EEV coil; Replace if needed.',
          'Replace control board if necessary.',
          'Check high pressure switch; Replace if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '15': [
      [
        'Frequent low pressure faults',
        'Pressure error',
        'critical',
        [
          'Stop valve not completely open.',
          'Restriction in refrigerant lines.',
          'Low refrigerant charge.',
          'Refrigerant leak.',
          'Low pressure sensor inoperable or not properly connected.',
          'Indoor fan motor not functioning correctly.',
          'Faulty indoor EEV or TXV.',
          'Faulty indoor EEV coil.',
          'Faulty Control board',
          'DV**PEC air handler is connected with an incompatible model.',
        ],
        [
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check for restrictions in refrigerant line; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Test for system leaks using leak test procedure.',
          'Check the connection to low pressure sensor; Repair/replace if needed.',
          'Check indoor EEV or TXV; Replace if needed.',
          'Check indoor EEV coil; Replace if needed.',
          'Check indoor blower motor & wiring; Repair/replace if needed.',
          'Replace control board if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '16': [
      [
        'Frequent low pressure faults',
        'Pressure error',
        'minor',
        [
          'Stop valve not completely open.',
          'Restriction in refrigerant lines.',
          'Low refrigerant charge.',
          'Refrigerant leak.',
          'Low pressure sensor inoperable or not properly connected.',
          'Indoor fan motor not functioning correctly.',
          'Faulty indoor EEV or TXV.',
          'Faulty indoor EEV coil.',
          'Faulty Control board',
          'DV**PEC air handler is connected with an incompatible model.',
        ],
        [
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check for restrictions in refrigerant line; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Test for system leaks using leak test procedure.',
          'Check the connection to low pressure sensor; Repair/replace if needed.',
          'Check indoor EEV or TXV; Replace if needed.',
          'Check indoor EEV coil; Replace if needed.',
          'Check indoor blower motor & wiring; Repair/replace if needed.',
          'Replace control board if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '17': [
      [
        'Frequent compressor faults',
        'System error',
        'critical',
        ['Stop valve not completely open.', 'The compressor wire has lost phase.', 'Compressor motor failure.'],
        [
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check the wire between control board and compressor.',
          'Inspect compressor motor for proper function; Replace if necessary.',
        ],
      ],
    ],
    '18': [
      [
        'Outdoor control board error',
        'System error',
        'critical',
        ['Outdoor fan motor not connected properly.', 'Faulty control board.', 'Noise.'],
        [
          'Check wiring from outdoor fan motor to control board; Repair if needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '19': [
      [
        'Outdoor unit PCB or fan failure error',
        'System error',
        'critical',
        [
          'Obstruction in fan rotation.',
          'Outdoor fan motor not connected properly.',
          'Outdoor fan not running.',
          'Faulty control board.',
          'Noise.',
        ],
        [
          'Check and clean grille of any debris.',
          'Check wiring from outdoor fan motor to control board; Repair if needed.',
          'Check outdoor fan motor & wiring; Repair/replace as needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '20': [
      [
        'EEV coil is not connected',
        'System error',
        'critical',
        ['Outdoor EEV coil is not connected.', 'Faulty outdoor EEV coil.'],
        ['Check outdoor EEV coil connection; Repair/replace as needed.'],
      ],
    ],
    '21': [
      [
        'Experiencing frequent low discharge superheat faults',
        'System error',
        'critical',
        [
          'Thermistors inoperable or improperly connected.',
          'Faulty indoor EEV coil.',
          'Faulty indoor EEV or TXV.',
          'Faulty outdoor EEV coil.',
          'Faulty outdoor EEV.',
          'Overcharged.',
          'Faulty pressure sensor.',
          'Faulty control board.',
          'DV**PEC air handler is connected with an incompatible model.',
        ],
        [
          'Check the connection to thermistors; Repair/replace if needed.',
          'Check indoor EEV coil; Repair/replace if needed.',
          'Check indoor EEV or TXV; Repair/replace if needed.',
          'Check outdoor EEV coil; Repair/replace if needed.',
          'Check outdoor EEV; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check pressure sensor; Repair/replace if needed.',
          'Replace control board if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '22': [
      [
        'Hi discharge temperature error',
        'Sensor error',
        'critical',
        [
          'Discharge thermistor inoperable or improperly connected.',
          'Discharge thermistor is set to incorrect position or off.',
          'Low refrigerant charge.',
          'Overcharged.',
          'Faulty Compressor.',
        ],
        [
          'Check discharge thermistor resistance and connections; Repair/replace as needed.',
          'Check discharge thermistor position.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check the compressor; Repair/replace if needed.',
        ],
      ],
    ],
    '23': [
      [
        'discharge temperature sensor failure',
        'Sensor error',
        'critical',
        ['Discharge thermistor inoperable or improperly connected.'],
        ['Check discharge thermistor resistance and connections; Repair/replace as needed.'],
      ],
    ],
    '24': [
      [
        'High pressure switch is open',
        'Pressure error',
        'critical',
        ['High pressure switch (HPS) inoperable.'],
        ['Check resistance on HPS to verify operation; Replace if needed.'],
      ],
    ],
    '25': [
      [
        'Outdoor temperature sensor error',
        'Sensor error',
        'critical',
        ['Faulty or disconnected outdoor thermistor sensor.'],
        ['Inspect and test sensor; Replace sensor if needed.'],
      ],
    ],
    '26': [
      [
        'Pressure sensor not reacting properly',
        'Pressure error',
        'critical',
        ['Low pressure sensor inoperable or not properly connected.'],
        ['Check the connection to low pressure sensor; Repair/replace as needed.'],
      ],
    ],
    '27': [
      [
        'Outdoor defrost sensor error',
        'Sensor error',
        'critical',
        ['Outdoor defrost thermistor inoperable or not properly connected.'],
        ['Check the connection to outdoor defrost thermistor; Repair as needed.'],
      ],
    ],
    '28': [
      [
        'Outdoor coil temperature sensor error',
        'Sensor error',
        'critical',
        ['Outdoor coil thermistor inoperable or not properly connected.'],
        ['Check the connection to outdoor coil thermistor; Repair/replace if needed.'],
      ],
    ],
    '29': [
      [
        'Liquid temperature sensor error',
        'Sensor error',
        'critical',
        ['Liquid thermistor inoperable or not properly connected.'],
        ['Check the connection to liquid thermistor; Repair/replace if needed.'],
      ],
    ],
    '30': [
      [
        'Control board may need to be replaced',
        'Communication error',
        'critical',
        ['Wiring to control board disconnected.', 'Faulty control board.', 'Noise.'],
        ['Check wiring to control board; Repair as needed.', 'Replace control board if necessary.'],
      ],
    ],
    '31': [
      [
        'High current leak',
        'System error',
        'critical',
        ['Improper ground.', 'Faulty compressor.'],
        [
          'Check ground screws/lugs and wiring; Repair/replace if needed.',
          'Check the compressor. Repair/replace if needed.',
        ],
      ],
    ],
    '32': [
      [
        'Outdoor unit control board high temperature fault',
        'Sensor error',
        'critical',
        [
          'Ambient air conditions too high.',
          'Cooling bracket screw(s) missing or not properly fastened (2-4 ton only).',
          'No or poor thermal grease coating between cooling plumbing and cooling bracket on control board (2-4 ton only).',
          'Outdoor fan low speed (5 ton only).',
          'No flow or limited flow through control board cooling circuit (potential restriction in line or low refrigerant) (2-4 ton only).',
          'Stop valve not completely open (2-4 ton only).',
        ],
        [
          'Cycle power; retry during usable ambient temperature range.',
          'Verify cooling bracket screws in place and secure; Secure fasteners as needed (2-4 ton only).',
          'Check thermal grease inside cooling bracket on control board; Apply additional grease as needed.',
          'Check outdoor fan motor & wiring; Repair/replace if needed (5 ton only).',
          'Check for restriction in line.',
          'Check refrigerant charge level; Adjust if needed (2-4 ton only).',
          'Check the opening of stop valve, should be fully open; Repair/replace if needed (2-4 ton only).',
        ],
      ],
    ],
    '33': [
      [
        'Outdoor unit control board high temperature fault but acceptable to run',
        'Sensor error',
        'minor',
        [
          'Ambient air conditions too high.',
          'Cooling bracket screw(s) missing or not properly fastened (2-4 ton only).',
          'No or poor thermal grease coating between cooling plumbing and cooling bracket on control board (2-4 ton only).',
          'Outdoor fan low speed (5 ton only).',
          'No flow or limited flow through control board cooling circuit (potential restriction in line or low refrigerant) (2-4 ton only).',
          'Stop valve not completely open (2-4 ton only).',
        ],
        [
          'Cycle power; retry during usable ambient temperature range.',
          'Verify cooling bracket screws in place and secure; Secure fasteners as needed (2-4 ton only).',
          'Check thermal grease inside cooling bracket on control board; Apply additional grease as needed.',
          'Check outdoor fan motor & wiring; Repair/replace if needed (5 ton only).',
          'Check for restriction in line.',
          'Check refrigerant charge level; Adjust if needed (2-4 ton only).',
          'Check the opening of stop valve, it should be fully open; Repair/replace if needed (2-4 ton only).',
        ],
      ],
    ],
    '34': [
      [
        'Outdoor unit PCB detected a possible short circuit',
        'System error',
        'critical',
        [
          'Current spike in supply.',
          'Stop valve not completely open.',
          'The compressor wire has lost phase.',
          'Faulty control board.',
          'Faulty compressor.',
        ],
        [
          'Check power supply for inrush current during start up or steady state operation.',
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check the wire between control board and compressor.',
          'Replace control board if necessary.',
          'Check the compressor; Repair/replace if needed.',
        ],
      ],
    ],
    '35': [
      [
        'Outdoor unit PCB detected a high current condition',
        'System error',
        'critical',
        [
          'Short circuit condition.',
          'Stop valve not completely open.',
          'Overcharged.',
          'Faulty control board.',
          'Faulty compressor.',
        ],
        [
          'Check installation clearances.',
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check refrigerant charge level; Adjust if needed.',
          'Replace control board if necessary.',
          'Check the compressor; Repair/replace if needed.',
        ],
      ],
    ],
    '36': [
      [
        'Startup procedure error',
        'System error',
        'critical',
        [
          'Blocked/Restricted condenser coil and/or lines.',
          'The compressor wire has lost phase.',
          'Inconsistent compressor load.',
          'Faulty control board.',
        ],
        [
          'Check and clean condenser coil and/or lines.',
          'Check the wiring between control board and compressor.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '37': [
      [
        'Control board error',
        'System error',
        'critical',
        ['Outdoor fan motor not connected properly.', 'Faulty control board.'],
        [
          'Check wiring from outdoor fan motor to control board; Repair if needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '38': [
      [
        'Compressor voltage error',
        'System error',
        'critical',
        ['High or low voltage from supply.', 'The compressor wire has lost phase.', 'Faulty control board.'],
        [
          'Correct low/high line voltage condition; Contact local utility if needed.',
          'Check the wire between control board and compressor.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '39': [
      [
        'Control board may need to be replaced',
        'System error',
        'critical',
        ['Thermistors inoperable or improperly connected.', 'Faulty control board.'],
        ['Check the connection to thermistors; Repair/replace if needed.', 'Replace control board if necessary.'],
      ],
    ],
    '40': [
      [
        'Compressor requirement is different than the capability',
        'System error',
        'critical',
        ['Memory card not correct.', 'Control board mismatch.'],
        [
          'Check memory card data vs. air conditioner model.',
          'Verify control board size vs. air conditioner model; Replace control board if necessary.',
        ],
      ],
    ],
    '41': [
      [
        'Low refrigerant condition error',
        'System error',
        'critical',
        ['Refrigerant leak.', 'Low refrigerant charge.', 'Thermistors inoperable or not properly connected.'],
        [
          'Test for system leaks using leak test procedure.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check the connection to the thermistor; Repair/replace if needed.',
        ],
      ],
    ],
    '42': [
      [
        'Low power supply voltage condition detected',
        'System error',
        'critical',
        ['Low line voltage supply.'],
        [
          'Check circuit breakers and fuses; Replace if needed.',
          'Verify unit is connected to power supply as specified on rating plate.',
          'Correct low line voltage condition; Contact local utility if needed.',
        ],
      ],
    ],
    '43': [
      [
        'High power supply voltage condition detected',
        'System error',
        'critical',
        ['High line voltage supply.'],
        [
          'Verify unit is connected to power supply as specified on rating plate.',
          'Correct high line voltage condition; Contact local utility if needed.',
        ],
      ],
    ],
    '44': [
      [
        'Recommended outdoor operational temperature is out of range',
        'System error',
        'minor',
        ['Ambient air conditions too high or low.'],
        ['Cycle power; retry during usable ambient temperature range.'],
      ],
    ],
    '45': [
      [
        'Cooling mode test error',
        'System error',
        'critical',
        ['Heat provided by secondary heating source.'],
        ['Turn off heater using thermostat before running AHRI mode.'],
      ],
    ],
    '46': [
      [
        'Unable to start heating mode test. Set thermostat to off position',
        'System error',
        'critical',
        ['Heat provided by secondary heating source.'],
        ['Turn off heater using thermostat before running AHRI mode.'],
      ],
    ],
    '47': [
      [
        'Unable to start system verification test. Set thermostat to off position',
        'System error',
        'critical',
        ['Heat provided by secondary heating source.'],
        ['Turn off heater using thermostat before operation.'],
      ],
    ],
    '48': [
      [
        'Unable to enter pump down mode. Set thermostat to off position',
        'System error',
        'critical',
        ['Heat provided by secondary heating source.'],
        ['Turn off heater using thermostat before operation.'],
      ],
    ],
    '49': [
      [
        'Unable to enter charging mode. Set thermostat to off position',
        'System error',
        'critical',
        ['Heat provided by secondary heating source.'],
        ['Turn off heater using thermostat before operation.'],
      ],
    ],
    '50': [
      [
        'Voltage issue on the control board. See manual for troubleshooting info',
        'System error',
        'critical',
        ['High or low voltage from supply.', 'Faulty control board.'],
        [
          'Correct low/high line voltage condition; Contact local utility if needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '51': [
      [
        'Potential communication issues have been detected by the outdoor control board',
        'Communication error',
        'critical',
        ['Communication wiring disconnected.'],
        ['Check communication wiring; Repair as needed.'],
      ],
    ],
    '52': [
      [
        'Experiencing frequent compressor faults but acceptable to run',
        'System error',
        'minor',
        ['Stop valve not completely open.', 'The compressor wire has lost phase.', 'Compressor motor failure.'],
        [
          'Check the opening of stop valve, should be fully open; Repair/replace if needed.',
          'Check the wire between control board and compressor.',
          'Inspect compressor motor for proper function; Replace if necessary.',
        ],
      ],
    ],
    '53': [
      [
        'Frequent outdoor faults',
        'System error',
        'minor',
        [
          'Obstruction in fan rotation.',
          'Outdoor fan motor not connected properly.',
          'Outdoor fan not running.',
          'Faulty control board.',
          'Noise.',
        ],
        [
          'Check and clean grille of any debris.',
          'Check wiring from outdoor fan motor to control board; Repair if needed.',
          'Check outdoor fan motor & wiring; Repair/replace as needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '54': [
      [
        'Experiencing frequent low discharge superheat faults but acceptable to run',
        'System error',
        'minor',
        [
          'Thermistors inoperable or improperly connected.',
          'Faulty indoor EEV or TXV or indoor EEV coil.',
          'Faulty control board.',
          'DV**PEC air handler is connected with an incompatible model.',
        ],
        [
          'Check the connection to thermistors; Repair/replace if needed.',
          'Check indoor EEV or TXV; Replace if needed.',
          'Check indoor coil; Replace if needed.',
          'Replace control board if necessary.',
          'Replace indoor unit with TXV applicable indoor unit.',
        ],
      ],
    ],
    '55': [
      [
        'Frequent low discharge superheat faults but acceptable to run',
        'System error',
        'minor',
        [
          'Discharge thermistor inoperable or improperly connected.',
          'Discharge thermistor is set to incorrect position or off.',
          'Low refrigerant charge.',
          'Overcharged.',
          'Faulty Compressor.',
        ],
        [
          'Check discharge thermistor resistance and connections; Repair/replace as needed.',
          'Check discharge thermistor position.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check the compressor; Repair/replace if needed.',
        ],
      ],
    ],
    '56': [
      [
        'Suction temperature sensor failure',
        'Sensor error',
        'critical',
        ['Suction thermistor inoperable or not properly connected'],
        [
          'Check the connection to suction thermistor; Repair/replace if needed',
          'Check for obstruction inside duct work',
        ],
      ],
    ],
    '57': [
      [
        'Control is sensing sweating on the cooling loop',
        'System error',
        'minor',
        [
          'Refrigerant leak.',
          'Low refrigerant charge.',
          'Thermistors inoperable or not properly connected.',
          'Faulty indoor EEV or indoor EEV coil.',
        ],
        [
          'Test for system leaks using leak test procedure.',
          'Check refrigerant charge level; Adjust if needed.',
          'Check the connection to the thermistor; Repair/replace if needed.',
          'Chesk indoor EEV; Replace if needed.',
          'Check indoor EEV coil; Replace if needed.',
        ],
      ],
    ],
    '58': [
      [
        'Compressor overload protection sensor is open',
        'System error',
        'critical',
        ['Overload protection (OL) sensor is inoperable'],
        [
          'Check resistance on OL sensor to verify operation; Replace if needed.',
          'Check OL sensor position on compressor body.',
        ],
      ],
    ],
    '59': [
      [
        'Equipment is experiencing reversing valve faults',
        'System error',
        'critical',
        [
          'Faulty reversing valve body or coil.',
          'Low refrigerant charge.',
          'Faulty pressor sensor.',
          'Faulty control board.',
        ],
        [
          'Check reversing valve body or coil; Replace if needed',
          'Check refrigerant charge level; Adjust if needed.',
          'Check pressor sensor; Replace if needed.',
          'Replace control board if necessary.',
        ],
      ],
    ],
    '60': [
      [
        'The heat pump is recovering from a sudden loss of power',
        'System error',
        'minor',
        ['While heating with heat pump there was a sudden loss of power'],
        [
          'Check for proper voltage to HP',
          'If immediate heat is required run in cool mode for 5 minutes then switch back to heat mode.',
        ],
      ],
    ],
    '61': [['Outdoor FAN2 fault (Operation stop)', 'Fan error', 'critical', [], []]],
    '62': [['Outdoor FAN2 fault (Retry operation in process)', 'Fan error', 'minor', [], []]],
    '63': [['Outdoor EEV2 (Injection circuit) fault', 'System error', 'critical', [], []]],
    '64': [['High pressure sensor error', 'Pressure error', 'critical', [], []]],
    '65': [['Outdoor FAN2 PCB fault', 'Fan error', 'critical', [], []]],
    '66': [['Outdoor FAN2 PCB high temperature fault (Operation stop)', 'Sensor error', 'critical', [], []]],
    '67': [['Outdoor FAN2 PCB high temperature fault (Retry operation in process)', 'Sensor error', 'minor', [], []]],
    '68': [['Outdoor FAN2 fin thermistor fault', 'Sensor error', 'critical', [], []]],
    '69': [['Outdoor FAN2 mismatch', 'Fan error', 'minor', [], []]],
    '70': [['Reversing valve fault', 'System error', 'critical', [], []]],
    '71': [['Reversing valve fault', 'System error', 'minor', [], []]],
  },
};
