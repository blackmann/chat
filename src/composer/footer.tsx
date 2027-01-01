// The composer's controls (composer_view.rs and effort.rs): attach, the
// session's mode, the agent, its model and reasoning effort, and the send or
// stop button.
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ipc, isBusy, type AgentSpec, type Setting, type Settings, type ThreadMeta } from "../ipc";
import { Button, Icon, keys, MenuPopover, Popover, Slider, Spinner, Tooltip, type IconName, type MenuEntry } from "../ui";
import { settingDefaults } from "./api";

/** The agent's mark, by its name or command (agent.rs's `brand`). */
export function agentGlyph(spec: AgentSpec | undefined): IconName {
  if (!spec) return "bot";
  for (const s of [spec.name, spec.command, ...spec.args].map((s) => s.toLowerCase())) {
    if (s.includes("claude")) return "claude";
    if (s.includes("codex") || s.includes("openai")) return "open-ai";
  }
  return "bot";
}

const currentName = (s: Setting) => s.choices.find((c) => c.id === s.current)?.name ?? s.current;

/** A menu of everything a setting can be, the current value checked. Descriptions are left out where names say enough, as for models. */
export function choices(thread: number, setting: Setting, describe: boolean): MenuEntry[] {
  return [
    { section: setting.name },
    ...setting.choices.map((c) => ({
      label: c.name,
      checked: c.id === setting.current,
      description: describe ? (c.detail ?? undefined) : undefined,
      onSelect: () => void ipc.setSetting(thread, setting.id, c.id).catch(() => {}),
    })),
  ];
}

interface FaceProps {
  ref?: Ref<HTMLButtonElement>;
  icon: IconName;
  text: string;
  tip: string;
  open: boolean;
  onClick: () => void;
  strong?: boolean;
  children?: ReactNode;
}

/** A quiet control in the footer: glyph and current value. */
function Face({ ref, icon, text, tip, open, onClick, strong, children }: FaceProps) {
  return (
    <Tooltip content={tip} disabled={open}>
      <button ref={ref} type="button" className="composer-option" data-strong={strong || undefined} data-open={open || undefined} onClick={onClick} aria-haspopup="menu" aria-expanded={open}>
        <Icon name={icon} size={13} />
        <span className="composer-option-text">{text}</span>
        {children}
      </button>
    </Tooltip>
  );
}

type Open = "mode" | "agent" | "model" | "effort" | null;

interface FooterProps {
  meta: ThreadMeta;
  settings: Settings | null;
  /** The thread has a transcript, so switching agent hands it off. */
  started: boolean;
  onAttach: () => void;
}

