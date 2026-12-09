import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const config = vi.fn();
const appInfo = vi.fn();

vi.mock('../api/client', () => ({ api: { config: () => config() } }));
vi.mock('../nativeAndroid', () => ({ getNativeAppInfo: () => appInfo() }));
vi.mock('../state/data', () => ({ useFolders: () => ({ data: [] }), reloadFolders: vi.fn() }));

const { FolderDrawer } = await import('./FolderDrawer');
const { closeAssistant, loadAssistantConfig, useAssistant } = await import('../state/assistant');

let panel: ReturnType<typeof useAssistant> | null = null;

function PanelProbe() {
  panel = useAssistant();
  return null;
}

function mount(onClose = vi.fn()) {
  render(
    <MemoryRouter>
      <FolderDrawer
        open
        onClose={onClose}
        accounts={[]}
        selectedFolderId={undefined}
        onSelect={vi.fn()}
      />
      <PanelProbe />
    </MemoryRouter>,
  );
  return onClose;
}

async function configure(termateUrl: string | null, versionCode: number | null) {
  config.mockResolvedValue({ termateUrl });
  appInfo.mockResolvedValue(versionCode === null ? null : { versionCode });
  await act(() => loadAssistantConfig());
}

describe('the drawer Assistant entry', () => {
  beforeEach(() => closeAssistant());

  it('is absent when the server names no Termate origin', async () => {
    await configure(null, null);
    mount();
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  });

  it('opens the panel with no email attached and closes the drawer', async () => {
    await configure('https://termate.example', null);
    const onClose = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }));
    expect(onClose).toHaveBeenCalled();
    expect(panel?.open).toBe(true);
    expect(panel?.context).toBeNull();
  });

  it('shows on an APK that accepts the framed login', async () => {
    await configure('https://termate.example', 16);
    mount();
    expect(screen.getByRole('button', { name: 'Assistant' })).toBeTruthy();
  });

  it('stays hidden on an older APK, whose frame would sit on the login form', async () => {
    await configure('https://termate.example', 15);
    mount();
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  });
});
