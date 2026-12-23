import { MEASURES, parseSizeChart } from '@/lib/sizeEngine';

export default function SizeChartTable({ raw }) {
  const chart = parseSizeChart(raw);
  if (!chart) {
    return typeof raw === 'string' && raw.trim() ? (
      <div className="mt-6 border-t border-border pt-6">
        <span className="text-xs font-bold text-muted-foreground">جدول سایزبندی</span>
        <pre className="text-xs font-mono-tech text-muted-foreground mt-3 whitespace-pre-wrap">{raw}</pre>
      </div>
    ) : null;
  }

  if (!chart.hasMeasurements) {
    return null;
  }

  const visibleFields = chart.activeFields?.length ? chart.activeFields : chart.fields;

  return (
    <div className="mt-6 border-t border-border pt-6">
      <span className="text-xs font-bold text-muted-foreground">جدول سایزبندی</span>
      <p className="text-[11px] text-muted-foreground mt-1">
        {chart.measure_type === 'garment' ? 'اعداد بر حسب اندازهٔ خود لباس (سانتی‌متر)' : 'اعداد بر حسب اندازهٔ بدن (سانتی‌متر)'}
      </p>
      <div className="overflow-x-auto mt-3 -mx-1 px-1">
        <table className="w-full text-xs border-collapse whitespace-nowrap">
          <thead>
            <tr className="text-muted-foreground">
              <th className="text-right p-2 border-b border-border">سایز</th>
              {visibleFields.map((f) => (
                <th key={f} className="text-right p-2 border-b border-border">{MEASURES[f]?.label || f}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chart.rows.map((r, i) => (
              <tr key={i}>
                <td className="p-2 font-mono-tech text-nova border-b border-border">{r.size}</td>
                {visibleFields.map((f) => {
                  const v = r[f];
                  return <td key={f} className="p-2 border-b border-border font-mono-tech" dir="ltr">{Array.isArray(v) && v.length >= 2 ? `${v[0]}–${v[1]}` : '—'}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}