(() => {
  function close(menu, restoreFocus) {
    menu.open = false;
    if (restoreFocus) menu.querySelector('summary')?.focus();
  }
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Element)) return;
    const menu = event.target.closest('[data-site-menu][open]');
    if (menu) { event.preventDefault(); close(menu, true); }
  });
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
    const origin = event.target.closest('.site-view');
    if (!origin) return;
    const menu = origin.querySelector('[data-site-menu][open]');
    const link = event.target.closest('a[href]');
    const fragment = (link?.getAttribute('href') ?? '').match(/^#(volet-[a-z0-9-]+)$/)?.[1];
    if (fragment) {
      const destination = document.getElementById(fragment);
      if (destination && origin.contains(destination)) {
        if (menu) close(menu, false);
        destination.focus({ preventScroll: true });
      }
    } else if (menu && !menu.contains(event.target)) close(menu, false);
    if (link?.hasAttribute('data-site-locale') && /^#volet-[a-z0-9-]+$/.test(location.hash) && origin.contains(document.getElementById(location.hash.slice(1)))) {
      const url = new URL(link.href);
      url.hash = location.hash;
      link.href = url.href;
    }
  });
})();
