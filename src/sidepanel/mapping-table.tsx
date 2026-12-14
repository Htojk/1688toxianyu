import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table';
import {
  deleteMapping,
  editMapping,
  filterMappings,
  listMappings,
} from '@/db/mapping-repository';
import { mappingsToCsv } from '@/shared/csv';
import type { ProductMapping } from '@/shared/types';
import { copyText, downloadTextFile, formatTime } from './utils';

const STATUS_LABELS: Record<ProductMapping['status'], string> = {
  'pending-publish': '待补录',
  published: '已发布',
  offline: '已下架',
};

const columnHelper = createColumnHelper<ProductMapping>();

export function MappingTable() {
  const [mappings, setMappings] = useState<ProductMapping[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ProductMapping['status']>('all');
  const [editing, setEditing] = useState<ProductMapping | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setMappings(await listMappings());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const byStatus =
      statusFilter === 'all' ? mappings : mappings.filter((mapping) => mapping.status === statusFilter);
    return filterMappings(byStatus, query);
  }, [mappings, query, statusFilter]);

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyText(text);
    setNotice(ok ? `${label}已复制` : '复制失败，请手动选中复制');
  };

  const handleDelete = async (mapping: ProductMapping) => {
    if (!window.confirm(`确认删除「${mapping.title}」的货源映射？\n只会删除本地记录，不影响闲鱼商品和 1688 货源。`)) {
      return;
    }
    await deleteMapping(mapping.id);
    setNotice('已删除映射记录');
    await load();
  };

  const handleExport = () => {
    const csv = mappingsToCsv(mappings);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`xianyu-mappings-${stamp}.csv`, csv);
    setNotice(`已导出 ${mappings.length} 条映射（CSV 包含商品与货源链接，请妥善保管）`);
  };

  const columns = useMemo<ColumnDef<ProductMapping, any>[]>(() => {
    const cols: ColumnDef<ProductMapping, any>[] = [
      columnHelper.accessor('title', {
        header: '商品标题',
        cell: (info) => (
          <div>
            <div className="cell-title" title={info.getValue()}>
              {info.getValue()}
            </div>
            <div className="muted small">1688 ID {info.row.original.source1688Id}</div>
          </div>
        ),
      }),
      columnHelper.accessor('xianyuItemId', {
        header: '闲鱼',
        cell: (info) => {
          const mapping = info.row.original;
          return (
            <div className="cell-links">
              {mapping.xianyuUrl ? (
                <a href={mapping.xianyuUrl} target="_blank" rel="noreferrer">
                  {mapping.xianyuItemId ?? '打开闲鱼商品'}
                </a>
              ) : (
                <span className="muted">待补录链接</span>
              )}
              {mapping.taobaoUrl && (
                <a href={mapping.taobaoUrl} target="_blank" rel="noreferrer">
                  淘宝同款
                </a>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor('source1688Url', {
        header: '1688 货源',
        cell: (info) => (
          <a href={info.getValue()} target="_blank" rel="noreferrer" className="mono">
            ¥{info.row.original.sourcePrice.toFixed(2)}
          </a>
        ),
      }),
      columnHelper.accessor('listingPrice', {
        header: '闲鱼价',
        cell: (info) => <span className="price-line" style={{ fontSize: 13 }}>¥{info.getValue().toFixed(2)}</span>,
      }),
      columnHelper.accessor('status', {
        header: '状态',
        cell: (info) => (
          <span className={`status-pill ${info.row.original.status}`}>
            {STATUS_LABELS[info.row.original.status]}
          </span>
        ),
      }),
      columnHelper.accessor('createdAt', {
        header: '创建时间',
        cell: (info) => <span className="muted small">{formatTime(info.getValue())}</span>,
      }),
      columnHelper.display({
        id: 'actions',
        header: '操作',
        cell: (info) => {
          const mapping = info.row.original;
          return (
            <div className="actions">
              {mapping.xianyuUrl && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void handleCopy(mapping.xianyuUrl!, '闲鱼链接')}
                >
                  复制闲鱼
                </button>
              )}
              <button
                type="button"
                className="btn small"
                onClick={() => void handleCopy(mapping.source1688Url, '1688 链接')}
              >
                复制1688
              </button>
              <button type="button" className="btn small" onClick={() => setEditing(mapping)}>
                {mapping.status === 'pending-publish' ? '补录/编辑' : '编辑'}
              </button>
              <button type="button" className="btn small danger" onClick={() => void handleDelete(mapping)}>
                删除
              </button>
            </div>
          );
        },
      }),
    ];
    return cols;
  }, []);

  const table = useReactTable({
    data: filtered,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div>
      {notice && <div className="notice">{notice}</div>}
      <div className="table-toolbar">
        <input
          type="text"
          placeholder="搜索闲鱼链接/商品 ID、1688 链接、标题…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
          style={{ width: 90 }}
        >
          <option value="all">全部</option>
          <option value="pending-publish">待补录</option>
          <option value="published">已发布</option>
          <option value="offline">已下架</option>
        </select>
        <button type="button" className="btn" onClick={handleExport} disabled={mappings.length === 0}>
          导出 CSV
        </button>
        <button type="button" className="btn" onClick={() => void load()}>
          刷新
        </button>
      </div>

      <div className="row small muted" style={{ marginBottom: 8 }}>
        <span>
          共 {mappings.length} 条映射，当前显示 {filtered.length} 条
        </span>
        <div className="spacer" />
        <span>数据仅保存在本机 IndexedDB</span>
      </div>

      <div className="table-wrap">
        <table className="mapping">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && filtered.length === 0 && (
          <div className="empty">
            {mappings.length === 0
              ? '暂无货源映射。每次铺货进入闲鱼发布页时会自动创建一条记录。'
              : '没有匹配的映射记录。'}
          </div>
        )}
        {loading && <div className="empty">加载中…</div>}
      </div>

      {editing && (
        <EditMappingModal
          mapping={editing}
          onClose={() => setEditing(null)}
          onSaved={async (message) => {
            setNotice(message);
            setEditing(null);
            await load();
          }}
        />
      )}
    </div>
  );
}

interface EditModalProps {
  mapping: ProductMapping;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function EditMappingModal({ mapping, onClose, onSaved }: EditModalProps) {
  const [form, setForm] = useState({
    title: mapping.title,
    xianyuUrl: mapping.xianyuUrl ?? '',
    source1688Url: mapping.source1688Url,
    taobaoUrl: mapping.taobaoUrl ?? '',
    sourcePrice: String(mapping.sourcePrice),
    listingPrice: String(mapping.listingPrice),
    status: mapping.status,
    notes: mapping.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const update = (key: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const patch: Parameters<typeof editMapping>[1] = {
        title: form.title,
        source1688Url: form.source1688Url,
        taobaoUrl: form.taobaoUrl,
        sourcePrice: Number(form.sourcePrice),
        listingPrice: Number(form.listingPrice),
        status: form.status,
        notes: form.notes,
      };
      if (form.xianyuUrl.trim()) patch.xianyuUrl = form.xianyuUrl.trim();
      const result = await editMapping(mapping.id, patch);
      if (!result.ok || !result.mapping) {
        setError(result.error ?? '保存失败');
        return;
      }
      if (result.mapping.taskId && form.xianyuUrl.trim()) {
        // 如果对应任务仍在等待发布确认，通知后台完成映射回写
        const response = await chrome.runtime.sendMessage({
          type: 'SUPPLEMENT_MAPPING',
          mappingId: mapping.id,
          xianyuUrl: result.mapping.xianyuUrl ?? form.xianyuUrl.trim(),
          xianyuItemId: result.mapping.xianyuItemId,
        });
        if (response && response.ok === false) {
          setError(response.error?.message ?? '映射已保存，但同步任务状态失败');
          return;
        }
      }
      onSaved('映射已更新');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h3>编辑货源映射</h3>
        {error && <div className="error-box">{error}</div>}
        <label className="field">
          <span>商品标题</span>
          <input type="text" value={form.title} onChange={(event) => update('title', event.target.value)} />
        </label>
        <label className="field">
          <span>闲鱼商品链接（待补录时填写）</span>
          <input
            type="text"
            placeholder="https://www.goofish.com/item?id=..."
            value={form.xianyuUrl}
            onChange={(event) => update('xianyuUrl', event.target.value)}
          />
        </label>
        <label className="field">
          <span>1688 货源链接</span>
          <input
            type="text"
            value={form.source1688Url}
            onChange={(event) => update('source1688Url', event.target.value)}
          />
        </label>
        <label className="field">
          <span>淘宝同款链接（可选）</span>
          <input type="text" value={form.taobaoUrl} onChange={(event) => update('taobaoUrl', event.target.value)} />
        </label>
        <div className="grid-2">
          <label className="field">
            <span>1688 价格</span>
            <input
              type="number"
              step="0.01"
              value={form.sourcePrice}
              onChange={(event) => update('sourcePrice', event.target.value)}
            />
          </label>
          <label className="field">
            <span>闲鱼售价</span>
            <input
              type="number"
              step="0.01"
              value={form.listingPrice}
              onChange={(event) => update('listingPrice', event.target.value)}
            />
          </label>
        </div>
        <label className="field">
          <span>状态</span>
          <select
            value={form.status}
            onChange={(event) => update('status', event.target.value)}
          >
            <option value="pending-publish">待补录</option>
            <option value="published">已发布</option>
            <option value="offline">已下架</option>
          </select>
        </label>
        <label className="field">
          <span>备注（可选）</span>
          <input type="text" value={form.notes} onChange={(event) => update('notes', event.target.value)} />
        </label>
        <div className="row">
          <div className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
