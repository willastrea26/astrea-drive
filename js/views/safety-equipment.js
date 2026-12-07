/*
 * Compliance registers — one sidebar tab for the smaller registers that all
 * follow the same "what's due, what's overdue" pattern: power & motor tools,
 * first aid kits, fire extinguishers (and more as they're added). Delegates
 * straight to each register's own view, unchanged; the switch at the top
 * just swaps which one draws into the body below it.
 *
 * The route stays 'safety-equipment' so old links keep working, and the old
 * standalone routes (#/power-tools, #/first-aid, #/fire-extinguishers) open
 * this page on the matching tab (see app.js).
 */
AD.views = AD.views || {};

AD.views['safety-equipment'] = (function () {
  const { esc } = AD.ui;
  const I = AD.icons;
  const PREF_KEY = 'astrea-drive-safety-tab';
  // To add a register: build its view as AD.views[key], then list it here.
  const TABS = [
    { key: 'power-tools', label: 'Power & motor tools', icon: I.gauge },
    { key: 'first-aid', label: 'First aid kits', icon: I.firstAid },
    { key: 'fire-extinguishers', label: 'Fire extinguishers', icon: I.fireExt },
    { key: 'standpipes', label: 'Standpipes', icon: I.droplet }
  ];
  let root = null, active = TABS[0].key;

  function loadTab() {
    try {
      const v = localStorage.getItem(PREF_KEY);
      return TABS.some((t) => t.key === v) ? v : TABS[0].key;
    } catch (e) { return TABS[0].key; }
  }
  function saveTab(v) { try { localStorage.setItem(PREF_KEY, v); } catch (e) { /* preference only */ } }

  function render(el, params) {
    root = el;
    active = TABS.some((t) => t.key === params.type) ? params.type : loadTab();
    el.innerHTML = `
      <div class="seg safety-tabs" role="tablist" aria-label="Compliance registers" style="margin-bottom:18px;flex-wrap:wrap">
        ${TABS.map((t) => `<button type="button" role="tab" class="${t.key === active ? 'on' : ''}" data-tab="${t.key}" aria-selected="${t.key === active}">${t.icon}${esc(t.label)}</button>`).join('')}
      </div>
      <div id="se-body"></div>`;
    el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => select(b.dataset.tab)));
    draw();
  }

  function select(key) {
    if (key === active) return;
    active = key;
    saveTab(active);
    AD.setParams({ type: active });
    root.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === active;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    draw();
  }

  function draw() {
    AD.views[active].render(root.querySelector('#se-body'), {});
  }

  return {
    title: 'Compliance registers',
    TABS,
    render,
    refresh: () => root && AD.views[active].refresh && AD.views[active].refresh()
  };
})();
