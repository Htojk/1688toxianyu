import { useState } from 'react';
import { ProgressView } from './progress-view';
import { MappingTable } from './mapping-table';
import { SettingsView } from './settings-view';
import { AutoSelectView } from './auto-select-view';
import { EXTENSION_NAME } from '@/shared/constants';

type TabKey = 'progress' | 'auto-select' | 'mappings' | 'settings';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'progress', label: '铺货进度' },
  { key: 'auto-select', label: '自动选品' },
  { key: 'mappings', label: '货源映射' },
  { key: 'settings', label: '设置' },
];

export function App() {
  const [tab, setTab] = useState<TabKey>('progress');

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          {EXTENSION_NAME}
          <span className="badge">Beta</span>
        </div>
        <nav className="tabs">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`tab ${tab === item.key ? 'active' : ''}`}
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="app-main">
        {tab === 'progress' && <ProgressView onOpenMappings={() => setTab('mappings')} />}
        {tab === 'auto-select' && <AutoSelectView />}
        {tab === 'mappings' && <MappingTable />}
        {tab === 'settings' && <SettingsView />}
      </main>
    </div>
  );
}
