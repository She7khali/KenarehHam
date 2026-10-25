import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { AuthProvider } from './auth';
import { E2eeProvider } from './e2ee/E2eeProvider';
import { ErrorBoundary } from './components/ErrorBoundary';
import { installGlobalHandlers } from './diagnostics';
import { initI18n } from './i18n';
import { registerServiceWorker } from './pwa/register';
import { applyTheme, getTheme } from './theme';
import '@fontsource-variable/inter';
import '@fontsource-variable/vazirmatn';
import '@fontsource/cinzel/600.css';
import '@fontsource/cinzel/700.css';
import './styles.css';

installGlobalHandlers();
applyTheme(getTheme());
registerServiceWorker();

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 } },
});

void initI18n().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <AuthProvider>
              <E2eeProvider>
                <App />
              </E2eeProvider>
            </AuthProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
});
