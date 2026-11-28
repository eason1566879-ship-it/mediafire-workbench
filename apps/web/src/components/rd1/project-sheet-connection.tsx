import { useState } from 'react';
import { projectSheetFieldLabels, type ProjectSheetField, type ProjectSheetInput, type ProjectSheetMapping, type ProjectSheetPreview, type ProjectSheetSource, type ProjectSheetView } from '../../../../server/src/domain/project-sheet-contracts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { rd1 } from '@/lib/rd1-api';

const selectStyle = 'h-9 min-w-0 rounded-md border bg-card px-2 text-sm text-foreground';

export function ProjectSheetConnection({projectId, source, onClose, onSaved}: {
  projectId: string; source?: ProjectSheetSource; onClose: () => void; onSaved: (data: ProjectSheetView) => void;
}) {
  const [url, setUrl] = useState(source?.url ?? '');
  const [preview, setPreview] = useState<ProjectSheetPreview>();
  const [mapping, setMapping] = useState<ProjectSheetMapping>(source?.mapping ?? {fields: {}});
  const [scope, setScope] = useState(source?.scope ?? null);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const base = '/projects/' + encodeURIComponent(projectId) + '/sheets';
  const current: ProjectSheetInput = {url: url.trim(), sheetId: preview?.sheetId ?? source?.sheetId, mapping, scope};

  async function read(input: ProjectSheetInput, recoverHeaders = false) {
    setBusy(true);
    setError('');
    setReviewed(false);
    try {
      const result = await rd1<ProjectSheetPreview>(base + '/preview', input);
      if (recoverHeaders && source) {
        const fields = {...source.mapping.fields};
        const codes = {...source.mapping.oneMeansYes};
        for (const key of Object.keys(fields) as ProjectSheetField[]) {
          if (result.headers.includes(fields[key]!)) continue;
          delete fields[key];
          if (key === 'brand' || key === 'confirmed') delete codes[key];
        }
        setMapping({fields, oneMeansYes: codes});
        setScope(source.scope);
      } else {
        setMapping(result.mapping);
        setScope(result.scope);
      }
      setPreview(result);
      setReviewed(!recoverHeaders);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!reviewed || !preview) return;
    setBusy(true);
    setError('');
    try { onSaved(await rd1<ProjectSheetView>(base, current)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function assign(key: ProjectSheetField, header: string) {
    const fields = {...mapping.fields, [key]: header};
    if (!header) delete fields[key];
    const oneMeansYes = {...mapping.oneMeansYes};
    if (key === 'brand' || key === 'confirmed') delete oneMeansYes[key];
    setMapping({fields, oneMeansYes});
    setReviewed(false);
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-auto bg-card sm:max-w-2xl">
      <DialogHeader><DialogTitle>{source ? '配置项目提号表' : '连接项目提号表'}</DialogTitle>
        <DialogDescription>从飞书读取这个项目的达人、进度和档期。</DialogDescription></DialogHeader>
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <label className="grid gap-1.5 text-sm">飞书电子表格链接
          <Input autoFocus={!source} value={url} readOnly={!!source} placeholder="粘贴飞书表格或知识库链接" onChange={e => { setUrl(e.target.value); setPreview(undefined); setReviewed(false); setError(''); }}/>
        </label>
        {preview && <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">工作表
              <select aria-label="工作表" className={selectStyle} value={preview.sheetId} disabled={!!source} onChange={e => void read({url: url.trim(), sheetId: e.target.value})}>
                {preview.sheets.map(sheet => <option key={sheet.id} value={sheet.id}>{sheet.title}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm">纳入范围
              <select aria-label="纳入范围" className={selectStyle} value={scope?.field ?? ''} onChange={e => { setScope(e.target.value ? {field: e.target.value, value: ''} : null); setReviewed(false); }}>
                <option value="">整个工作表</option>
                {scope && !preview.headers.includes(scope.field) && <option value={scope.field} disabled>{scope.field}（原列已变更）</option>}
                {preview.headers.map(h => <option key={h} value={h}>按「{h}」选择</option>)}
              </select>
            </label>
          </div>
          {scope && <label className="grid gap-1.5 text-sm">{scope.field} 等于
            <Input value={scope.value} placeholder="输入原表中的值" onChange={e => { setScope({...scope, value: e.target.value}); setReviewed(false); }}/>
          </label>}
          {preview.warnings.length > 0 && <ul className="grid gap-1 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {preview.warnings.map(warning => <li key={warning}>{warning}</li>)}
          </ul>}
          {(['brand','confirmed'] as const).filter(key => {
            const header = mapping.fields[key];
            return header && (mapping.oneMeansYes?.[key] !== undefined || preview.rows.some(row => row.values[header]?.trim() === '1') || preview.warnings.some(w => w.includes(header) && w.includes('1')));
          }).map(key => <label key={key} className="flex flex-wrap items-center justify-between gap-2 text-sm">「{mapping.fields[key]}」中的 1
            <select aria-label={'「' + mapping.fields[key] + '」中的 1'} className={selectStyle} value={String(mapping.oneMeansYes?.[key] ?? '')} onChange={e => {
              const codes = {...mapping.oneMeansYes};
              if (!e.target.value) delete codes[key]; else codes[key] = e.target.value === 'true';
              setMapping({...mapping, oneMeansYes: codes}); setReviewed(false);
            }}><option value="">保留原值</option><option value="true">{key === 'confirmed' ? '表示已确认合作' : '表示品牌通过'}</option><option value="false">仅作为原表编码</option></select>
          </label>)}
          <details className="rounded-md border px-3 py-2 text-sm"><summary className="cursor-pointer">字段对应关系</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">{(Object.entries(projectSheetFieldLabels) as [ProjectSheetField,string][]).map(([key,label]) =>
              <label key={key} className="grid gap-1 text-muted-foreground">{label}
                <select aria-label={label + '对应的原列'} className={selectStyle} value={mapping.fields[key] ?? ''} onChange={e => assign(key,e.target.value)}>
                  <option value="">未指定</option>{preview.headers.map(h => <option key={h}>{h}</option>)}
                </select>
              </label>)}</div>
          </details>
          {reviewed && <div className="rounded-md border"><div className="border-b px-3 py-2 text-sm font-medium">预览 · {preview.total} 条记录</div>
            {preview.rows.slice(0,3).map(row => <div key={row.rowNo} className="flex justify-between gap-2 px-3 py-1.5 text-sm"><span>{row.name}</span><span className="text-muted-foreground">{row.status}</span></div>)}
            {!preview.total && <p className="p-3 text-sm text-muted-foreground">这个范围暂时没有达人记录。</p>}
          </div>}
        </>}
        {error && <div role="alert" className="text-sm text-destructive">{error}
          {source && !preview && <Button size="sm" variant="link" onClick={() => void read({url: source.url, sheetId: source.sheetId}, true)}>重新识别表头</Button>}
        </div>}
        <div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>取消</Button>
          {reviewed && preview ? <Button onClick={() => void save()} disabled={busy}>{busy ? '正在保存…' : (source ? '保存配置' : '连接到项目')}</Button>
            : <Button disabled={!url.trim() || !!scope && !scope.value.trim() || busy} onClick={() => void read(preview || source ? current : {url: url.trim()})}>{busy ? '正在读取…' : '预览工作表'}</Button>}
        </div>
      </fieldset>
    </DialogContent>
  </Dialog>;
}
