import { Activity, AlertTriangle, CheckCircle2, Loader2, RefreshCw, ShieldCheck, X } from 'lucide-react';

/**
 * Read-only, zero-PII diagnostic viewer for admin order-approval checks.
 * Displays only technical document paths, HTTP/rule statuses, field names, and correlation IDs.
 * Never displays customer names, phones, addresses, card numbers, passwords, or auth tokens.
 */
export default function ApproveDiagnosticPanel({
  orderCode = '',
  loading = false,
  error = '',
  report = null,
  lastFailure = null,
  onRefresh,
  onClose,
}) {
  const admin = report?.admin || null;
  const reads = Array.isArray(report?.reads) ? report.reads : [];
  const writes = Array.isArray(report?.writes) ? report.writes : [];
  const issues = Array.isArray(report?.issues) ? report.issues : [];
  const recentFailures = Array.isArray(report?.recentFailures) ? report.recentFailures : [];
  const hasImmediateFailure = Boolean(lastFailure && (lastFailure.traceId || lastFailure.errorStatus || lastFailure.errorMessage));

  return (
    <div
      dir="rtl"
      className="border border-amber-500/40 bg-background/95 p-3 sm:p-3.5 space-y-3 text-xs text-ghost"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2">
        <div className="flex items-center gap-2 min-w-0">
          <Activity size={14} className="text-amber-300 shrink-0" />
          <span className="font-bold text-amber-300">
            گزارش تشخیصی فقط‌خواندنی تأیید سفارش
          </span>
          {orderCode && (
            <span className="font-mono-tech text-[11px] text-nova" dir="ltr">
              {orderCode}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {onRefresh && (
            <button
              type="button"
              disabled={loading}
              onClick={onRefresh}
              className="h-7 px-2 border border-border hover:border-nova text-[11px] inline-flex items-center gap-1 disabled:opacity-40"
              title="بررسی مجدد (بدون تغییر در سفارش یا موجودی)"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              بررسی مجدد
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="h-7 w-7 border border-border hover:border-sport grid place-items-center text-muted-foreground hover:text-ghost"
              aria-label="بستن گزارش تشخیصی"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheck size={12} className="text-nova shrink-0" />
        <span>فقط‌خواندنی و مخصوص مدیر؛ هیچ داده شخصی مشتری، شماره کارت، رمز یا توکنی نمایش داده نمی‌شود.</span>
      </div>

      {loading && !report && (
        <div className="flex items-center gap-2 text-muted-foreground py-2">
          <Loader2 size={14} className="animate-spin text-nova" />
          <span>در حال بررسی مجوزهای Firestore و ساختار اسناد (بدون تغییر داده)...</span>
        </div>
      )}

      {error && (
        <div className="border border-sport/40 bg-sport/10 px-2.5 py-2 text-sport flex items-start gap-2">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Immediate failure returned by POST /approve-request */}
      {hasImmediateFailure && (
        <div className="border border-sport/40 bg-sport/5 p-2.5 space-y-1.5">
          <div className="text-[11px] font-bold text-sport flex flex-wrap items-center justify-between gap-2">
            <span>آخرین خطای ثبت‌شده در این درخواست</span>
            {lastFailure.traceId && (
              <span className="font-mono-tech text-[10px]" dir="ltr">
                traceId: {lastFailure.traceId}
              </span>
            )}
          </div>
          <div className="font-mono-tech text-[10px] text-muted-foreground flex flex-wrap gap-x-3 gap-y-1" dir="ltr">
            {lastFailure.httpStatus && <span>http={lastFailure.httpStatus}</span>}
            {lastFailure.errorStatus && <span>status={lastFailure.errorStatus}</span>}
            {lastFailure.authCategory && <span>category={lastFailure.authCategory}</span>}
            {lastFailure.failingPath && <span>path={lastFailure.failingPath}</span>}
          </div>
          {lastFailure.errorMessage && (
            <div className="font-mono-tech text-[10px] text-sport/90 break-words bg-background/60 border border-border/50 px-2 py-1" dir="ltr">
              {lastFailure.errorMessage}
            </div>
          )}
          {Array.isArray(lastFailure.diagnosticIssues) && lastFailure.diagnosticIssues.length > 0 && (
            <div className="font-mono-tech text-[10px] text-amber-300 break-words" dir="ltr">
              issues: {lastFailure.diagnosticIssues.join(' | ')}
            </div>
          )}
        </div>
      )}

      {report && (
        <div className="space-y-2.5">
          {/* Technical summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono-tech text-[10px]" dir="ltr">
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">diagnostic ({report.evaluationMode || 'STATIC_LOCAL_RULES_ONLY'})</div>
              <div className={report.ok ? 'text-amber-300 font-bold flex items-center gap-1' : 'text-sport font-bold flex items-center gap-1'}>
                {report.ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}
                {report.ok ? 'PASS_STATIC' : 'ISSUES_FOUND'} ({report.traceId})
              </div>
            </div>
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">databaseId</div>
              <div className="text-ghost break-all">{report.databaseId || '—'}</div>
            </div>
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">authCategory</div>
              <div className={report.authCategory ? 'text-sport font-bold' : 'text-green-400'}>
                {report.authCategory || 'NONE'}
              </div>
            </div>
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">adminRuleCheck</div>
              <div className={admin?.validForRules ? 'text-green-400' : 'text-sport'}>
                {admin?.validForRules ? 'VALID' : admin?.errorCode || 'INVALID'} · provider={admin?.provider || '—'} · doc={admin?.adminDocStatus ?? '—'} · active={String(admin?.active)} · role={admin?.role || '—'}
              </div>
            </div>
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">transition / bankCard</div>
              <div className={report.canApproveTransition && report.bankSettingsComplete ? 'text-green-400' : 'text-amber-300'}>
                canApprove={String(report.canApproveTransition)} · bankComplete={String(report.bankSettingsComplete)}
              </div>
            </div>
            <div className="border border-border/70 bg-card/40 px-2 py-1.5">
              <div className="text-muted-foreground">orderState</div>
              <div className="text-ghost">
                status={report.status || '—'} · pay={report.paymentStatus || '—'} · reserved={String(report.stockReserved)}
              </div>
            </div>
            {report.tokenCheck && (
              <div className="border border-border/70 bg-card/40 px-2 py-1.5">
                <div className="text-muted-foreground">commitTokenClaims (zero-PII)</div>
                <div className={!report.tokenCheck.malformed && report.tokenCheck.provider === 'password' && report.tokenCheck.audMatch !== false && report.tokenCheck.issMatch !== false && report.tokenCheck.expired !== true ? 'text-green-400' : 'text-sport'}>
                  provider={report.tokenCheck.provider || '—'} · aud={String(report.tokenCheck.audMatch)} · iss={String(report.tokenCheck.issMatch)} · exp={report.tokenCheck.expired === true ? 'EXPIRED' : report.tokenCheck.remainingSec != null ? `${report.tokenCheck.remainingSec}s` : '—'}
                </div>
              </div>
            )}
            {report.ruleAccess && (
              <div className="border border-border/70 bg-card/40 px-2 py-1.5">
                <div className="text-muted-foreground">ruleDocCalls (local rules)</div>
                <div className={report.ruleAccess.withinLimits ? 'text-green-400' : 'text-sport'}>
                  total={report.ruleAccess.totalCalls}/{report.ruleAccess.commitLimit} · unique={report.ruleAccess.uniqueDocs} · getAfter={report.ruleAccess.perWriteGetAfter}
                </div>
              </div>
            )}
          </div>

          {/* Flat rule/doc issues */}
          {issues.length > 0 && (
            <div className="border border-sport/50 bg-sport/10 p-2 space-y-1">
              <div className="text-[11px] font-bold text-sport">موارد مغایر با Security Rules شناسایی‌شده:</div>
              <ul className="font-mono-tech text-[10px] text-ghost space-y-0.5 list-disc list-inside" dir="ltr">
                {issues.map((iss, idx) => (
                  <li key={idx} className="break-all">{iss}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Read checks */}
          {reads.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-muted-foreground">بررسی خواندن اسناد (GET):</div>
              <div className="border border-border/60 divide-y divide-border/40 font-mono-tech text-[10px]" dir="ltr">
                {reads.map((r, idx) => (
                  <div key={idx} className="px-2 py-1 flex flex-wrap justify-between gap-2">
                    <span className="break-all text-ghost">{r.docPath}</span>
                    <span className={r.status === 200 ? 'text-green-400' : r.status === 403 || r.status === 401 ? 'text-sport font-bold' : 'text-amber-300'}>
                      HTTP {r.status}{r.hasUpdateTime ? ' · updateTime' : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Planned writes */}
          {writes.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-muted-foreground">عملیات نوشتن داخل Commit اتمیک (POST :commit — فقط شبیه‌سازی خشک):</div>
              <div className="border border-border/60 divide-y divide-border/40 font-mono-tech text-[10px]" dir="ltr">
                {writes.map((w, idx) => {
                  const hasIssues = Array.isArray(w.issues) && w.issues.length > 0;
                  return (
                    <div key={idx} className={`px-2 py-1.5 space-y-0.5 ${hasIssues ? 'bg-sport/10' : ''}`}>
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="text-ghost break-all">
                          {w.method} {w.docPath}
                        </span>
                        <span className={hasIssues ? 'text-sport font-bold' : 'text-green-400'}>
                          {hasIssues ? `FAIL (${w.issues.length})` : 'PASS_STATIC'}
                        </span>
                      </div>
                      <div className="text-muted-foreground break-all">
                        fields: {Array.isArray(w.fieldPaths) ? w.fieldPaths.join(', ') : '—'} · precondition={w.hasUpdateTime ? 'updateTime' : 'exists_only'} · updateTime={String(Boolean(w.hasUpdateTime))}
                      </div>
                      {hasIssues && (
                        <div className="text-sport break-all">
                          issues: {w.issues.join(' | ')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Retained in-memory commit failures */}
          <div className="space-y-1">
            <div className="text-[11px] font-bold text-muted-foreground">
              خطاهای اخیر Commit ثبت‌شده در حافظه سرور ({recentFailures.length}):
            </div>
            {recentFailures.length === 0 ? (
              <div className="border border-border/50 bg-card/30 px-2 py-1.5 text-[11px] text-muted-foreground">
                هنوز خطای Commit جدیدی پس از راه‌اندازی مجدد سرور برای این سفارش ثبت نشده است.
              </div>
            ) : (
              <div className="space-y-1.5">
                {recentFailures.map((f, idx) => (
                  <div key={`${f.traceId}-${idx}`} className="border border-sport/40 bg-sport/5 p-2 space-y-1 font-mono-tech text-[10px]" dir="ltr">
                    <div className="flex flex-wrap justify-between gap-2 text-sport font-bold">
                      <span>{f.traceId} · {f.method} · HTTP {f.httpStatus} · {f.errorStatus}</span>
                      <span className="text-muted-foreground font-normal">{f.at}</span>
                    </div>
                    <div className="text-muted-foreground">
                      authCategory={f.authCategory} · db={f.databaseId}
                      {f.tokenCheck ? ` · token={provider=${f.tokenCheck.provider || '—'},aud=${String(f.tokenCheck.audMatch)},expired=${String(f.tokenCheck.expired)}}` : ''}
                      {f.ruleAccess ? ` · ruleCalls=${f.ruleAccess.totalCalls}/${f.ruleAccess.commitLimit}` : ''}
                    </div>
                    {f.errorMessage && (
                      <div className="text-ghost bg-background/60 border border-border/40 px-2 py-1 break-words">
                        {f.errorMessage}
                      </div>
                    )}
                    {Array.isArray(f.writes) && f.writes.length > 0 && (
                      <div className="text-muted-foreground space-y-0.5">
                        {f.writes.map((w, wi) => (
                          <div key={wi} className="break-all">
                            • {w.method} {w.docPath} [{(w.fieldPaths || []).join(', ')}]
                            {Array.isArray(w.issues) && w.issues.length > 0 ? ` — ${w.issues.join(' | ')}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                    {Array.isArray(f.issues) && f.issues.length > 0 && (
                      <div className="text-amber-300 break-all">
                        issues: {f.issues.join(' | ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
