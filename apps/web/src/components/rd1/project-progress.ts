import type { Cooperation } from '@/lib/rd1-api';

export type ProjectCooperation = Cooperation & { workSummary: {
  hasConfirmation: boolean; activeDeliveryCount: number; unquotedCount: number; confirmedCount: number;
  pendingFeedbackCount: number; quoteCount: number; confirmationState: string; blockers: string[];
} };
export type ProjectPeopleMode = 'candidates' | 'confirmed';
export type ProjectPerson = { creatorId: string; creatorName: string; cooperations: ProjectCooperation[] };

export function projectPeople(projectId: string, cooperations: ProjectCooperation[], mode: ProjectPeopleMode): ProjectPerson[] {
  const people = new Map<string, ProjectPerson>();
  for (const cooperation of cooperations) {
    if (cooperation.projectId !== projectId) continue;
    const person = people.get(cooperation.creatorId) ?? { creatorId: cooperation.creatorId, creatorName: cooperation.creatorName, cooperations: [] };
    person.cooperations.push(cooperation);
    people.set(person.creatorId, person);
  }
  return [...people.values()].filter(person => mode === 'candidates' || person.cooperations.some(cooperation => cooperation.workSummary.hasConfirmation));
}

export function projectProgress(target: number | null | undefined, confirmed: number): { target: number | null; remaining: number | null; excess: number } {
  return target == null ? { target: null, remaining: null, excess: 0 } : { target, remaining: Math.max(0, target - confirmed), excess: Math.max(0, confirmed - target) };
}
