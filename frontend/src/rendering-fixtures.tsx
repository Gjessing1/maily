/**
 * Test-only entry point for real-browser mail rendering checks. Vite serves this
 * page in development; it is not referenced by the production app entry or PWA.
 */
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { MessageDto } from '@maily/shared';
import { MailHtml } from './components/MailBody';
import { MessageRow } from './components/MessageRow';
import { setPref, type Theme } from './state/prefs';
import './index.css';

export interface RenderingFixtureOptions {
  html: string;
  allowImages?: boolean;
  theme?: Exclude<Theme, 'system'>;
  label: string;
}

/** What the row fixture saw: each action callback fired, and every route it navigated to. */
export interface RowFixtureLog {
  calls: string[];
  paths: string[];
}

declare global {
  interface Window {
    renderMailFixture: (options: RenderingFixtureOptions) => void;
    /** Render one list row at desktop width with recording action handlers. */
    renderRowFixture: () => void;
    rowFixtureLog: RowFixtureLog;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('rendering fixture root is missing');
const root = createRoot(rootElement);

window.renderMailFixture = ({ html, allowImages = false, theme = 'light', label }) => {
  setPref('theme', theme);
  document.documentElement.dataset.theme = theme;
  document.title = `maily rendering fixture: ${label}`;
  flushSync(() => {
    root.render(
      <main data-testid="fixture" data-label={label} className="min-h-screen bg-bg text-fg">
        <MailHtml html={html} allowImages={allowImages} />
      </main>,
    );
  });
};

const ROW_MESSAGE: MessageDto = {
  id: 'row-1',
  accountId: 'acc-1',
  threadId: null,
  subject: 'Quarterly report',
  fromName: 'Alice Example',
  fromAddress: 'alice@example.com',
  to: [],
  snippet: 'Numbers attached',
  sentAt: '2026-06-01T09:00:00.000Z',
  receivedAt: '2026-06-01T09:00:00.000Z',
  seen: false,
  flagged: false,
  localOnly: false,
  folderIds: [],
  attachments: [],
};

/** Records every location the row's link sends the router to. */
function PathRecorder() {
  const { pathname, search } = useLocation();
  window.rowFixtureLog.paths.push(pathname + search);
  return null;
}

window.renderRowFixture = () => {
  window.rowFixtureLog = { calls: [], paths: [] };
  const log = (entry: string) => window.rowFixtureLog.calls.push(entry);
  flushSync(() => {
    root.render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="*" element={<PathRecorder />} />
        </Routes>
        <main data-testid="row-fixture" className="w-[26rem] bg-bg text-fg">
          <MessageRow
            message={ROW_MESSAGE}
            isWide
            accountTag={{ label: 'Work', hue: 210 }}
            onDelete={(id) => log(`delete:${id}`)}
            onToggleRead={(id, seen) => log(`read:${id}:${seen}`)}
            onToggleFlag={(id, flagged) => log(`flag:${id}:${flagged}`)}
          />
        </main>
      </MemoryRouter>,
    );
  });
};
