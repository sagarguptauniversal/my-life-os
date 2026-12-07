/* Early theme paint and splash safety fallback (externalized for strict CSP). */
(function () {
  try {
    var t = localStorage.getItem('lifeos:theme');
    if (t === 'dark' || t === 'light') {
      document.documentElement.setAttribute('data-theme', t);
    }
  } catch (e) { }
  setTimeout(function () {
    var el = document.getElementById('boot-splash');
    if (el) el.classList.add('done');
  }, 9000);
})();
