import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BYOK_LABELS } from "./labels";
import type { ByokProvider, LicenceClaims } from "@glint/shared";
import { EVENTS, apiFetch, folders as foldersApi, on, openExternal, storeRead, storeWrite, systemInfo, win, type FoldersView, type SystemInfo } from "../bridge/tauri";
import { listModels, modelCapabilities, type OllamaModel } from "../core/ollama";
import { LIMITS, RecipeBook, describeStep, type Recipe } from "../core/recipes";
import { DEFAULT_BASE_URLS, DEFAULT_CLOUD_MODELS, DEFAULT_LADDER, VENDOR_LABELS, type Effort } from "../core/cloud";
import { ApiRequestError } from "../core/apiClient";
import { entitlement, type LicenceState } from "../core/licence";
import { chooseTier, formatBytes, simulateDownload, type TierChoice } from "../core/modelManager";
import { byokAccount, looksLikeKey, maskKey } from "../core/secretStore";
import { api, apiUrl, licenceManager, loadSettings, saveSettings, secrets, uidFor, type OnboardingStep, type Settings } from "../app/services";

type View = "onboarding" | "settings" | "paywall";

const errMessage = (e: unknown) => (e instanceof ApiRequestError ? e.userMessage : e instanceof Error ? e.message : String(e));
const isOffline = (e: unknown) => e instanceof ApiRequestError && e.kind === "offline";

