// GIVEN to every implementation, counted for none: the business's existing sign-in.
export interface User {
  id: string;
}
const people: Record<string, User> = { 'Bearer ann-token': { id: 'ann' }, 'Bearer bob-token': { id: 'bob' } };
export const userOf = (authorization: string | null | undefined): User | null => people[authorization ?? ''] ?? null;
export const isOwner = (authorization: string | null | undefined): boolean => authorization === 'Bearer owner-token';
