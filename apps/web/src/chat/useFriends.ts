import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, type FriendsData, type PersonWithRelation } from '../api';

/** Friends, incoming and outgoing requests, and whether new conversations need a friendship. */
export function useFriends() {
  return useQuery({
    queryKey: ['friends'],
    queryFn: () => api.get<FriendsData>('/api/friends'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** Search people you share a server with (debounced). Each result says how it relates to you. */
export function usePeopleSearch(q: string, refreshKey?: unknown) {
  const [found, setFound] = useState<PersonWithRelation[]>([]);
  const [searched, setSearched] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setFound([]);
      setSearched(false);
      return;
    }
    let cancelled = false;
    const id = setTimeout(async () => {
      try {
        const r = await api.get<{ people: PersonWithRelation[] }>(`/api/people?q=${encodeURIComponent(term)}`);
        if (!cancelled) {
          setFound(r.people);
          setSearched(true);
        }
      } catch {
        if (!cancelled) setFound([]);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [q, refreshKey]);
  return { found, searched };
}
