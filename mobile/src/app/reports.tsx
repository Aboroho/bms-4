import { useMemo, useState } from 'react';
import { Linking, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { Download, FileSpreadsheet, Play } from 'lucide-react-native';
import { API_BASE_URL } from '@/lib/config';
import { formatMoney } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import {
  useExportsList,
  useProcessExportQueue,
  useQueueExport,
  useReportOptions,
  useReportRun,
  type ReportDefinition,
} from '@/features/reports/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Select } from '@/components/ui/inputs';
import { Badge, Spinner } from '@/components/ui/overlays';
import { EmptyState, ErrorState } from '@/components/shared/states';

function defaultRange(preset: string): { from: string; to: string } {
  const today = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const iso = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const end = iso(today);
  switch (preset) {
    case 'today':
      return { from: end, to: end };
    case 'last7': {
      const start = new Date(today);
      start.setDate(start.getDate() - 6);
      return { from: iso(start), to: end };
    }
    case 'last30': {
      const start = new Date(today);
      start.setDate(start.getDate() - 29);
      return { from: iso(start), to: end };
    }
    case 'this-month':
      return { from: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`, to: end };
    case 'last-month': {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const last = new Date(today.getFullYear(), today.getMonth(), 0);
      return { from: iso(start), to: iso(last) };
    }
    default:
      return { from: end, to: end };
  }
}

export default function ReportsScreen() {
  const me = useAuth((s) => s.me);
  const canExport = can(me, 'reports.export');
  const options = useReportOptions();

  const [slug, setSlug] = useState<string | null>(null);
  const [preset, setPreset] = useState('last30');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [extra, setExtra] = useState<Record<string, string>>({});

  const range = useMemo(() => (preset === 'custom' ? { from: customFrom, to: customTo } : defaultRange(preset)), [preset, customFrom, customTo]);
  const validRange = /^\d{4}-\d{2}-\d{2}$/.test(range.from) && /^\d{4}-\d{2}-\d{2}$/.test(range.to);
  const report = useReportRun(slug, range, extra);
  const exportsList = useExportsList();
  const queueExport = useQueueExport();
  const processQueue = useProcessExportQueue();
  const [exportState, setExportState] = useState<string | null>(null);

  const definition: ReportDefinition | null = useMemo(() => {
    if (!slug) return null;
    return options.data?.reports.find((entry) => entry.slug === slug) ?? null;
  }, [slug, options.data]);

  const grouped = useMemo(() => {
    const map = new Map<string, ReportDefinition[]>();
    for (const entry of options.data?.reports ?? []) {
      const list = map.get(entry.category) ?? [];
      list.push(entry);
      map.set(entry.category, list);
    }
    return [...map.entries()];
  }, [options.data]);

  const runExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    if (!slug) return;
    setExportState(null);
    try {
      const result = await queueExport.mutateAsync({
        slug,
        format,
        from: range.from || undefined,
        to: range.to || undefined,
      });
      await processQueue.mutateAsync().catch(() => undefined);
      setExportState(`Export queued — token ${result.token.slice(0, 8)}…`);
      exportsList.refetch().catch(() => undefined);
    } catch {
      setExportState('Could not queue the export.');
    }
  };

  if (options.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Reports" />
        <Spinner />
      </View>
    );
  }

  if (options.isError) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Reports" />
        <ErrorState error={options.error} onRetry={() => options.refetch()} />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Reports" subtitle={definition ? definition.title : 'Pick a report'} />

      {!slug ? (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
          {grouped.map(([category, entries]) => (
            <SectionCard key={category} title={category}>
              {entries.map((entry) => (
                <Pressable
                  key={entry.slug}
                  onPress={() => {
                    setSlug(entry.slug);
                    setExtra({});
                  }}
                  className="rounded-xl border border-border p-3 gap-1 active:bg-muted"
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <UText className="text-sm font-semibold flex-1">{entry.title}</UText>
                    {entry.needsProfit && <Badge tone="warning">Profit</Badge>}
                  </View>
                  <UText variant="caption">{entry.description}</UText>
                </Pressable>
              ))}
            </SectionCard>
          ))}
        </ScrollView>
      ) : (
        <>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} refreshControl={<RefreshControl refreshing={report.isRefetching} onRefresh={() => { report.refetch().catch(() => undefined); }} />}>
            <View className="flex-row items-center gap-2 flex-wrap">
              <Button size="sm" variant="outline" onPress={() => setSlug(null)}>
                ← All reports
              </Button>
              {(options.data?.rangePresets ?? []).map((entry) => (
                <Pressable
                  key={entry.key}
                  onPress={() => setPreset(entry.key)}
                  className={`rounded-full border px-3 py-1.5 ${preset === entry.key ? 'border-primary bg-primary/10' : 'border-border bg-card'}`}
                >
                  <UText className={`text-xs font-semibold ${preset === entry.key ? 'text-primary' : 'text-muted-foreground'}`}>{entry.label}</UText>
                </Pressable>
              ))}
            </View>

            {preset === 'custom' && (
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Field label="From">
                    <Input value={customFrom} onChangeText={setCustomFrom} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
                  </Field>
                </View>
                <View className="flex-1">
                  <Field label="To">
                    <Input value={customTo} onChangeText={setCustomTo} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
                  </Field>
                </View>
              </View>
            )}

            {(definition?.filters ?? []).length > 0 && (
              <SectionCard title="Filters">
                <View className="gap-2">
                  {definition!.filters.map((key) => {
                    if (key === 'channel') {
                      return (
                        <Field key={key} label="Channel">
                          <Select
                            value={extra.channel ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, channel: (value as string) ?? '' }))}
                            options={[
                              { value: '', label: 'All channels' },
                              { value: 'FACEBOOK', label: 'Facebook' },
                              { value: 'IN_STORE', label: 'In store' },
                              { value: 'OTHER', label: 'Other' },
                            ]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'status') {
                      return (
                        <Field key={key} label="Order status">
                          <Select
                            value={extra.status ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, status: (value as string) ?? '' }))}
                            options={[
                              { value: '', label: 'All statuses' },
                              ...Object.entries(options.data?.orderStatuses ?? {}).map(([value, label]) => ({ value, label })),
                            ]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'stockStatus') {
                      return (
                        <Field key={key} label="Stock status">
                          <Select
                            value={extra.stockStatus ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, stockStatus: (value as string) ?? '' }))}
                            options={[
                              { value: '', label: 'All' },
                              ...(options.data?.stockStatuses ?? []).map((value) => ({ value, label: value })),
                            ]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'paymentStatus') {
                      return (
                        <Field key={key} label="Payment status">
                          <Select
                            value={extra.paymentStatus ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, paymentStatus: (value as string) ?? '' }))}
                            options={[
                              { value: '', label: 'All' },
                              ...(options.data?.paymentStatuses ?? []).map((value) => ({ value, label: value })),
                            ]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'courier') {
                      return (
                        <Field key={key} label="Courier">
                          <Select
                            value={extra.courier ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, courier: (value as string) ?? '' }))}
                            options={[{ value: '', label: 'All couriers' }, ...(options.data?.couriers ?? []).map((value) => ({ value, label: value }))]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'supplier') {
                      return (
                        <Field key={key} label="Supplier">
                          <Select
                            value={extra.supplier ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, supplier: (value as string) ?? '' }))}
                            options={[{ value: '', label: 'All suppliers' }, ...(options.data?.suppliers ?? []).map((entry) => ({ value: entry.id, label: entry.name }))]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'groupBy') {
                      return (
                        <Field key={key} label="Group by">
                          <Select
                            value={extra.groupBy ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, groupBy: (value as string) ?? '' }))}
                            options={[
                              { value: '', label: 'Default' },
                              ...(definition?.groups ?? []).map((value) => ({ value, label: value })),
                            ]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'category') {
                      return (
                        <Field key={key} label="Category">
                          <Select
                            value={extra.category ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, category: (value as string) ?? '' }))}
                            options={[{ value: '', label: 'All categories' }, ...(options.data?.categories ?? []).map((entry) => ({ value: entry.id, label: entry.name }))]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'brand') {
                      return (
                        <Field key={key} label="Brand">
                          <Select
                            value={extra.brand ?? null}
                            onChange={(value) => setExtra((current) => ({ ...current, brand: (value as string) ?? '' }))}
                            options={[{ value: '', label: 'All brands' }, ...(options.data?.brands ?? []).map((entry) => ({ value: entry.id, label: entry.name }))]}
                          />
                        </Field>
                      );
                    }
                    if (key === 'reason') {
                      return (
                        <Field key={key} label="Reason">
                          <Input value={extra.reason ?? ''} onChangeText={(value) => setExtra((current) => ({ ...current, reason: value }))} />
                        </Field>
                      );
                    }
                    return null;
                  })}
                </View>
              </SectionCard>
            )}

            <Button
              icon={<Play size={16} color="#FFFFFF" />}
              loading={report.isFetching}
              disabled={!validRange}
              onPress={() => { report.refetch().catch(() => undefined); }}
            >
              Run report
            </Button>

            {report.isLoading ? (
              <Spinner className="py-3" />
            ) : report.isError ? (
              <ErrorState error={report.error} onRetry={() => report.refetch()} compact />
            ) : report.data ? (
              <>
                <View className="flex-row flex-wrap gap-2">
                  {(report.data.headline ?? []).map((card, index) => (
                    <View key={index} className="min-w-[45%] flex-1 rounded-2xl border border-border bg-card p-3 gap-1">
                      <UText variant="caption">{card.label}</UText>
                      <UText className="text-base font-bold">{card.value}</UText>
                      {card.hint && <UText variant="caption">{card.hint}</UText>}
                    </View>
                  ))}
                </View>

                <SectionCard title="Rows">
                  {report.data.table.rows.length === 0 && <UText variant="caption">No rows for this range.</UText>}
                  {report.data.table.rows.map((row, rowIndex) => (
                    <View key={rowIndex} className="rounded-xl border border-border p-3 gap-1">
                      {report.data!.table.columns.map((column, colIndex) => {
                        const raw = row[column.key];
                        const text =
                          raw == null
                            ? '—'
                            : column.money && typeof raw === 'string'
                              ? formatMoney(raw)
                              : column.percent && typeof raw === 'number'
                                ? `${raw}%`
                                : String(raw);
                        return (
                          <View key={column.key} className="flex-row justify-between gap-3">
                            <UText variant="caption" className="flex-1">
                              {column.label}
                            </UText>
                            <UText className={`text-sm ${colIndex === 0 ? 'font-bold' : 'font-medium'} ${column.numeric ? 'text-right' : ''}`} numberOfLines={2}>
                              {text}
                            </UText>
                          </View>
                        );
                      })}
                    </View>
                  ))}
                  {report.data.table.showTotals && report.data.table.totals && (
                    <View className="rounded-xl border border-primary/40 bg-primary/5 p-3 gap-1">
                      <UText className="text-sm font-bold">Totals</UText>
                      {report.data.table.columns.map((column) => {
                        const raw = report.data!.table.totals![column.key];
                        if (raw == null) return null;
                        return (
                          <View key={column.key} className="flex-row justify-between gap-3">
                            <UText variant="caption">{column.label}</UText>
                            <UText className="text-sm font-semibold">
                              {column.money && typeof raw === 'string' ? formatMoney(raw) : String(raw)}
                            </UText>
                          </View>
                        );
                      })}
                    </View>
                  )}
                  {report.data.table.note && <UText variant="caption">{report.data.table.note}</UText>}
                </SectionCard>
              </>
            ) : null}

            {canExport && (
              <SectionCard title="Export">
                <View className="flex-row gap-2">
                  <Button size="sm" variant="outline" icon={<Download size={15} color="#101828" />} loading={queueExport.isPending} onPress={() => { runExport('csv').catch(() => undefined); }}>
                    CSV
                  </Button>
                  <Button size="sm" variant="outline" icon={<FileSpreadsheet size={15} color="#101828" />} loading={queueExport.isPending} onPress={() => { runExport('xlsx').catch(() => undefined); }}>
                    XLSX
                  </Button>
                  <Button size="sm" variant="outline" loading={queueExport.isPending} onPress={() => { runExport('pdf').catch(() => undefined); }}>
                    PDF
                  </Button>
                </View>
                {exportState && <UText variant="caption">{exportState}</UText>}
              </SectionCard>
            )}

            <SectionCard title="Recent exports">
              {(exportsList.data ?? []).length === 0 && <UText variant="caption">No exports yet.</UText>}
              {(exportsList.data ?? []).slice(0, 8).map((job) => (
                <View key={job.token} className="rounded-xl border border-border p-3 gap-1">
                  <View className="flex-row items-center justify-between gap-2">
                    <UText className="text-sm font-semibold flex-1" numberOfLines={1}>
                      {job.title}
                    </UText>
                    <Badge tone={job.status === 'DONE' ? 'success' : job.status === 'FAILED' ? 'danger' : 'neutral'}>
                      {job.status}
                    </Badge>
                  </View>
                  <UText variant="caption">
                    {job.format.toUpperCase()} · {job.rangeFrom} → {job.rangeTo}
                    {job.rowCount != null ? ` · ${job.rowCount} rows` : ''}
                  </UText>
                  {job.error && <UText variant="caption" className="text-destructive">{job.error}</UText>}
                  {job.status === 'DONE' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="self-start"
                      onPress={() => {
                        Linking.openURL(`${API_BASE_URL}/api/reports/download?token=${job.token}`).catch(() => undefined);
                      }}
                    >
                      Download
                    </Button>
                  )}
                </View>
              ))}
              <Button variant="ghost" size="sm" onPress={() => { processQueue.mutate(); exportsList.refetch().catch(() => undefined); }}>
                Refresh queue
              </Button>
            </SectionCard>
          </ScrollView>
        </>
      )}
    </View>
  );
}
