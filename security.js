(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenSecurity = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function isSafeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch (_err) {
      return false;
    }
  }

  function sanitizeString(val, maxLen) {
    return String(val || '').slice(0, maxLen || 2000);
  }

  function sanitizeStorageDb(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const settings = src.settings && typeof src.settings === 'object' ? src.settings : {};
    const history = Array.isArray(src.history)
      ? src.history.filter(function (x) { return x && typeof x === 'object' && x.id; }).slice(0, 50)
      : [];
    const checklist = src.androidChecklist && typeof src.androidChecklist === 'object'
      ? src.androidChecklist
      : {};
    const reportedQuestions = Array.isArray(src.reportedQuestions)
      ? src.reportedQuestions.map(function (q) { return sanitizeString(q, 300); }).slice(0, 100)
      : [];

    return {
      routine: sanitizeString(src.routine, 4000),
      session: src.session && typeof src.session === 'object' ? src.session : null,
      history: history,
      androidChecklist: checklist,
      reportedQuestions: reportedQuestions,
      settings: {
        frequency: Math.max(1, Math.min(60, Number(settings.frequency) || 8)),
        questions: sanitizeString(settings.questions, 4000),
        theme: settings.theme === 'light' ? 'light' : 'dark',
        awake: Boolean(settings.awake),
        checkpointsEnabled: settings.checkpointsEnabled !== false,
        nativeConsent: Boolean(settings.nativeConsent),
        rules: settings.rules && typeof settings.rules === 'object' ? settings.rules : {}
      }
    };
  }

  function buildExportPayload(db) {
    const clean = sanitizeStorageDb(db);
    return {
      exportedAt: new Date().toISOString(),
      app: 'Warden Study Focus',
      note: 'Local browser export. Contains no device PINs or server credentials.',
      routine: clean.routine,
      settings: {
        frequency: clean.settings.frequency,
        theme: clean.settings.theme,
        checkpointsEnabled: clean.settings.checkpointsEnabled,
        rules: clean.settings.rules
      },
      history: clean.history
    };
  }

  return {
    isSafeHttpUrl: isSafeHttpUrl,
    sanitizeString: sanitizeString,
    sanitizeStorageDb: sanitizeStorageDb,
    buildExportPayload: buildExportPayload
  };
}));
