/*
 * Pre start forms: what the operator fills in on the phone, per machine type.
 * The wording follows the paper forms in assets/forms (the Formitize Heavy
 * Vehicle Pre Start, and the excavator version made from it). Light vehicles
 * don't do pre starts.
 *
 * Each check has a short title (shown large, used for the defect it raises)
 * and the detail from the paper form. `n` keeps the paper form's numbering,
 * so a check hidden for some machines (the lance on a tipper) leaves a gap
 * rather than renumbering everything after it.
 */
window.AD = window.AD || {};

AD.prestartForms = (function () {
  // Fit for duty. `bad` is the answer that needs action: 'Yes' to any of the
  // first four means unfit for duty (the paper form's rule); the rest warn.
  const fitIntro = [
    { q: 'Are you under the influence of alcohol?', bad: 'Yes' },
    { q: 'Are you under the influence of any illicit drug?', bad: 'Yes' }
  ];
  const UNFIT_COUNT = 4;

  const excavator = {
    key: 'excavator',
    title: 'Excavator Pre Start Checklist',
    label: 'Excavator pre start',
    readings: [
      { key: 'hours', label: 'Hour meter reading', unit: 'hrs', required: true }
    ],
    extras: [
      { key: 'attachments', label: 'Attachments fitted', placeholder: 'Bucket, hammer, auger…' }
    ],
    fit: fitIntro.concat([
      { q: 'Are you taking prescription drugs that may interfere with your ability to operate the excavator?', bad: 'Yes' },
      { q: 'Do you have an existing medical condition that may interfere with your ability to operate the excavator?', bad: 'Yes' },
      { q: 'Have you had a sufficient rest period between shifts?', bad: 'No' },
      { q: 'Are you trained and authorised to operate this excavator?', bad: 'No' }
    ]),
    items: [
      { n: '1', title: 'Walk around', detail: 'Cab, body and counterweight free of damage, no oil, fuel or hydraulic leaks, warning decals legible' },
      { n: '2', title: 'Visibility', detail: 'Windscreen, wipers, washer, mirrors, windows, camera (if fitted)' },
      { n: '3', title: 'Cabin access/egress', detail: 'Steps, handrails, seating, seatbelt, loose objects, control levers, safety lock lever' },
      { n: '4', title: 'Tracks and undercarriage', detail: 'Track condition and tension, rollers, idlers, sprockets, free of debris' },
      { n: '5', title: 'Guards', detail: 'In place, secure, warning signs - lights, alarms' },
      { n: '6', title: 'Hydraulics', detail: 'Rams, hoses, leaks, wear' },
      { n: '7', title: 'Boom, arm, pins, bushes, pivots', detail: 'Excessive wear, cracks, damage, greased' },
      { n: '8', title: 'Bucket and attachments', detail: 'Secure, teeth and cutting edge serviceable' },
      { n: '9', title: 'Quick hitch', detail: 'Locked, safety pin fitted, quick hitch alarm working' },
      { n: '10', title: 'Engine oil, coolant, hydraulic oil and fuel levels', detail: '' },
      { n: '11', title: 'Operational checks', detail: 'Engine starts, gauges and warning lights, horn, travel alarm, slew and travel, boom, arm and bucket operate smoothly' },
      { n: '12', title: 'Miscellaneous', detail: 'Electrical, fire extinguisher, communications, first aid kit' },
      { n: '13', title: 'Flashing beacon and lights', detail: '' },
      { n: '14', title: 'Lifting declaration', detail: 'Only if lifting today. I confirm the excavator is set up for lifting: load chart in the cab, lifting point marked with its working load limit, hose burst valves fitted and overload warning device working',
        declaration: true, na: 'N/A - not lifting' }
    ]
  };

  const heavy = {
    key: 'heavy',
    title: 'Heavy Vehicle Pre Start Checklist',
    label: 'Heavy vehicle pre start',
    readings: [
      { key: 'odometer', label: 'Odometer', unit: 'km', required: true },
      { key: 'truckHours', label: 'Truck hours', unit: 'hrs' },
      { key: 'vacHours', label: 'Vac unit hours', unit: 'hrs', vacOnly: true },
      { key: 'vacServiceDue', label: 'Vac unit service due at', unit: 'hrs', vacOnly: true },
      { key: 'standpipeReading', label: 'Standpipe meter reading', vacOnly: true }
    ],
    extras: [],
    fit: fitIntro.concat([
      { q: 'Are you taking prescription drugs that may interfere with your ability to drive and operate the vehicle?', bad: 'Yes' },
      { q: 'Do you have an existing medical condition that may interfere with your ability to drive and operate the vehicle?', bad: 'Yes' },
      { q: 'Have you had a sufficient rest period between shifts?', bad: 'No' }
    ]),
    items: [
      { n: '1', title: 'Brakes, steering and gauges', detail: 'Brakes, steering, gauges, lights, warning devices' },
      { n: '2', title: 'Visibility', detail: 'Windscreen, wipers, washer, demister, mirrors, windows' },
      { n: '3', title: 'Cabin access/egress', detail: 'Seating, seatbelts, loose objects, control levers' },
      { n: '4', title: 'Wheels and tyres', detail: 'Wheels, tyres, nuts, damage, wear, pressure (visual)' },
      { n: '5', title: 'Guards', detail: 'In place, secure, warning signs - lights, alarms' },
      { n: '6', title: 'Hydraulics', detail: 'Rams, hoses, leaks, wear' },
      { n: '7', title: 'Excessive wear', detail: 'Hooks, chains, pins, pivots, tracks, ground engagement tools' },
      { n: '8', title: 'Oil and coolant levels', detail: '' },
      { n: '9', title: 'Air/water system', detail: 'Compressor, valves, pumps, tanks, seals' },
      { n: '10', title: 'High-pressure lance declaration', detail: 'I confirm that the lance is operational and working as per its intended design, free of damage and any retro fitted devices',
        declaration: true, vacOnly: true },
      { n: '11', title: 'Miscellaneous', detail: 'Electrical, fire extinguisher, communications, first aid kit' },
      { n: '12', title: 'Flashing beacon', detail: '' }
    ]
  };

  const BY_TYPE = { Excavator: excavator, 'Vac truck': heavy, 'Tipper truck': heavy };
  const BY_KEY = { excavator, heavy };

  /** The form for a vehicle type, with the vac-only parts kept or dropped. Null for types without pre starts. */
  function forType(type) {
    const f = BY_TYPE[type];
    if (!f) return null;
    const vac = type === 'Vac truck';
    const keep = (x) => !x.vacOnly || vac;
    return Object.assign({}, f, { readings: f.readings.filter(keep), items: f.items.filter(keep) });
  }

  return {
    forType,
    byKey: (key) => BY_KEY[key] || null,
    has: (type) => !!BY_TYPE[type],
    TYPES: Object.keys(BY_TYPE),
    UNFIT_COUNT
  };
})();
