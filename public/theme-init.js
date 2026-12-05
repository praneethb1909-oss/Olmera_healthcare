(function () {
  try {
    var savedTheme = localStorage.getItem('olmera_theme');
    var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = savedTheme === 'dark' || (!savedTheme && systemDark);

    document.documentElement.classList.toggle('dark', isDark);

    var applyBodyTheme = function () {
      if (document.body) document.body.classList.toggle('dark', isDark);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', applyBodyTheme);
    } else {
      applyBodyTheme();
    }
  } catch (e) {
    // ignore theme storage errors
  }
})();
