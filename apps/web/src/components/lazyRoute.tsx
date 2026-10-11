import { Suspense, lazy, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';

function RouteLoading() {
  const { t } = useTranslation();
  return (
    <div className="muted route-loading" role="status">
      {t('common.loading')}
    </div>
  );
}

/**
 * A page that is downloaded when it is first opened, so people who never open the admin area or the account page
 * do not pay for that code. The loading text is shown inside the surrounding layout, not instead of it.
 */
export function lazyRoute(load: () => Promise<{ default: ComponentType }>): ComponentType {
  const Lazy = lazy(load);
  return function LazyRoute() {
    return (
      <Suspense fallback={<RouteLoading />}>
        <Lazy />
      </Suspense>
    );
  };
}
