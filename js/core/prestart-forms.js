/*
 * Pre start forms: what the operator fills in on the phone, per machine type.
 * The wording follows the paper forms in assets/forms: the Formitize Heavy
 * Vehicle Pre Start, and for excavators the JR Safety "Daily Plant
 * Inspection Check List" (with an Astrea badge). Light vehicles don't do
 * pre starts.
 *
 * Each check has a short title (shown large, used for the defect it raises)
 * and the detail from the paper form. `n` keeps the paper form's numbering,
 * so a check hidden for some machines (the lance on a tipper) leaves a gap
 * rather than renumbering everything after it. `na` adds a third answer for
 * checks that may not apply.
 *
 * `version` goes up when a form's checks change. It's saved with each pre
 * start, so an old one is still printed on the paper form it was done on.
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
  // The excavator's fit for duty questions in versions 1 and 2 of its form, for
  // showing and printing those pre starts (version 3, the JR form, has none).
  const EXCAVATOR_FIT = fitIntro.concat([
    { q: 'Are you taking prescription drugs that may interfere with your ability to operate the excavator?', bad: 'Yes' },
    { q: 'Do you have an existing medical condition that may interfere with your ability to operate the excavator?', bad: 'Yes' },
    { q: 'Have you had a sufficient rest period between shifts?', bad: 'No' },
    { q: 'Are you trained and authorised to operate this excavator?', bad: 'No' }
  ]);

  // The excavator pre start is the JR Safety "Daily Plant Inspection Check
  // List" the supervisor uses: its checks and fault questions, nothing else
  // (no fit for duty or lifting declaration, as the JR form has neither).
  // Version 1 (to 16 Dec 2026) had Astrea's own 14 checks; version 2 (16 Dec)
  // had the JR checks plus fit for duty and a lifting declaration, on the
  // long Astrea form; version 3 (from 17 Dec) is the JR form itself.
  const excavator = {
    key: 'excavator',
    version: 3,
    title: 'Excavator Pre Start Checklist',
    label: 'Excavator pre start',
    locationLabel: 'Job site',
    readings: [
      { key: 'hours', label: 'Hour meter reading', unit: 'hrs', required: true }
    ],
    // `remember`: kept on the phone for next time; `initial`: the first-time answer.
    extras: [
      { key: 'company', label: 'Company name', placeholder: 'The company you work for', initial: 'Astrea', remember: true },
      { key: 'workingFor', label: 'Working for', placeholder: 'Client or head contractor', optional: true }
    ],
    // The fault questions from the JR form: asked once a fault is reported.
    faults: true,
    fit: [],
    items: [
      { n: '1', title: 'Cabin', detail: 'Access, egress, seating, seatbelts, loose objects, controls, ROPS or FOPS' },
      { n: '2', title: 'Visibility', detail: 'Windscreen, windows, wipers, washers, mirrors' },
      { n: '3', title: 'Electrical system', detail: 'Lights, amber beacon, horn, reverse/travel alarm' },
      { n: '4', title: 'Hydraulics', detail: 'Rams, hoses, leaks, wear' },
      { n: '5', title: 'Leaks', detail: 'Engine, transmission, final drives, cooling systems' },
      { n: '6', title: 'Brakes', detail: 'Emergency and service' },
      { n: '7', title: 'Neutral start', detail: '' },
      { n: '8', title: 'Compulsory signs, reflective tape, reflectors', detail: '' },
      { n: '9', title: 'Air con and fire extinguisher', detail: '' },
      { n: '10', title: 'Panels, guards and chassis', detail: 'Damage to panels/guards, cracks to chassis/frame/body' },
      { n: '11', title: 'Wheels, tyres, tracks', detail: 'Wear, tension, pressure' },
      { n: '12', title: 'Hitch (safety pin)', detail: 'Wear' },
      { n: '13', title: 'Articulated joint/linkage', detail: '' },
      { n: '14', title: 'Environmental spill kit', detail: '' },
      { n: '15', title: 'Plant security', detail: '' }
    ].map((it) => Object.assign({ na: 'N/A' }, it))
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
    UNFIT_COUNT,
    EXCAVATOR_FIT
  };
})();
