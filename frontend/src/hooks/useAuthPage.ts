import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { ensureCsrfToken, fetchCurrentSession } from '@/services/api';
import { safeNextPath } from '@/utils/postAuthRedirect';

const subscribeNever = () => () => {};
const readSearch = () => window.location.search;
const readServerSearch = () => '';

/**
 * Shared bootstrap for /login and /register.
 *
 * `target` is the validated `next` link or [defaultLanding]. The page is `ready` only once `GET /api/me` has
 * answered, so a signed-in user is sent into the app without the form ever showing, and a guest is never judged from
 * stored state. `bootError` carries a failed CSRF/session bootstrap.
 */
export function useAuthPage(defaultLanding: string) {
  const router = useRouter();
  const search = useSyncExternalStore(subscribeNever, readSearch, readServerSearch);
  const nextPath = safeNextPath(new URLSearchParams(search).get('next'));
  const target = nextPath ?? defaultLanding;
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState('');

  useEffect(() => {
    let active = true;
    fetchCurrentSession()
      .then(async (session) => {
        if (!active) return;
        if (session.status === 'authenticated') {
          router.replace(target);
          return;
        }
        try {
          await ensureCsrfToken();
        } catch (err: unknown) {
          if (active) setBootError(err instanceof Error ? err.message : 'Unable to initialize secure session.');
        }
        if (active) setReady(true);
      })
      .catch(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [router, target]);

  return { nextPath, target, ready, bootError, router };
}
