// Deterministic scheduler and planner. Pure: no Firebase, no system clock, no AI.
export type Profile = 'factual' | 'conceptual' | 'procedural' | 'reasoning' | 'grammar' | 'vocabulary'
  | 'comprehension' | 'currentAffairs' | 'formula' | 'visual' | 'writing' | 'mock';
export type Confidence = 'low' | 'medium' | 'high';
export type Tier = 'strong' | 'good' | 'unstable' | 'weak' | 'none';
export type Stage = 'fragile' | 'developing' | 'improving' | 'stable' | 'maintenance';

/** Days for the first and longest gap, and default minutes. Adjustable heuristics. */
export const PROFILES: Record<Profile, { first: number; max: number; minutes: number }> = {
  factual: { first: 1, max: 90, minutes: 10 }, conceptual: { first: 1, max: 120, minutes: 15 },
  procedural: { first: 1, max: 90, minutes: 18 }, reasoning: { first: 1, max: 60, minutes: 15 },
  grammar: { first: 1, max: 60, minutes: 10 }, vocabulary: { first: 1, max: 45, minutes: 7 },
  comprehension: { first: 2, max: 7, minutes: 12 }, currentAffairs: { first: 2, max: 30, minutes: 12 },
  formula: { first: 1, max: 60, minutes: 10 }, visual: { first: 1, max: 60, minutes: 10 },
  writing: { first: 3, max: 30, minutes: 30 }, mock: { first: 3, max: 30, minutes: 30 },
};

export interface Topic {
  id: string; subjectId: string; name: string; profile: Profile;
  status: 'active' | 'paused' | 'archived';
  importance: number; // 1 to 5
  estimatedMinutes?: number;
  intervalDays: number;
  nextReviewOn?: string; lastReviewedOn?: string; // YYYY-MM-DD, learner's time zone
  lastTier: Tier; stage: Stage; successDays: number; confidenceTrap: boolean;
}
export interface Session {
  date: string; durationMinutes: number; confidence: Confidence;
  attempted?: number; correct?: number; recallRating?: number;
}

export const localDate = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
export const addDays = (d: string, n: number) => new Date((day(d) + n) * 86_400_000).toISOString().slice(0, 10);

export function validateSession(s: Session): string[] {
  const errors: string[] = [];
  const count = (n: number) => Number.isInteger(n) && n >= 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date) || Number.isNaN(day(s.date))) errors.push('Enter a valid date');
  if (!(s.durationMinutes > 0 && s.durationMinutes <= 600)) errors.push('Duration must be 1 to 600 minutes');
  if ((s.attempted === undefined) !== (s.correct === undefined)) errors.push('Enter both attempted and correct');
  else if (s.attempted !== undefined && !(count(s.attempted) && count(s.correct!) && s.correct! <= s.attempted))
    errors.push('Correct must be between 0 and attempted');
  if (s.recallRating !== undefined && ![1, 2, 3, 4, 5].includes(s.recallRating)) errors.push('Recall rating must be 1 to 5');
  return errors;
}

export function tierOf(s: Session): Tier {
  const acc = s.attempted ? (100 * s.correct!) / s.attempted : undefined;
  const r = s.recallRating;
  if (acc === undefined && r === undefined) return 'none';
  if ((acc !== undefined && acc < 50) || (r !== undefined && r <= 2)) return 'weak';
  if ((acc !== undefined && acc < 70) || r === 3 || s.confidence === 'low') return 'unstable';
  if ((acc !== undefined && acc < 85) || r === 4) return 'good';
  return acc !== undefined && s.attempted! < 5 ? 'good' : 'strong'; // a tiny set cannot prove "strong"
}

const GROWTH = { strong: 1.8, good: 1.3, unstable: 0.8, weak: 0.5 };

