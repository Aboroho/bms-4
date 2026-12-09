import { notFound } from 'next/navigation';
import { DomainError } from '@/lib/errors';

/**
 * Run a detail fetch and turn a domain "not found" into a real 404.
 *
 * `notFound()` called from inside a `.catch()` renders the 404 page but leaves
 * the HTTP response at 200, because the throw has already been caught by the
 * time Next inspects it. Fetching first and calling `notFound()` afterwards
 * keeps the status honest, which matters for monitoring, bookmarks and bots.
 */
export async function loadOr404<T>(load: () => Promise<T>): Promise<T> {
  let value: T;
  try {
    value = await load();
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  return value;
}
