import { useQuery } from '@tanstack/react-query';
import { rd1 } from '@/lib/rd1-api';

type Kind = 'creator' | 'account' | 'opportunity';
type StoredField = { id: string; displayName: string; value: unknown };

export function EntityFields({entityType, entityId, title = '历史补录资料'}: {
  entityType: Kind; entityId: string; title?: string; onSaved?: () => void;
}) {
  const query = useQuery({
    queryKey: ['rd1', 'fields', entityType, entityId],
    queryFn: () => rd1<{fields: StoredField[]}>(`/fields/${entityType}/${encodeURIComponent(entityId)}`),
  });
  if (query.error) return <button type="button" className="text-sm text-primary" onClick={() => query.refetch()}>重新读取历史补录资料</button>;
  const fields = query.data?.fields.filter(({value}) => value != null && value !== '' && (!Array.isArray(value) || value.length > 0));
  if (!fields?.length) return null;
  return <details className="rounded-md border bg-card px-4 py-3">
    <summary className="cursor-pointer text-sm font-medium">{title}</summary>
    <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      {fields.map(field => <div className="contents" key={field.id}>
        <dt className="text-muted-foreground">{field.displayName}</dt>
        <dd className="break-words">{Array.isArray(field.value) ? field.value.join('、') :
          typeof field.value === 'boolean' ? (field.value ? '是' : '否') : String(field.value)}</dd>
      </div>)}
    </dl>
  </details>;
}
