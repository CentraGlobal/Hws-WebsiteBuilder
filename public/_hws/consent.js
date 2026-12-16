(() => {
  const root = document.querySelector('[data-hws-consent]');
  if (!root) return;
  const fr = document.documentElement.lang === 'fr';
  const t = fr ? {
    title: 'Préférences cookies', description: 'Le site utilise des données strictement nécessaires à son fonctionnement. Aucun outil de mesure ou de publicité n’est activé dans cette version.', accept: 'Tout accepter', reject: 'Refuser l’optionnel', customize: 'Personnaliser', analytics: 'Mesure d’audience', ads: 'Publicité', save: 'Enregistrer mes choix',
  } : {
    title: 'Cookie preferences', description: 'This site uses data strictly necessary to function. No analytics or advertising tool is enabled in this version.', accept: 'Accept all', reject: 'Reject optional', customize: 'Customize', analytics: 'Analytics', ads: 'Advertising', save: 'Save my choices',
  };
  const key = `hws-consent-v1:${root.dataset.consentKey || 'studio'}`;
  let choice;
  try { choice = JSON.parse(localStorage.getItem(key) || 'null'); } catch { /* unavailable storage */ }
  if (choice && !(choice.expires > Date.now())) choice = null;
  function save(analytics, ads) {
    choice = { analytics, ads, expires: Date.now() + 180 * 864e5 };
    try { localStorage.setItem(key, JSON.stringify(choice)); } catch { /* session choice only */ }
    root.replaceChildren();
    if (trigger?.isConnected) trigger.focus();
    document.dispatchEvent(new CustomEvent('hws:consent', { detail: { analytics, ads } }));
  }
  let trigger;
  function open(custom = false, focus = false) {
    const box = document.createElement('section');
    box.className = 'hws-consent'; box.setAttribute('aria-label', t.title);
    const heading = document.createElement('h2'); heading.textContent = t.title;
    const desc = document.createElement('p'); desc.textContent = t.description;
    const actions = document.createElement('div'); actions.className = 'consent-actions';
    const add = (text, onClick) => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = text; button.addEventListener('click', onClick); actions.append(button); return button;
    };
    box.append(heading, desc);
    const checkbox = (label, checked) => {
      const wrapper = document.createElement('label'); const input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!checked;
      wrapper.append(input, document.createTextNode(label)); box.append(wrapper); return input;
    };
    if (custom) {
      const analytics = checkbox(t.analytics, choice?.analytics);
      const ads = checkbox(t.ads, choice?.ads);
      add(t.save, () => save(analytics.checked, ads.checked));
    } else {
      add(t.accept, () => save(true, true)); add(t.reject, () => save(false, false)); add(t.customize, () => open(true, true));
    }
    box.append(actions); root.replaceChildren(box);
    if (focus) box.querySelector('input,button')?.focus();
  }
  document.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[data-hws-preferences]');
    if (button) { trigger = button; open(true, true); }
  });
  if (!choice) open();
})();