export function applySession(t: Topic, s: Session): Topic {
  const errors = validateSession(s);
  if (errors.length) throw new Error(errors.join('; '));
  const tier = tierOf(s);
  const success = tier === 'strong' || tier === 'good';
  // No evidence, an older late-syncing session, or a second success today leaves the schedule alone.
  if (tier === 'none' || (t.lastReviewedOn && s.date < t.lastReviewedOn) || (t.lastReviewedOn === s.date && success)) return t;
  const { first, max } = PROFILES[t.profile];
  let next = first;
  if (t.lastReviewedOn) {
    next = Math.round(t.intervalDays * GROWTH[tier]); // planned gap, never days late
    if (success) next = Math.max(next, t.intervalDays + 1); // else 1 day x1.3 rounds to 1 forever
  }
  const intervalDays = Math.min(max, Math.max(1, next));
  const successDays = success ? t.successDays + 1 : tier === 'weak' ? 0 : t.successDays;
  const stage: Stage = tier === 'weak' ? 'fragile' : !success ? 'developing'
    : successDays >= 4 && intervalDays >= 21 ? 'maintenance'
    : successDays >= 3 ? 'stable' : successDays === 2 ? 'improving' : 'developing';
  return { ...t, intervalDays, successDays, stage, lastTier: tier, lastReviewedOn: s.date,
    nextReviewOn: addDays(s.date, intervalDays), confidenceTrap: tier === 'weak' && s.confidence === 'high' };
}

export function priority(t: Topic, today: string): number {
  const overdue = t.nextReviewOn ? day(today) - day(t.nextReviewOn) : 0;
  const urgency = Math.min(1, 0.5 + Math.max(0, overdue) / (2 * Math.max(1, t.intervalDays)));
  const weakness = { weak: 1, unstable: 0.65, none: 0.5, good: 0.3, strong: 0.1 }[t.lastTier];
  const recentError = t.lastTier === 'weak' ? 1 : t.lastTier === 'unstable' ? 0.5 : 0;
  const neglect = t.lastReviewedOn ? Math.min(1, (day(today) - day(t.lastReviewedOn)) / 30) : 0.5;
  const cadence = t.profile === 'vocabulary' || t.profile === 'comprehension' ? 1 : 0;
  return 0.25 * urgency + 0.23 * weakness + 0.15 * ((t.importance - 1) / 4) + 0.13 * recentError
    + 0.1 * Number(t.confidenceTrap) + 0.08 * neglect + 0.06 * cadence;
}

export function sessionMode(t: Topic): string {
  if (t.profile === 'comprehension') return 'Fresh passage, then questions';
  if (t.profile === 'vocabulary' || t.profile === 'currentAffairs') return 'Recall first, then check';
  if (!t.lastReviewedOn) return 'Recall, short notes, small question set';
  return { fragile: 'Notes repair, then targeted questions', developing: 'Recall first, then questions',
    improving: 'Questions first, brief notes', stable: 'Timed or mixed questions', maintenance: 'Quick recall check' }[t.stage];
}

function reason(t: Topic, today: string): string {
  if (!t.lastReviewedOn) return 'First review';
  if (t.confidenceTrap) return 'Confident but wrong last time';
  if (t.lastTier === 'weak') return 'Last result was weak';
  const late = day(today) - day(t.nextReviewOn ?? today);
  return late > 0 ? `${late} day(s) past its review date` : 'Due today';
}

export interface PlanInput { today: string; requested: number; hardCap: number; weeklyRemaining: number; maxTasks?: number }

export function buildPlan(topics: Topic[], { today, requested, hardCap, weeklyRemaining, maxTasks = 5 }: PlanInput) {
  const budget = Math.max(0, Math.min(requested, hardCap, weeklyRemaining));
  const pool = topics
    .filter(t => t.status === 'active' && t.lastReviewedOn !== today && (t.nextReviewOn ?? today) <= today)
    .map(t => ({ topic: t, score: priority(t, today), mode: sessionMode(t), reason: reason(t, today),
      minutes: Math.max(1, t.estimatedMinutes ?? PROFILES[t.profile].minutes) }))
    .sort((a, b) => b.score - a.score || a.topic.id.localeCompare(b.topic.id));
  type Item = (typeof pool)[number];
  const tasks: Item[] = [];
  let planned = 0;
  const limit = Math.floor(budget * 0.9); // 10% buffer
  const rank = (p: Item) => p.score - 0.05 * tasks.filter(x => x.topic.subjectId === p.topic.subjectId).length;
  while (tasks.length < maxTasks) {
    const pick = pool.filter(p => !tasks.includes(p) && planned + p.minutes <= limit).sort((a, b) => rank(b) - rank(a))[0];
    if (!pick) break;
    tasks.push(pick); planned += pick.minutes;
  }
  if (!tasks.length) { // short day: one task inside the full budget beats an empty plan
    const top = pool.find(p => p.minutes <= budget);
    if (top) { tasks.push(top); planned = top.minutes; }
  }
  return { budget, planned, tasks, deferred: pool.filter(p => !tasks.includes(p)) };
}
