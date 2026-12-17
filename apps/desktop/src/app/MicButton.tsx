import type { DictationState } from "./useDictation";

/** Mic toggle with a live level ring while listening. */
export function MicButton({ state, level, onClick, className = "" }: { state: DictationState; level: number; onClick: () => void; className?: string }) {
  const live = state === "listening" || state === "starting";
  const title =
    state === "idle" ? "Dictate (on-device speech to text)" : state === "starting" ? "Starting the microphone…" : state === "stopping" ? "Finishing…" : "Stop dictating";
  return (
    <button
      type="button"
      className={`icon-btn mic-btn ${live ? "live" : ""} ${state} ${className}`}
      style={{ "--level": live ? level.toFixed(2) : "0" } as React.CSSProperties}
      onMouseDown={(e) => e.preventDefault() /* keep the caret where it is */}
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={live}
    >
      <svg viewBox="0 0 24 24" width={15} height={15} aria-hidden>
        <rect x="9" y="3" width="6" height="11" rx="3" fill={live ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.8} />
        <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" />
      </svg>
    </button>
  );
}
