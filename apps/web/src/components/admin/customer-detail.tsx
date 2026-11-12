"use client";

import type { CustomerActionRequest, CustomerDetail, Device } from "@glint/shared";
import Link from "next/link";
import { use, useState, type FormEvent, type ReactNode } from "react";
import {
  actionLabels,
  buildActionRequest,
  describeAction,
  emptyActionFields,
  formActions,
  type ActionFields,
  type FormAction,
} from "@/components/admin/customer-actions";
import { PageHeader } from "@/components/admin/shell";
import { UsageChart } from "@/components/admin/usage-chart";
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, LoadingState, Notice, btn, inputCls, tdCls, thCls } from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import { downloadFile, formatDate, formatDateTime, formatMoney, formatRelative, humanize } from "@/lib/format";
import { useApi } from "@/lib/use-api";

export function CustomerDetailRoute({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = use(params);
  return <CustomerDetailView userId={decodeURIComponent(userId)} />;
}

type PendingAction = { request: CustomerActionRequest; title: string };

export function CustomerDetailView({ userId }: { userId: string }) {
  const { data, error, reload, mutate } = useApi(`customer:${userId}`, () => api.customer(userId));
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  async function run(req: CustomerActionRequest) {
    setBusy(true);
    setNotice(null);
    try {
      const updated = await api.customerAction(userId, req);
      mutate(updated);
      setNotice({ tone: "ok", text: `${actionLabels[req.action]}: done.` });
      setPending(null);
      return true;
    } catch (err) {
      setNotice({ tone: "bad", text: `${actionLabels[req.action]} failed: ${errorMessage(err)}` });
      setPending(null);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function exportJson() {
    setExporting(true);
    setNotice(null);
    try {
      const json = await api.exportCustomer(userId);
      downloadFile(`glint-customer-${userId}.json`, JSON.stringify(json, null, 2), "application/json");
    } catch (err) {
      setNotice({ tone: "bad", text: `Export failed: ${errorMessage(err)}` });
    } finally {
      setExporting(false);
    }
  }

  if (error && !data) {
    return (
      <>
        <BackLink />
        <ErrorState error={error} onRetry={reload} />
      </>
    );
  }
  if (!data) return <LoadingState label="Loading customer" />;

  const c = data.customer;
  return (
    <>
      <BackLink />
      <PageHeader
        title={c.email}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{c.userId}</span>
            <Badge value={c.status} />
            <Badge value={c.plan} />
            {c.role === "admin" && <Badge value="admin" tone="yellow" />}
          </span>
        }
        actions={
          <>
            <Button onClick={reload}>Refresh</Button>
            <Button onClick={exportJson} disabled={exporting}>
              {exporting ? "Exporting…" : "Export JSON"}
            </Button>
          </>
        }
      />
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <div className="grid gap-4 md:grid-cols-2">
            <ProfileCard data={data} />
            <LicenceCard data={data} />
          </div>
          <Card title="Usage, last 30 days">
            <UsageChart days={data.usage} />
          </Card>
          <DevicesCard
            devices={data.devices}
            onRevoke={(device, reason) => {
              const built = buildActionRequest("revoke_device", { ...emptyActionFields, reason }, { deviceId: device.id });
              if (!built.ok) return built.error;
              setPending({ request: built.request, title: `Revoke ${device.macChip ?? "device"} (${device.deviceHash.slice(0, 8)}…)?` });
              return null;
            }}
          />
          <SubscriptionsCard data={data} />
          <AuditCard data={data} />
        </div>
        <div className="space-y-4">
          <ActionsCard
            status={c.status}
            onSubmit={(req) => setPending({ request: req, title: `${actionLabels[req.action]}?` })}
          />
          <NotesCard data={data} userId={userId} onUpdated={mutate} />
          <DangerZone email={c.email} busy={busy} onDelete={run} />
        </div>
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={pending?.title ?? ""}
        confirmLabel={pending ? actionLabels[pending.request.action] : undefined}
        tone={pending && ["suspend", "revoke_device"].includes(pending.request.action) ? "danger" : "primary"}
        busy={busy}
        onConfirm={() => pending && run(pending.request)}
        onCancel={() => !busy && setPending(null)}
      >
        {pending && (
          <>
            <p>{describeAction(pending.request)}</p>
            {"reason" in pending.request && (
              <p>
                <span className="font-medium text-fg">Reason:</span> {pending.request.reason}
              </p>
            )}
          </>
        )}
      </ConfirmDialog>
    </>
  );
}

function BackLink() {
  return (
    <Link href="/admin/customers" className="mb-3 inline-block text-sm text-muted hover:text-fg">
      ← Customers
    </Link>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function ProfileCard({ data }: { data: CustomerDetail }) {
  const c = data.customer;
  return (
    <Card title="Profile">
      <dl className="divide-y divide-line">
        <Field label="Email">{c.email}</Field>
        <Field label="Role">{c.role}</Field>
        <Field label="Account">{c.status}</Field>
        <Field label="Joined">{formatDate(c.createdAt)}</Field>
        <Field label="Lead">{c.leadId ? <span className="font-mono text-xs">{c.leadId}</span> : "–"}</Field>
        <Field label="App version">{c.appVersion ?? "–"}</Field>
        <Field label="Last seen">{formatDateTime(c.lastSeenAt)}</Field>
        <Field label="Tasks (7d)">{c.tasks7d}</Field>
      </dl>
    </Card>
  );
}

function LicenceCard({ data }: { data: CustomerDetail }) {
  const c = data.customer;
  return (
    <Card title="Licence">
      <dl className="divide-y divide-line">
        <Field label="Plan">
          <Badge value={c.plan} />
        </Field>
        <Field label="Licence status">
          <Badge value={c.licenceStatus} />
        </Field>
        <Field label="Trial started">{formatDate(c.trialStartedAt)}</Field>
        <Field label="Trial ends">{formatDate(c.trialEndsAt)}</Field>
        <Field label="Trial days left">{c.trialDaysLeft ?? "–"}</Field>
        <Field label="Trial extended">{c.trialExtendedDays ? `${c.trialExtendedDays} days` : "–"}</Field>
        <Field label="Comp until">{formatDate(c.compUntil)}</Field>
        <Field label="Subscription">{c.subscriptionStatus ? <Badge value={c.subscriptionStatus} /> : "–"}</Field>
      </dl>
    </Card>
  );
}

function DevicesCard({ devices, onRevoke }: { devices: Device[]; onRevoke: (d: Device, reason: string) => string | null }) {
  const [now] = useState(() => Date.now());
  const [revoking, setRevoking] = useState<Device | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <Card title={`Devices (${devices.length})`}>
      {devices.length === 0 ? (
        <EmptyState title="No devices registered" />
      ) : (
        <div className="-mx-4 -my-4 overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line">
              <tr>
                <th className={thCls}>Device</th>
                <th className={thCls}>RAM</th>
                <th className={thCls}>macOS</th>
                <th className={thCls}>App</th>
                <th className={thCls}>Model</th>
                <th className={thCls}>Trial used</th>
                <th className={thCls}>Last seen</th>
                <th className={thCls}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {devices.map((d) => (
                <tr key={d.id} className={d.revoked ? "opacity-60" : ""}>
                  <td className={tdCls}>
                    <div className="font-medium">{d.macChip ?? "Unknown Mac"}</div>
                    <div className="font-mono text-xs text-muted" title={d.deviceHash}>
                      {d.deviceHash.slice(0, 12)}…
                    </div>
                  </td>
                  <td className={tdCls}>{d.ramGb ? `${d.ramGb} GB` : "–"}</td>
                  <td className={tdCls}>{d.osVersion ?? "–"}</td>
                  <td className={`${tdCls} font-mono text-xs`}>{d.appVersion ?? "–"}</td>
                  <td className={tdCls}>{d.modelTier ?? "–"}</td>
                  <td className={tdCls}>{d.trialUsed ? "yes" : "no"}</td>
                  <td className={`${tdCls} text-muted`}>{formatRelative(d.lastSeenAt, now)}</td>
                  <td className={`${tdCls} text-right`}>
                    {d.revoked ? (
                      <Badge value="revoked" tone="red" />
                    ) : (
                      <Button
                        variant="ghost"
                        className="text-bad"
                        onClick={() => {
                          setRevoking(d);
                          setReason("");
                          setError(null);
                        }}
                      >
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={revoking !== null}
        title="Revoke device"
        confirmLabel="Continue"
        tone="danger"
        onCancel={() => setRevoking(null)}
        onConfirm={() => {
          if (!revoking) return;
          const err = onRevoke(revoking, reason);
          if (err) setError(err);
          else setRevoking(null);
        }}
      >
        <label htmlFor="revoke-reason" className="block font-medium text-fg">
          Reason
        </label>
        <textarea id="revoke-reason" rows={2} className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error && <p className="text-bad">{error}</p>}
      </ConfirmDialog>
    </Card>
  );
}

function SubscriptionsCard({ data }: { data: CustomerDetail }) {
  return (
    <Card title={`Subscriptions (${data.subscriptions.length})`}>
      {data.subscriptions.length === 0 ? (
        <EmptyState title="No subscriptions" />
      ) : (
        <div className="-mx-4 -my-4 overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line">
              <tr>
                <th className={thCls}>Plan</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Price</th>
                <th className={thCls}>Provider</th>
                <th className={thCls}>Period ends</th>
                <th className={thCls}>Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.subscriptions.map((s) => (
                <tr key={s.id}>
                  <td className={tdCls}>{s.plan}</td>
                  <td className={tdCls}>
                    <Badge value={s.status} />
                  </td>
                  <td className={`${tdCls} tabular-nums`}>{s.price !== null && s.currency ? formatMoney(s.price, s.currency) : "–"}</td>
                  <td className={tdCls}>
                    {s.provider}
                    {s.providerSubscriptionId && <span className="ml-1 font-mono text-xs text-muted">{s.providerSubscriptionId}</span>}
                  </td>
                  <td className={tdCls}>{formatDate(s.currentPeriodEnd)}</td>
                  <td className={`${tdCls} text-muted`}>{formatDate(s.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function AuditList({ entries }: { entries: CustomerDetail["audit"] }) {
  if (entries.length === 0) return <EmptyState title="No admin actions yet" />;
  return (
    <ul className="divide-y divide-line">
      {entries.map((a) => (
        <li key={a.id} className="py-2 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span>
              <span className="font-medium">{humanize(a.action)}</span>
              <span className="text-muted"> by {a.adminId}</span>
            </span>
            <span className="text-xs text-muted">{formatDateTime(a.createdAt)}</span>
          </div>
          {a.reason && <p className="text-muted">“{a.reason}”</p>}
          {Object.keys(a.payload).length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-xs text-muted">Payload</summary>
              <pre className="mt-1 max-h-48 overflow-auto rounded bg-subtle p-2 font-mono text-xs">{JSON.stringify(a.payload, null, 2)}</pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

function AuditCard({ data }: { data: CustomerDetail }) {
  return (
    <Card title="Audit history">
      <AuditList entries={data.audit} />
    </Card>
  );
}

function ActionsCard({ status, onSubmit }: { status: string; onSubmit: (req: CustomerActionRequest) => void }) {
  const [action, setAction] = useState<FormAction>("extend_trial");
  const [fields, setFields] = useState<ActionFields>(emptyActionFields);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof ActionFields, v: string) => setFields((f) => ({ ...f, [k]: v }));

  const available = formActions.filter((a) => (a === "suspend" ? status !== "suspended" : a === "unsuspend" ? status === "suspended" : true));
  const current = available.includes(action) ? action : available[0];

  function submit(e: FormEvent) {
    e.preventDefault();
    const built = buildActionRequest(current, fields);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setError(null);
    onSubmit(built.request);
    setFields((f) => ({ ...f, reason: "" }));
  }

  return (
    <Card title="Actions">
      <form onSubmit={submit} className="space-y-3 text-sm" noValidate>
        <div>
          <label htmlFor="action-type" className="mb-1 block font-medium">
            Action
          </label>
          <select
            id="action-type"
            className={inputCls}
            value={current}
            onChange={(e) => {
              setAction(e.target.value as FormAction);
              setError(null);
            }}
          >
            {available.map((a) => (
              <option key={a} value={a}>
                {actionLabels[a]}
              </option>
            ))}
          </select>
        </div>
        {current === "extend_trial" && (
          <div>
            <label htmlFor="action-days" className="mb-1 block font-medium">
              Days (1–90)
            </label>
            <input id="action-days" type="number" min={1} max={90} className={inputCls} value={fields.days} onChange={(e) => set("days", e.target.value)} />
          </div>
        )}
        {current === "grant_comp" && (
          <div>
            <label htmlFor="action-until" className="mb-1 block font-medium">
              Free until
            </label>
            <input id="action-until" type="date" className={inputCls} value={fields.until} onChange={(e) => set("until", e.target.value)} />
          </div>
        )}
        {current === "change_plan" && (
          <div>
            <label htmlFor="action-plan" className="mb-1 block font-medium">
              New plan
            </label>
            <select id="action-plan" className={inputCls} value={fields.plan} onChange={(e) => set("plan", e.target.value)}>
              <option value="on_device">On-device</option>
              <option value="byok">Bring your own key</option>
            </select>
          </div>
        )}
        {current === "resend_email" && (
          <div>
            <label htmlFor="action-template" className="mb-1 block font-medium">
              Email
            </label>
            <select id="action-template" className={inputCls} value={fields.template} onChange={(e) => set("template", e.target.value)}>
              <option value="invite">Invite</option>
              <option value="welcome">Welcome</option>
              <option value="magic_link">Magic link</option>
            </select>
          </div>
        )}
        <div>
          <label htmlFor="action-reason" className="mb-1 block font-medium">
            Reason <span className="text-bad">*</span>
          </label>
          <textarea
            id="action-reason"
            rows={2}
            className={inputCls}
            placeholder="Why? Recorded in the audit log."
            value={fields.reason}
            onChange={(e) => set("reason", e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-bad">
            {error}
          </p>
        )}
        <button type="submit" className={`${btn.base} ${btn.primary} w-full`}>
          {actionLabels[current]}…
        </button>
      </form>
    </Card>
  );
}

function NotesCard({ data, userId, onUpdated }: { data: CustomerDetail; userId: string; onUpdated: (d: CustomerDetail) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) {
      setError("Write a note first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onUpdated(await api.addNote(userId, text));
      setText("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const notes = [...data.notes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <Card title={`Notes (${notes.length})`}>
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor="note-text" className="sr-only">
          New note
        </label>
        <textarea id="note-text" rows={2} maxLength={2000} className={inputCls} placeholder="Add an internal note" value={text} onChange={(e) => setText(e.target.value)} />
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className={`${btn.base} ${btn.secondary}`}>
          {busy ? "Saving…" : "Add note"}
        </button>
      </form>
      {notes.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {notes.map((n) => (
            <li key={n.id} className="py-2 text-sm">
              <p className="whitespace-pre-wrap">{n.text}</p>
              <p className="mt-0.5 text-xs text-muted">
                {n.adminId} · {formatDateTime(n.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DangerZone({ email, busy, onDelete }: { email: string; busy: boolean; onDelete: (req: CustomerActionRequest) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  return (
    <section className="rounded-lg border border-bad/40 bg-card">
      <header className="border-b border-bad/30 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-bad">Danger zone</h2>
      </header>
      <div className="space-y-2 p-4 text-sm">
        <p className="text-muted">Delete this account and all data stored for it. This can&apos;t be undone.</p>
        <Button
          variant="danger"
          onClick={() => {
            setOpen(true);
            setTyped("");
            setReason("");
            setError(null);
          }}
        >
          Delete account…
        </Button>
      </div>
      <ConfirmDialog
        open={open}
        title="Delete this account?"
        tone="danger"
        confirmLabel="Delete permanently"
        busy={busy}
        confirmDisabled={!matches}
        onCancel={() => !busy && setOpen(false)}
        onConfirm={async () => {
          const built = buildActionRequest("delete", { ...emptyActionFields, reason }, { confirmEmail: typed.trim() });
          if (!built.ok) {
            setError(built.error);
            return;
          }
          await onDelete(built.request);
          setOpen(false);
        }}
      >
        <p>
          Type <strong className="font-mono text-fg">{email}</strong> to confirm.
        </p>
        <label htmlFor="delete-email" className="sr-only">
          Confirm email
        </label>
        <input id="delete-email" className={inputCls} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        <label htmlFor="delete-reason" className="block font-medium text-fg">
          Reason
        </label>
        <textarea id="delete-reason" rows={2} className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
        {error && <p className="text-bad">{error}</p>}
      </ConfirmDialog>
    </section>
  );
}
