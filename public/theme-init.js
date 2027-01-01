(function () {
  try {
    var savedTheme = localStorage.getItem('olmera_theme');
    // Default to calm Light Parchment theme for WCAG AA readability unless user explicitly chooses dark mode
    var isDark = savedTheme === 'dark';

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
