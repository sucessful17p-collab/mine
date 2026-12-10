(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenAnalytics = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /**
   * Computes honest, strictly verified study analytics from locally recorded
   * session history. Never fabricates or estimates unverified metrics.
   */
  function computeStudyAnalytics(history) {
    const items = Array.isArray(history) ? history : [];
    let completedSessions = 0;
    let abandonedSessions = 0;
    let totalStudySeconds = 0;
    let totalCheckpointsAnswered = 0;
    let totalStrikes = 0;
    let totalPenaltyMinutes = 0;
    const resourceMap = new Map();

    for (let i = 0; i < items.length; i += 1) {
      const s = items[i];
      if (!s || typeof s !== 'object') continue;
      if (s.status === 'COMPLETED') completedSessions += 1;
      else if (s.status === 'ABANDONED') abandonedSessions += 1;

      const elapsed = Math.max(0, Number(s.elapsed) || 0);
      totalStudySeconds += elapsed;

      const answered = Array.isArray(s.answers) ? s.answers.length : 0;
      totalCheckpointsAnswered += answered;

      const strikes = Math.max(0, Number(s.strikeCount ?? s.strikes) || 0);
      totalStrikes += strikes;

      const penaltyMins = Math.max(0, Number(s.penalty) || 0);
      totalPenaltyMinutes += penaltyMins;

      const resId = String(s.declaredResourceId || s.source || '').trim();
      if (resId) {
        const existing = resourceMap.get(resId) || {
          id: resId,
          source: s.source || resId,
          sourceType: s.sourceType || 'video',
          sessions: 0,
          completed: 0
        };
        existing.sessions += 1;
        if (s.status === 'COMPLETED') existing.completed += 1;
        resourceMap.set(resId, existing);
      }
    }

    const totalSessions = completedSessions + abandonedSessions;
    const completionRatePct = totalSessions > 0
      ? Math.round((completedSessions / totalSessions) * 100)
      : 0;

    return {
      totalSessions: totalSessions,
      completedSessions: completedSessions,
      abandonedSessions: abandonedSessions,
      completionRatePct: completionRatePct,
      totalStudySeconds: totalStudySeconds,
      totalStudyMinutes: Math.round(totalStudySeconds / 60),
      totalCheckpointsAnswered: totalCheckpointsAnswered,
      totalStrikes: totalStrikes,
      totalPenaltyMinutes: totalPenaltyMinutes,
      declaredResources: Array.from(resourceMap.values())
    };
  }

  function formatStudyDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    if (hrs > 0) return hrs + 'h ' + mins + 'm';
    return mins + 'm';
  }

  return {
    computeStudyAnalytics: computeStudyAnalytics,
    formatStudyDuration: formatStudyDuration
  };
}));
