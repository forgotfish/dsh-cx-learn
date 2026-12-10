'use strict';

const { scopeTasksToSection } = require('./judge.js');

function quizOnlyRemainder(platformUnfinish, tasks, chapterId) {
  const unfinish = Number(platformUnfinish);
  if (!Number.isFinite(unfinish) || unfinish <= 0) return { only: false, blockedBy: 'no-unfinish-count' };

  const { scoped, stale } = scopeTasksToSection(tasks, chapterId);
  if (stale) return { only: false, blockedBy: 'inventory-from-other-section' };
  if (!scoped.length) return { only: false, blockedBy: 'no-inventory' };

  const labeled = scoped.filter((task) => task && /未完成/.test(String(task.label || task.iconLabel || '')));
  const quizLabeled = labeled.filter((task) => task.kind === 'quiz').length;
  if (labeled.length !== quizLabeled) {
    return { only: false, unfinish, quizLabeled, blockedBy: 'labeled-non-quiz-pending' };
  }
  if (!quizLabeled) return { only: false, unfinish, quizLabeled, blockedBy: 'no-labeled-quiz' };
  if (unfinish !== quizLabeled) {
    return { only: false, unfinish, quizLabeled, labeledAll: labeled.length, blockedBy: 'unfinish-mismatch-labeled' };
  }
  return { only: true, unfinish, quizLabeled };
}

function savedQuizResult(answered, total) {
  const complete = total > 0 && answered === total;
  return { status: complete ? 'quiz-all-answered' : 'quiz-partial-saved', answered, total, complete };
}

/** Shared priority once the media/card path has a settlement candidate. */
function decideSectionHandoff({ quizAnswering, quizComplete, quizMounted, quizReachable, waitedMs, graceMs }) {
  if (quizAnswering && !quizComplete) {
    if (quizMounted) return { action: 'handle-quiz', rule: 'inline-quiz-ready' };
    if (quizReachable) return { action: 'open-quiz', rule: 'quiz-entry-available' };
    if (waitedMs < graceMs) return { action: 'wait-quiz', rule: 'quiz-mount-grace' };
    return { action: 'defer-quiz', rule: 'chapter-quiz-unreachable' };
  }
  return { action: 'settle', rule: quizComplete ? 'quiz-all-answered' : 'candidate-ready' };
}

module.exports = { decideSectionHandoff, quizOnlyRemainder, savedQuizResult };