export function Footer({ meta, settings, started, onAttach }: FooterProps) {
  const [open, setOpen] = useState<Open>(null);
  const mode = meta.settings.find((s) => s.role === "mode");
  const model = meta.settings.find((s) => s.role === "model");
  const effort = meta.settings.find((s) => s.role === "effort");
  const agents = settings?.agents ?? [];
  const busy = isBusy(meta.state);
  const refs = { mode: useRef<HTMLButtonElement>(null), agent: useRef<HTMLButtonElement>(null), model: useRef<HTMLButtonElement>(null), effort: useRef<HTMLButtonElement>(null) };
  const toggle = (which: Exclude<Open, null>) => setOpen((o) => (o === which ? null : which));
  const close = () => setOpen(null);

  const agentEntries = (): MenuEntry[] => [
    // Switching a started thread hands it off with a digest; not mid-turn, while the old agent still works.
    { section: started ? (busy ? "Agent · hand off once this turn ends" : "Hand off to") : "Agent" },
    ...agents.map((spec, i) => ({
      label: spec.name,
      icon: agentGlyph(spec),
      checked: meta.agent === i,
      disabled: busy && meta.agent !== i,
      onSelect: () => void ipc.setAgent(meta.id, i).catch(() => {}),
    })),
  ];

  return (
    <div className="composer-footer">
      <Button variant="ghost" size="sm" icon="paperclip" tooltip="Attach files" onClick={onAttach} />
      {mode && <Face ref={refs.mode} icon="shield-check" text={currentName(mode)} tip="How much the agent may do before asking" open={open === "mode"} onClick={() => toggle("mode")} />}
      <div className="composer-footer-gap" />
      {meta.live && !meta.ready && (
        <span className="composer-connecting">
          <Spinner label="Connecting" />
        </span>
      )}
      <Face ref={refs.agent} icon={agentGlyph(agents[meta.agent])} text={meta.agent_name || agents[meta.agent]?.name || "Agent"} tip="Agent" open={open === "agent"} onClick={() => toggle("agent")} strong>
        <Icon name="chevron-down" size={10} className="composer-option-chevron" />
      </Face>
      {model && <Face ref={refs.model} icon="sparkle" text={currentName(model)} tip="Model" open={open === "model"} onClick={() => toggle("model")} />}
      {effort && <Face ref={refs.effort} icon="gauge" text={currentName(effort)} tip="Reasoning effort" open={open === "effort"} onClick={() => toggle("effort")} />}

      {/* The composer sits low in the window, so its menus open upward. */}
      <MenuPopover open={open === "mode" && !!mode} anchor={refs.mode.current} entries={() => (mode ? choices(meta.id, mode, true) : [])} width={300} side="above" align="start" onClose={close} />
      <MenuPopover open={open === "agent"} anchor={refs.agent.current} entries={agentEntries} width={260} side="above" align="end" onClose={close} />
      <MenuPopover
        open={open === "model" && !!model}
        anchor={refs.model.current ?? refs.effort.current}
        entries={() => (model ? choices(meta.id, model, false) : [])}
        width={300}
        side="above"
        align="end"
        onClose={close}
      />
      {effort && (
        <Popover open={open === "effort"} anchor={refs.effort.current} onClose={close} side="above" align="end">
          <Effort
            thread={meta.id}
            setting={effort}
            model={model ? currentName(model) : null}
            onModel={() => {
              // The model is the other half of how hard the agent thinks.
              setOpen(model ? "model" : null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

/** Reasoning effort as stops along a track, from least to most. */
function Effort({ thread, setting, model, onModel }: { thread: number; setting: Setting; model: string | null; onModel: () => void }) {
  const [defaults, setDefaults] = useState<[string, string][]>([]);
  useEffect(() => {
    settingDefaults(thread).then(setDefaults, () => {});
  }, [thread]);
  // What the agent started the session on, to go back to.
  const fallback = defaults.find(([id]) => id === setting.id)?.[1];
  const canReset = fallback !== undefined && fallback !== setting.current;
  const at = Math.max(0, setting.choices.findIndex((c) => c.id === setting.current));
  const pick = (id: string) => id !== setting.current && void ipc.setSetting(thread, setting.id, id).catch(() => {});
  return (
    <div className="composer-effort">
      <div className="composer-effort-head">
        <span className="composer-effort-glyph">
          <Icon name="gauge" size={12} />
        </span>
        <div className="composer-effort-name">
          <span>{currentName(setting)}</span>
          {model && (
            <button type="button" className="composer-effort-model" onClick={onModel}>
              {model} <Icon name="chevron-right" size={11} />
            </button>
          )}
        </div>
        <Tooltip content="Back to the default" disabled={!canReset}>
          <button type="button" className="composer-effort-reset" disabled={!canReset} aria-label="Back to the default" onClick={() => fallback && pick(fallback)}>
            <Icon name="rotate-ccw" size={12} />
          </button>
        </Tooltip>
      </div>
      <Slider stops={setting.choices.length} value={at} names={setting.choices.map((c) => c.name)} aria-label={setting.name} onChange={(i) => setting.choices.length > 1 && pick(setting.choices[i].id)} />
    </div>
  );
}

interface SendProps {
  meta: ThreadMeta | null;
  empty: boolean;
  followUp: Settings["follow_up_mode"];
  onSend: () => void;
}

/** Stop while a turn runs; send (or, with nothing typed, carry on or try again). */
export function SendButtons({ meta, empty, followUp, onSend }: SendProps) {
  const busy = !!meta && isBusy(meta.state);
  // An interrupted thread with nothing typed offers to carry on; a failed one, to try again.
  const retry = empty ? meta?.retries[0] : undefined;
  const action: IconName | null = retry === "resend" ? "rotate-ccw" : retry === "continue" ? "play" : empty && meta?.interrupted ? "play" : null;
  const enter = keys("enter");
  const tip =
    retry === "resend"
      ? `Try again · ${enter}`
      : action
        ? `Continue · ${enter}`
        : !busy
          ? `Send · ${enter}`
          : followUp === "queue" || !meta?.supports_steering
            ? `Queue message · ${enter}`
            : `Steer agent · ${enter}`;
  return (
    <>
      {busy && meta && (
        <Tooltip content="Stop · esc">
          <button type="button" className="composer-round" aria-label="Stop" onClick={() => void ipc.stopTurn(meta.id).catch(() => {})}>
            <Icon name="stop" size={12} />
          </button>
        </Tooltip>
      )}
      {(!busy || !empty) && (
        <Tooltip content={tip}>
          <button type="button" className="composer-round" data-idle={(empty && !action) || undefined} aria-label={tip.split(" · ")[0]} onClick={onSend}>
            <Icon name={action ?? "arrow-up"} size={action ? 12 : 14} />
          </button>
        </Tooltip>
      )}
    </>
  );
}
