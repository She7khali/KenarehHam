import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';

interface Announcement {
  id: string;
  text: string;
  level: 'info' | 'warning';
}

const KEY = 'kn-announcement-dismissed';
const read = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};

/** The message from the administrators, shown above everything until the person closes it (it comes back if a new one is published). */
export function AnnouncementBanner() {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<string | null>(read());
  const q = useQuery({ queryKey: ['announcement'], queryFn: () => api.get<{ announcement: Announcement | null }>('/api/announcement'), refetchInterval: 5 * 60_000, retry: false });
  const a = q.data?.announcement;
  if (!a || a.id === dismissed) return null;
  return (
    <div className={`announcement ${a.level}`} role="status">
      <span className="announcement-text">{a.text}</span>
      <button
        className="small"
        aria-label={t('common.close')}
        onClick={() => {
          try {
            localStorage.setItem(KEY, a.id);
          } catch {
            /* storage blocked: it just hides until the next visit */
          }
          setDismissed(a.id);
        }}
      >
        ✕
      </button>
    </div>
  );
}