function Banner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const offline = isOffline(error);
  return (
    <div className={`banner ${offline ? "offline" : "error"}`}>
      <span>{offline ? "You're offline or Glint's server isn't reachable." : errMessage(error)}</span>
      {offline && <span className="small muted">({apiUrl})</span>}
      <span className="spacer" />
      {onRetry && (
        <button className="btn small" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function MainWindow() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>("onboarding");
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;

  const refresh = useCallback(async () => {
    const s = await loadSettings();
    setSettings(s);
    return s;
  }, []);

  useEffect(() => {
    void refresh().then((s) => {
      if (s.onboarding !== "done" && !s.localMode) {
        setView("onboarding");
        void win.openMain().catch(() => {});
      } else setView("settings");
    });
    const offs = [
      on<string>(EVENTS.route, (r) => {
        if (r === "settings" || r === "paywall" || r === "onboarding") setView(r);
        void refresh();
      }),
      on<string>(EVENTS.trayOpen, () => {
        const s = settingsRef.current;
        if (s?.onboarding === "done" || s?.localMode) void win.showPill().catch(() => {});
        else {
          setView("onboarding");
          void win.openMain().catch(() => {});
        }
      }),
      on(EVENTS.settingsChanged, () => void refresh()),
    ];
    return () => offs.forEach((f) => f());
  }, [refresh]);

  const update = async (patch: Partial<Settings>) => setSettings(await saveSettings(patch));

  if (!settings) return null;

  return (
    <div className="main">
      <div className="titlebar" data-tauri-drag-region>
        Glint
      </div>
      <div className="main-body">
        {(settings.onboarding === "done" || settings.localMode) && view !== "onboarding" && (
          <div className="nav">
            <button className={view === "settings" ? "on" : ""} onClick={() => setView("settings")}>
              Settings
            </button>
            {settings.plan === "on_device" && (
              <button className={view === "paywall" ? "on" : ""} onClick={() => setView("paywall")}>
                Plan & billing
              </button>
            )}
          </div>
        )}
        {view === "onboarding" || (settings.onboarding !== "done" && !settings.localMode) ? (
          <Onboarding settings={settings} update={update} onDone={() => setView("settings")} />
        ) : view === "paywall" ? (
          <Paywall settings={settings} update={update} onByok={() => update({ onboarding: "byok" }).then(() => setView("onboarding"))} />
        ) : (
          <SettingsView settings={settings} update={update} goStep={(step) => update({ onboarding: step }).then(() => setView("onboarding"))} />
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Onboarding                                                          */
/* ------------------------------------------------------------------ */

const STEP_INDEX: Record<OnboardingStep, number> = { signin: 0, permissions: 1, plan: 2, byok: 3, ondevice: 3, tutorial: 4, done: 5 };

function Onboarding({ settings, update, onDone }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void>; onDone: () => void }) {
  const step = settings.onboarding === "done" ? "plan" : settings.onboarding;
  const go = (s: OnboardingStep) => update({ onboarding: s });
  return (
    <>
      <div className="steps">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className={i <= STEP_INDEX[step] ? "on" : ""} />
        ))}
      </div>
      <div className="card">
        {step === "signin" && <SignIn update={update} />}
        {step === "permissions" && <Permissions onNext={() => go("plan")} />}
        {step === "plan" && <ChoosePlan onPick={(p) => go(p === "byok" ? "byok" : "ondevice")} />}
        {step === "byok" && <ByokSetup settings={settings} update={update} onBack={() => go("plan")} onDone={() => go("tutorial")} />}
        {step === "ondevice" && <OnDeviceSetup settings={settings} update={update} onBack={() => go("plan")} onByok={() => go("byok")} onDone={() => go("tutorial")} />}
        {step === "tutorial" && (
          <Tutorial
            onDone={async () => {
              await update({ onboarding: "done" });
              onDone();
              void win.hide("main").catch(() => {});
            }}
          />
        )}
      </div>
    </>
  );
}

function SignIn({ update }: { update: (p: Partial<Settings>) => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setError(null);
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError(new Error("Enter a valid email."));
    setBusy(true);
    const account = { uid: uidFor(email), email: email.trim().toLowerCase() };
    try {
      // Placeholder auth: dev bearer token devToken(uid, email). Firebase later.
      await update({ account });
      const { profile } = await api.session(code.trim() || undefined);
      const sys: SystemInfo = await systemInfo();
      await api.registerDevice({ deviceHash: sys.deviceHash, macChip: sys.chip.slice(0, 50), ramGb: sys.ramGb || undefined, osVersion: sys.osVersion || undefined, appVersion: sys.appVersion });
      await update({ plan: profile.plan, onboarding: "permissions" });
    } catch (e) {
      await update({ account: null });
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Welcome to Glint</h1>
      <p className="lead">AI at your cursor. Sign in with the email your invite was sent to.</p>
      <Banner error={error} onRetry={isOffline(error) ? submit : undefined} />
      <div className="field">
        <label>Email</label>
        <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoFocus />
      </div>
      <div className="field">
        <label>Invite code (first sign-in only)</label>
        <input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. GLINT-ABCD" onKeyDown={(e) => e.key === "Enter" && void submit()} />
      </div>
      <div className="row">
        <span className="small muted">Beta placeholder sign-in. Real accounts arrive with Firebase.</span>
        <span className="spacer" />
        <button className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? "Signing in…" : "Continue"}
        </button>
      </div>
    </>
  );
}

function Permissions({ onNext }: { onNext: () => void }) {
  return (
    <>
      <h1>What Glint can do</h1>
      <p className="lead">Glint is built to show, not act. It only touches folders you allow and asks before changing anything.</p>
      <div className="perm">
        <span className="ico">⌨︎</span>
        <div>
          <b>Accessibility</b>
          <span className="muted small">To read the text you select and to hear the trigger. Requested later, when you first use it.</span>
        </div>
      </div>
      <div className="perm">
        <span className="ico">▢</span>
        <div>
          <b>Screen Recording</b>
          <span className="muted small">So Glint can point at the right spot on screen. You always do the clicking.</span>
        </div>
      </div>
      <div className="perm">
        <span className="ico">⌂</span>
        <div>
          <b>Files: Documents, Desktop, Downloads</b>
          <span className="muted small">Only these folders by default (change in Settings). Files are never deleted; renames need your OK.</span>
        </div>
      </div>
      <div className="row" style={{ marginTop: 18 }}>
        <span className="spacer" />
        <button className="btn primary" onClick={onNext}>
          Continue
        </button>
      </div>
    </>
  );
}

function ChoosePlan({ onPick }: { onPick: (p: "byok" | "on_device") => void }) {
  return (
    <>
      <h1>Choose how Glint thinks</h1>
      <p className="lead">You can switch later in Settings.</p>
      <div className="plans">
        <button className="plan-card" onClick={() => onPick("on_device")}>
          <h3>On-device</h3>
          <p>A private model runs on your Mac. Nothing leaves your computer. 7-day free trial starts after the download.</p>
        </button>
        <button className="plan-card" onClick={() => onPick("byok")}>
          <h3>Bring your own key</h3>
          <p>Use your Anthropic, OpenAI or Kimi API key. Stored on this Mac only.</p>
        </button>
      </div>
    </>
  );
}

function ByokSetup({ settings, update, onBack, onDone }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void>; onBack: () => void; onDone: () => void }) {
  const [provider, setProvider] = useState<ByokProvider>(settings.byokProvider);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const save = async () => {
    setError(null);
    if (!looksLikeKey(provider, key)) return setError(new Error(`That doesn't look like a ${BYOK_LABELS[provider]} key.`));
    setBusy(true);
    try {
      await secrets.set(byokAccount(provider), key.trim());
      await api.choosePlan("byok");
      await update({ plan: "byok", byokProvider: provider });
      setKey("");
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h1>Bring your own key</h1>
      <p className="lead">Your key is stored on this Mac and sent only to the provider you pick.</p>
      <Banner error={error} onRetry={isOffline(error) ? save : undefined} />
      <div className="field">
        <label>Provider</label>
        <select className="input" value={provider} onChange={(e) => setProvider(e.target.value as ByokProvider)}>
          {(Object.keys(BYOK_LABELS) as ByokProvider[]).map((p) => (
            <option key={p} value={p}>
              {BYOK_LABELS[p]}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>API key</label>
        <input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={provider === "anthropic" ? "sk-ant-…" : "sk-…"} />
      </div>
      <div className="row">
        <button className="btn" onClick={onBack}>
          Back
        </button>
        <span className="spacer" />
        <button className="btn primary" onClick={() => void save()} disabled={busy || !key}>
          {busy ? "Saving…" : "Save key"}
        </button>
      </div>
    </>
  );
}

function OnDeviceSetup({
  settings,
  update,
  onBack,
  onByok,
  onDone,
}: {
  settings: Settings;
  update: (p: Partial<Settings>) => Promise<void>;
  onBack: () => void;
  onByok: () => void;
  onDone: () => void;
}) {
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [tier, setTier] = useState<TierChoice | null>(null);
  const [progress, setProgress] = useState<number | null>(settings.modelReady ? 1 : null);
  const [phase, setPhase] = useState<"idle" | "downloading" | "starting" | "done">(settings.modelReady ? "done" : "idle");
  const [error, setError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const s = await systemInfo();
        const manifest = await api.modelManifest().catch(() => null); // fallback tiers when offline
        if (!alive) return;
        setSys(s);
        setTier(chooseTier(s, manifest?.models));
      } catch (e) {
        if (alive) setError(e);
      }
    })();
    return () => {
      alive = false;
      abort.current?.abort();
    };
  }, []);

  const start = async () => {
    if (!tier || tier.kind !== "model" || !sys) return;
    setError(null);
    try {
      if (!settings.modelReady) {
        await api.choosePlan("on_device");
        setPhase("downloading");
        abort.current = new AbortController();
        await simulateDownload(tier.model, (p) => setProgress(p.fraction), { durationMs: 5000, signal: abort.current.signal });
        await update({ modelId: tier.model.id, modelReady: true });
      }
      setPhase("starting");
      // The 7-day trial starts only once the download has finished.
      await api.startTrial(sys.deviceHash).catch((e) => {
        if (e instanceof ApiRequestError && e.code === "trial_already_used") return null; // licence below tells the truth
        throw e;
      });
      const state = await (await licenceManager()).ensure(true);
      if (state.kind !== "valid") throw new Error(state.offline ? "Offline: couldn't fetch your licence." : `Licence problem: ${state.error}`);
      await update({ plan: "on_device" });
      setPhase("done");
      const ent = entitlement("on_device", state.claims, Date.now());
      if (!ent.ok) void win.openMain("paywall").catch(() => {});
      else onDone();
    } catch (e) {
      setPhase(settings.modelReady || progress === 1 ? "done" : "idle");
      setError(e);
    }
  };

  return (
    <>
      <h1>On-device plan</h1>
      <p className="lead">Glint picks a model that fits your Mac's memory.</p>
      <Banner error={error} onRetry={() => void start()} />
      {!tier && !error && <p className="muted">Checking your Mac…</p>}
      {sys && tier && (
        <div className="kv" style={{ marginBottom: 18 }}>
          <span className="k">Chip</span>
          <span>{sys.chip}</span>
          <span className="k">Memory</span>
          <span>{sys.ramGb} GB</span>
          {tier.kind === "model" && (
            <>
              <span className="k">Model</span>
              <span>
                {tier.model.name} · {formatBytes(tier.model.sizeBytes)}
              </span>
            </>
          )}
        </div>
      )}
      {tier?.kind === "byok_recommended" && (
        <div className="banner offline">
          <span>{tier.reason}</span>
          <span className="spacer" />
          <button className="btn small primary" onClick={onByok}>
            Use my own key
          </button>
        </div>
      )}
      {progress !== null && phase !== "idle" && (
        <div style={{ marginBottom: 16 }}>
          <div className="progress">
            <div style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>
            {phase === "downloading" && tier?.kind === "model" && `Downloading… ${formatBytes(tier.model.sizeBytes * progress)} of ${formatBytes(tier.model.sizeBytes)} (simulated)`}
            {phase === "starting" && "Starting your 7-day trial…"}
            {phase === "done" && "Model ready."}
          </div>
        </div>
      )}
      <div className="row">
        <button className="btn" onClick={onBack} disabled={phase === "downloading" || phase === "starting"}>
          Back
        </button>
        <span className="spacer" />
        {tier?.kind === "model" && (
          <button className="btn primary" onClick={() => void start()} disabled={phase === "downloading" || phase === "starting"}>
            {settings.modelReady || phase === "done" ? "Start trial" : "Download & start trial"}
          </button>
        )}
      </div>
    </>
  );
}

const TUTORIAL = [
  { big: "⌥ Space", text: "Hold the trigger anywhere to open the radial menu at your cursor. (Fn + click is coming.)" },
  { big: "✦ Glint", text: "Pick Glint. Type what you want: “find invoice”, “open github.com”, “rename notes.txt to old.txt”." },
  { big: "▔▔▔", text: "Your task flies to the notch at the top of the screen. Green is done, yellow needs you, red failed." },
  { big: "☝︎", text: "Glint shows, it doesn't act: it asks before changing files and points where you should click." },
];

function Tutorial({ onDone }: { onDone: () => void }) {
  const [t, setT] = useState(0); // seconds elapsed (30 s total)
  useEffect(() => {
    const id = setInterval(() => setT((x) => Math.min(30, x + 0.25)), 250);
    return () => clearInterval(id);
  }, []);
  const i = Math.min(TUTORIAL.length - 1, Math.floor(t / 7.5));
  return (
    <>
      <h1>30-second tour</h1>
      <div className="tutorial-step" key={i}>
        <div className="big">{TUTORIAL[i].big}</div>
        <div>{TUTORIAL[i].text}</div>
      </div>
      <div className="progress" style={{ margin: "8px 0 18px" }}>
        <div style={{ width: `${(t / 30) * 100}%` }} />
      </div>
      <div className="row">
        <span className="small muted">Try it now: press ⌥Space.</span>
        <span className="spacer" />
        <button className="btn primary" onClick={onDone}>
          {t >= 30 ? "Done" : "Skip"}
        </button>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function SettingsView({ settings, update, goStep }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void>; goStep: (s: OnboardingStep) => void }) {
  const [keyMask, setKeyMask] = useState<string | null>(null);
  const [lic, setLic] = useState<LicenceState | null>(null);
  const [licErr, setLicErr] = useState<unknown>(null);
  const [fv, setFv] = useState<FoldersView | null>(null);
  const [newFolder, setNewFolder] = useState("");
  const [folderErr, setFolderErr] = useState<string | null>(null);

  const loadLicence = useCallback(
    async (force = false) => {
      setLicErr(null);
      if (settings.plan !== "on_device") return setLic(null);
      try {
        setLic(await (await licenceManager()).ensure(force));
      } catch (e) {
        setLicErr(e);
      }
    },
    [settings.plan],
  );

  useEffect(() => {
    void secrets
      .get(byokAccount(settings.byokProvider))
      .then((k) => setKeyMask(k ? maskKey(k) : null))
      .catch(() => setKeyMask(null));
    void loadLicence();
    void foldersApi.get().then(setFv).catch(() => setFv(null));
  }, [settings.byokProvider, loadLicence]);

  const saveFolders = async (list: string[]) => {
    setFolderErr(null);
    try {
      setFv(await foldersApi.set(list));
      setNewFolder("");
    } catch (e) {
      setFolderErr(String(e));
    }
  };

  const signOut = async () => {
    await (await licenceManager().catch(() => null))?.clear().catch(() => {});
    await update({ account: null, onboarding: "signin", plan: "none", modelReady: false, modelId: null });
  };

  const claims: LicenceClaims | null = lic?.kind === "valid" ? lic.claims : null;

  return (
    <div className="card">
      <h1>Settings</h1>
      <p className="lead">{settings.account?.email ?? (settings.localMode ? "Local mode: no account needed" : "")}</p>

      <BrainSection settings={settings} update={update} />
      <SavedStepsSection settings={settings} update={update} />
      <EngineSection settings={settings} update={update} />

      <h2>Approvals</h2>
      <div className="kv">
        <span className="k">Changes</span>
        <span>
          <select className="input" value={settings.approvalMode} onChange={(e) => void update({ approvalMode: e.target.value as Settings["approvalMode"] })}>
            <option value="ask">Ask me before each change</option>
            <option value="auto">Do it automatically</option>
          </select>
        </span>
      </div>
      <p className="small muted" style={{ marginTop: 6 }}>
        {settings.approvalMode === "auto"
          ? "Edits, new files and commands run without asking. Glint still asks when macOS needs a permission from you, and never runs blocked commands (sudo, erasing disks…)."
          : "Glint shows each edit, new file or command in the notch and waits for Confirm. Reading and looking around never asks."}
      </p>

      <h2>Web access</h2>
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={settings.webAccess} onChange={(e) => void update({ webAccess: e.target.checked })} />
        Let Glint search the web and read public pages (DuckDuckGo, free, no account). Only the search words and page
        addresses leave your Mac; your files never do.
      </label>

      <h2>Notch</h2>
      <div className="kv">
        <span className="k">Material</span>
        <span>
          <select className="input" value={settings.islandMaterial} onChange={(e) => void update({ islandMaterial: e.target.value as Settings["islandMaterial"] })}>
            <option value="glass">Liquid Glass (tinted)</option>
            <option value="solid">Solid black</option>
          </select>
        </span>
      </div>

      <h2>Plan</h2>
      <div className="kv">
        <span className="k">Current plan</span>
        <span>{settings.plan === "byok" ? `Bring your own key (${BYOK_LABELS[settings.byokProvider]})` : settings.plan === "on_device" ? "On-device" : "None"}</span>
        {settings.plan === "on_device" && (
          <>
            <span className="k">Model</span>
            <span>{settings.modelReady ? settings.modelId : "Not downloaded"}</span>
            <span className="k">Licence</span>
            <span>
              {claims ? `${claims.status}${claims.trialEndsAt ? ` · trial ends ${new Date(claims.trialEndsAt).toLocaleDateString()}` : ""}` : lic?.kind === "none" ? "No valid licence" : "…"}
              {lic?.kind === "valid" && lic.offline && <span className="muted small"> (offline, using saved licence)</span>}
            </span>
          </>
        )}
      </div>
      <Banner error={licErr ?? (lic?.kind === "none" ? (lic.offline ? new ApiRequestError("offline", lic.error) : new Error(lic.error)) : null)} onRetry={() => void loadLicence(true)} />
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn small" onClick={() => goStep("byok")}>
          {settings.plan === "byok" ? "Change key" : "Switch to own key"}
        </button>
        <button className="btn small" onClick={() => goStep("ondevice")}>
          {settings.plan === "on_device" ? "Model & trial" : "Switch to On-device"}
        </button>
        {settings.plan === "on_device" && (
          <button className="btn small" onClick={() => void loadLicence(true)}>
            Refresh licence
          </button>
        )}
      </div>

      {settings.plan === "byok" && (
        <>
          <h2>API key</h2>
          <div className="row">
            <span>{keyMask ?? <span className="muted">No key saved</span>}</span>
            <span className="spacer" />
            {keyMask && (
              <button
                className="btn small danger"
                onClick={async () => {
                  await secrets.delete(byokAccount(settings.byokProvider));
                  setKeyMask(null);
                }}
              >
                Remove
              </button>
            )}
          </div>
        </>
      )}

      <h2>Allowed folders</h2>
      <p className="small muted" style={{ marginTop: -4 }}>
        Glint's file tools and shell commands only work inside these folders. Reading is automatic; changes and
        non-read-only commands ask you first.
      </p>
      {fv?.folders.map((f) => (
        <div className="folder-row" key={f}>
          <span>{f}</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => void saveFolders(fv.folders.filter((x) => x !== f))}>
            Remove
          </button>
        </div>
      ))}
      {!fv && <div className="small muted">Folder settings need the desktop app.</div>}
      <div className="row" style={{ marginTop: 8 }}>
        <input className="input" style={{ flex: 1 }} placeholder="~/Projects" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} />
        <button className="btn small" disabled={!newFolder.trim() || !fv} onClick={() => fv && void saveFolders([...fv.folders, newFolder.trim()])}>
          Add
        </button>
      </div>
      {folderErr && <div className="pill-error">{folderErr}</div>}

      <h2>Account</h2>
      <div className="row">
        <span className="small muted">Trigger: ⌥Space (Fn + click coming soon)</span>
        <span className="spacer" />
        {settings.account ? (
          <button className="btn small danger" onClick={() => void signOut()}>
            Sign out
          </button>
        ) : (
          <button className="btn small" onClick={() => goStep("signin")}>
            Sign in
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Brain: which model runs tasks                                       */
/* ------------------------------------------------------------------ */

const KEY_PAGES: Record<ByokProvider, string> = {
  anthropic: "https://platform.claude.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  kimi: "https://platform.moonshot.ai/console/api-keys",
};

/** Saved steps (core/recipes.ts): replay app tasks Glint has done before, without a model. */
function SavedStepsSection({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const [recipes, setRecipes] = useState<Recipe[] | null>(null);
  const book = useMemo(() => new RecipeBook({ load: () => storeRead<Recipe[]>("recipes"), save: (r) => storeWrite("recipes", r) }), []);
  const refresh = useCallback(() => void book.list().then(setRecipes).catch(() => setRecipes([])), [book]);
  useEffect(refresh, [refresh]);
  const size = recipes ? new TextEncoder().encode(JSON.stringify(recipes)).length : 0;

  return (
    <>
      <h2>Saved steps</h2>
      <label className="row small" style={{ gap: 8, marginBottom: 8 }}>
        <input type="checkbox" checked={settings.actionCache} onChange={(e) => void update({ actionCache: e.target.checked })} />
        Remember the steps of app tasks (open, click, type, keys) and replay them next time without using a model
      </label>
      <div className="kv">
        <span className="k">Saved</span>
        <span className="row" style={{ gap: 6 }}>
          <span style={{ flex: 1 }}>
            {recipes === null ? "…" : `${recipes.length} task${recipes.length === 1 ? "" : "s"} · ${formatBytes(size)} of ${formatBytes(LIMITS.maxBytes)}`}
          </span>
          <button className="btn small" disabled={!recipes?.length} onClick={() => void book.clear().then(refresh)}>
            Clear saved steps
          </button>
        </span>
      </div>
      {recipes && recipes.length > 0 && (
        <ul className="small muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
          {recipes.slice(0, 5).map((r) => (
            <li key={r.id}>
              "{r.prompts[0]}": {r.steps.map(describeStep).join(" → ")}
              {r.uses ? ` · replayed ${r.uses}×` : ""}
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">
        Kept on this Mac, including the short text typed in those steps. Unused for 30 days → forgotten; at most {LIMITS.maxRecipes} tasks. Tasks that read
        mail, files or the web are never saved, and every replayed step still asks before anything that sends or deletes.
      </p>
    </>
  );
}

/** One model of the Claude Auto ladder; saved when the field loses focus. */
function LadderField({ label, value, fallback, onSave }: { label: string; value: string; fallback: string; onSave: (m: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <>
      <span className="k">{label}</span>
      <span>
        <input className="input" value={v} placeholder={fallback} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() !== value && onSave(v.trim() || fallback)} />
      </span>
    </>
  );
}

function BrainSection({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const brain = settings.brain;
  const auto = brain === "claude-auto";
  const vendor: ByokProvider | null = brain === "ollama" ? null : auto ? "anthropic" : brain;
  const [saved, setSaved] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState(settings.openaiBaseUrl);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setKey("");
    setError(null);
    setSaved(null);
    if (!vendor) return;
    setModel(settings.cloudModels[vendor] ?? DEFAULT_CLOUD_MODELS[vendor]);
    void secrets
      .get(byokAccount(vendor))
      .then(setSaved)
      .catch(() => setSaved(null));
  }, [vendor, settings.cloudModels]);

  const saveKey = async () => {
    if (!vendor) return;
    const k = key.trim();
    // Other OpenAI-compatible hosts use their own key formats (Groq: gsk_…; a local server may take any text).
    const custom = vendor === "openai" && settings.openaiBaseUrl !== DEFAULT_BASE_URLS.openai;
    if (custom ? !k || /\s/.test(k) : !looksLikeKey(vendor, k)) return setError(`That doesn't look like a ${VENDOR_LABELS[vendor]} key.`);
    await secrets.set(byokAccount(vendor), k);
    setSaved(k);
    setKey("");
    setError(null);
  };
  const saveModel = (m: string) => {
    if (vendor && m.trim() && m.trim() !== settings.cloudModels[vendor]) void update({ cloudModels: { ...settings.cloudModels, [vendor]: m.trim() } });
  };

  return (
    <>
      <h2>Brain</h2>
      <div className="kv">
        <span className="k">Model</span>
        <span>
          <select className="input" value={brain} onChange={(e) => void update({ brain: e.target.value as Settings["brain"] })}>
            <option value="ollama">On this Mac (Ollama)</option>
            <option value="claude-auto">Claude Auto: Haiku, Sonnet or Opus per task</option>
            <option value="anthropic">Claude, one model (your Anthropic key)</option>
            <option value="openai">OpenAI-compatible (OpenAI, OpenRouter, Groq…)</option>
            <option value="kimi">Kimi (your Moonshot key)</option>
          </select>
        </span>
        {vendor && (
          <>
            <span className="k">API key</span>
            <span className="row" style={{ gap: 6 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                type="password"
                autoComplete="off"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={saved ? `Saved ${maskKey(saved)}` : vendor === "anthropic" ? "sk-ant-…" : "sk-…"}
              />
              <button className="btn small" disabled={!key.trim()} onClick={() => void saveKey()}>
                Save
              </button>
              {saved && (
                <button
                  className="btn small"
                  onClick={() => void secrets.delete(byokAccount(vendor)).then(() => setSaved(null))}
                >
                  Remove
                </button>
              )}
            </span>
            {auto ? (
              (["Simple tasks", "Standard tasks", "Complex tasks"] as const).map((label, i) => (
                <LadderField key={label} label={label} value={settings.autoLadder[i]} fallback={DEFAULT_LADDER[i]} onSave={(m) => {
                  const ladder = [...settings.autoLadder] as Settings["autoLadder"];
                  ladder[i] = m;
                  void update({ autoLadder: ladder });
                }} />
              ))
            ) : (
              <>
                <span className="k">Model name</span>
                <span>
                  <input className="input" value={model} onChange={(e) => setModel(e.target.value)} onBlur={() => saveModel(model)} placeholder={DEFAULT_CLOUD_MODELS[vendor]} />
                </span>
              </>
            )}
            {vendor === "anthropic" && (
              <>
                <span className="k">Thinking</span>
                <span>
                  <select className="input" value={settings.claudeEffort} onChange={(e) => void update({ claudeEffort: e.target.value as Effort })}>
                    <option value="low">Low effort (fastest)</option>
                    <option value="medium">Medium</option>
                    <option value="high">High (slowest, for hard tasks)</option>
                  </select>
                </span>
              </>
            )}
            {vendor === "openai" && (
              <>
                <span className="k">API address</span>
                <span>
                  <input
                    className="input"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    onBlur={() => baseUrl.trim() !== settings.openaiBaseUrl && void update({ openaiBaseUrl: baseUrl.trim().replace(/\/+$/, "") || DEFAULT_BASE_URLS.openai })}
                  />
                </span>
              </>
            )}
          </>
        )}
      </div>
      {vendor && (
        <p className="small muted">
          The key stays on this Mac and goes only to {VENDOR_LABELS[vendor]}. Your request, the app context and tool results are sent to it; tools still run here.{" "}
          <a href="#" onClick={(e) => (e.preventDefault(), void openExternal(KEY_PAGES[vendor]))}>
            Get a key
          </a>
        </p>
      )}
      {auto && (
        <p className="small muted">
          Each task starts on the cheapest model that fits it and moves up (never down) if it fails twice in a row, repeats a step, runs long or asks for help. The task's story shows the route and the time per model.
        </p>
      )}
      {vendor && !settings.localMode && <div className="banner offline">Turn on Local mode below to use this model without signing in.</div>}
      {error && <div className="banner error">{error}</div>}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* On-device engine (Ollama)                                           */
/* ------------------------------------------------------------------ */

function EngineSection({ settings, update }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void> }) {
  const [url, setUrl] = useState(settings.ollamaUrl);
  const [models, setModels] = useState<OllamaModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [caps, setCaps] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async (base: string) => {
    setBusy(true);
    setError(null);
    try {
      setModels(await listModels(apiFetch, base));
    } catch (e) {
      setModels(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => void refresh(settings.ollamaUrl), [refresh, settings.ollamaUrl]);
  useEffect(() => {
    setCaps(null);
    if (!models?.some((m) => m.name === settings.ollamaModel)) return;
    void modelCapabilities(apiFetch, settings.ollamaUrl, settings.ollamaModel)
      .then(setCaps)
      .catch(() => setCaps(null));
  }, [models, settings.ollamaModel, settings.ollamaUrl]);

  const installed = models?.some((m) => m.name === settings.ollamaModel);
  const options = models ?? [];

  return (
    <>
      <h2>On-device engine (Ollama)</h2>
      <label className="row small" style={{ gap: 8, marginBottom: 8 }}>
        <input type="checkbox" checked={settings.localMode} onChange={(e) => void update({ localMode: e.target.checked })} />
        Local mode: run every task on Ollama without signing in (account, plan and licence are skipped for now)
      </label>
      <div className="kv">
        <span className="k">Server</span>
        <span className="row" style={{ gap: 6 }}>
          <input className="input" style={{ flex: 1 }} value={url} onChange={(e) => setUrl(e.target.value)} />
          <button
            className="btn small"
            disabled={busy}
            onClick={() => {
              const u = url.trim().replace(/\/+$/, "");
              if (u !== settings.ollamaUrl) void update({ ollamaUrl: u });
              else void refresh(u);
            }}
          >
            {busy ? "Checking…" : "Connect"}
          </button>
        </span>
        <span className="k">Model</span>
        <span className="row" style={{ gap: 6 }}>
          <select className="input" style={{ flex: 1 }} value={settings.ollamaModel} onChange={(e) => void update({ ollamaModel: e.target.value })}>
            {!installed && <option value={settings.ollamaModel}>{settings.ollamaModel} (not installed)</option>}
            {options.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
                {m.parameterSize ? ` · ${m.parameterSize}` : ""} · {formatBytes(m.size)}
              </option>
            ))}
          </select>
        </span>
        <span className="k">Context</span>
        <span>
          <select className="input" value={settings.ollamaNumCtx} onChange={(e) => void update({ ollamaNumCtx: Number(e.target.value) })}>
            {[8192, 16384, 32768, 65536].map((n) => (
              <option key={n} value={n}>
                {n / 1024}k tokens{n === 16384 ? " (default)" : ""}
              </option>
            ))}
          </select>
        </span>
      </div>
      {caps?.includes("thinking") && (
        <label className="row small" style={{ gap: 8, marginTop: 8 }}>
          <input type="checkbox" checked={settings.ollamaThink} onChange={(e) => void update({ ollamaThink: e.target.checked })} />
          Think before each step (smarter on hard tasks, but several times slower)
        </label>
      )}
      {error && <div className="banner error">{error}</div>}
      {models && !installed && (
        <div className="banner offline">
          {settings.ollamaModel} isn't installed. Run <code>ollama pull {settings.ollamaModel}</code>
          {options.length > 0 ? " or pick an installed model." : "."}
        </div>
      )}
      {caps && caps.length > 0 && !caps.includes("tools") && (
        <div className="banner offline">This model doesn't support tool calling, so it can only answer, not act. Try qwen3, llama3.1 or qwen2.5-coder.</div>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Paywall                                                             */
/* ------------------------------------------------------------------ */

function Paywall({ settings, onByok }: { settings: Settings; update: (p: Partial<Settings>) => Promise<void>; onByok: () => void }) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [ent, setEnt] = useState<ReturnType<typeof entitlement> | null>(null);

  useEffect(() => {
    void licenceManager()
      .then((m) => m.ensure())
      .then((s) => setEnt(entitlement(settings.plan, s.kind === "valid" ? s.claims : null, Date.now())))
      .catch(() => setEnt(null));
  }, [settings.plan]);

  const upgrade = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.checkout();
      await openExternal(url);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const active = ent?.ok;
  return (
    <div className="card">
      <h1>{active ? "Your On-device plan" : "Your On-device trial has ended"}</h1>
      <p className="lead">
        {active
          ? "You're all set. Upgrade any time to keep using the private on-device model after your trial."
          : "Upgrade to keep using the private on-device model, or switch to your own API key for free."}
      </p>
      <Banner error={error} onRetry={isOffline(error) ? upgrade : undefined} />
      <div className="row">
        <button className="btn primary" onClick={() => void upgrade()} disabled={busy}>
          {busy ? "Opening checkout…" : "Upgrade"}
        </button>
        <button className="btn" onClick={onByok}>
          Use my own key instead
        </button>
      </div>
    </div>
  );
}
